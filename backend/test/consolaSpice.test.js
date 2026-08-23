'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const libvirtXml = require('../src/services/libvirtXml')
const consoleTickets = require('../src/services/consoleTickets')
const { acumularDesdeYa } = require('../src/services/consolePipe')
const spiceProxy = require('../src/services/spiceProxy')

const BASE = {
  name: 'vm-consola',
  uuid: '11111111-2222-3333-4444-555555555555',
  vcpus: 2,
  memoryMb: 2048,
  diskPath: '/var/lib/libvirt/images/vm-consola.qcow2',
  mac: '52:54:00:aa:bb:cc',
  bridge: 'vmlan'
}

/**
 * La consola grafica, ahora en SPICE.
 *
 * Lo que se prueba aca es lo que NO se puede descubrir mirando una pantalla: que
 * el dominio salga con las piezas justas, y que el ticket aguante la forma en
 * que SPICE se conecta. El resto -- que se vea, que suene -- se comprueba con
 * una VM de verdad delante.
 */

// --------------------------------------------------------------------------
// El dominio
// --------------------------------------------------------------------------

test('el dominio ya no ofrece VNC por ningun lado', () => {
  // No es una formalidad: mientras el XML siga declarando `graphics type='vnc'`,
  // libvirt abre ese puerto igual y la VM queda escuchando por dos protocolos.
  for (const osFamily of ['linux', 'windows']) {
    const xml = libvirtXml.buildDomainXml({ ...BASE, osFamily })
    assert.ok(!/vnc/i.test(xml), `el XML de ${osFamily} todavia menciona VNC`)
  }
})

test('la consola escucha SOLO en loopback', () => {
  // El puerto no sale del host: lo sirve el proxy del panel, con su ticket. Si
  // esto se aflojara, cualquiera con la IP y el puerto entra a la pantalla de la
  // VM sin pasar por el panel.
  const xml = libvirtXml.buildDomainXml({ ...BASE })
  assert.match(xml, /<graphics type='spice' port='-1' autoport='yes' listen='127\.0\.0\.1'>/)
  assert.match(xml, /<listen type='address' address='127\.0\.0\.1'\/>/)
})

/**
 * Sin este canal la consola anda y suena, pero el escritorio se queda del tamano
 * con el que arranco: es por aca por donde el cliente le pide la resolucion al
 * `spice-vdagent` del huesped. Es la pieza mas facil de perder en un refactor,
 * porque nada falla hasta que alguien agranda la ventana.
 */
test('esta el canal del agente, que es lo que permite cambiar de resolucion', () => {
  const xml = libvirtXml.buildDomainXml({ ...BASE })
  assert.match(xml, /<channel type='spicevmc'>/)
  assert.match(xml, /<target type='virtio' name='com\.redhat\.spice\.0'\/>/)
})

test('hay placa de sonido y el audio sale por la consola', () => {
  // Antes habia `<audio type='none'/>`: la VM no tenia placa de sonido, asi que
  // el huesped ni siquiera veia un dispositivo que usar.
  const xml = libvirtXml.buildDomainXml({ ...BASE })
  assert.match(xml, /<sound model='ich9'\/>/)
  assert.match(xml, /<audio id='1' type='spice'>/)
  // El elemento exacto, no la cadena suelta: `check='none'` del bloque de CPU
  // tambien contiene "type='none'" si se busca de mas.
  assert.ok(!/<audio[^>]*type='none'/.test(xml))
})

/**
 * Las cuatro son la respuesta al pedido de gastar poco. La que mas pesa es
 * `playback`: sin ella el audio viaja en PCM crudo, que son ~1,4 Mbit/s
 * constantes contra los ~64 kbit/s de Opus.
 */
/**
 * `streaming all` y no `filter`: con el heuristico de `filter`, las animaciones
 * de escritorio no cuentan como video y viajan como mapas de bits, uno por
 * cuadro. Es lo que hace que Windows se sienta a los tirones.
 */
test('la compresion viene declarada y no librada al default del servidor', () => {
  const xml = libvirtXml.buildDomainXml({ ...BASE })
  assert.match(xml, /<image compression='auto_glz'\/>/)
  assert.match(xml, /<jpeg compression='auto'\/>/)
  assert.match(xml, /<zlib compression='auto'\/>/)
  assert.match(xml, /<playback compression='on'\/>/)
  assert.match(xml, /<streaming mode='all'\/>/)
})

/**
 * `qxl` en las dos familias. Antes eran `virtio` en Linux y `vga` en Windows,
 * elegidos para que la consola no quedara en negro; ahora lo que decide es que
 * `qxl` es el unico que, con el agente, deja que el huesped cambie de resolucion.
 */
test('las dos familias llevan el mismo modelo de video', () => {
  for (const osFamily of ['linux', 'windows']) {
    const xml = libvirtXml.buildDomainXml({ ...BASE, osFamily })
    assert.match(xml, /<model type='qxl' ram='65536' vram='65536' vgamem='16384' heads='1'\/>/)
  }
})

test('lo que no es de la consola siguio igual', () => {
  // El cambio de protocolo no tenia por que tocar el arranque, la red ni el
  // seed, y este test es el que lo sostiene.
  const xml = libvirtXml.buildDomainXml({
    ...BASE, seedIsoPath: '/var/lib/libvirt/images/seeds/vm-consola-seed.iso', isolated: true
  })
  assert.match(xml, /<target dev='sdb' bus='sata'\/>/)
  assert.match(xml, /<port isolated='yes'\/>/)
  assert.match(xml, /<target type='virtio' name='org\.qemu\.guest_agent\.0'\/>/)
  assert.match(xml, /<target type='isa-serial' port='0'>/)
})

// --------------------------------------------------------------------------
// El ticket
// --------------------------------------------------------------------------

/**
 * SPICE abre una conexion TCP POR CANAL -- main, display, inputs, cursor,
 * playback --, asi que el navegador levanta un WebSocket para cada una y el
 * ticket se canjea varias veces. Con el ticket de un solo uso que habia antes,
 * conectaba el primer canal y los otros cuatro rebotaban con 401: en pantalla
 * eso se veia como una consola que conecta y se queda negra y muda.
 */
test('el ticket de la consola grafica aguanta un canje por canal', () => {
  const ticket = consoleTickets.issue(1, 'console', 7)
  let canjes = 0
  while (consoleTickets.consume(ticket)) canjes++
  assert.equal(canjes, consoleTickets.USOS_CONSOLA)
  assert.ok(canjes >= 5, 'tienen que entrar los cinco canales de SPICE')
})

test('la consola de texto sigue siendo de un solo uso', () => {
  // Usa una sola conexion: aflojarle el limite seria regalar reusos que no
  // necesita.
  const ticket = consoleTickets.issue(1, 'serial', 7)
  assert.ok(consoleTickets.consume(ticket))
  assert.equal(consoleTickets.consume(ticket), null)
})

test('agotado el ticket no queda nada canjeable', () => {
  const ticket = consoleTickets.issue(1, 'console', 7)
  for (let i = 0; i < consoleTickets.USOS_CONSOLA; i++) consoleTickets.consume(ticket)
  assert.equal(consoleTickets.consume(ticket), null)
})

test('el claim dice de quien es, en todos los canjes y no solo en el primero', () => {
  // Es lo que permite revalidar el acceso en CADA canal, que es lo que sostiene
  // la seguridad ahora que el ticket dejo de ser de un solo uso.
  const ticket = consoleTickets.issue(42, 'console', 7)
  const primero = consoleTickets.consume(ticket)
  const segundo = consoleTickets.consume(ticket)
  for (const claim of [primero, segundo]) {
    assert.equal(claim.userId, 7)
    assert.equal(claim.vmId, 42)
    assert.equal(claim.kind, 'console')
  }
})

test('suspender una cuenta mata sus tickets aunque les queden usos', () => {
  const mio = consoleTickets.issue(1, 'console', 99)
  const ajeno = consoleTickets.issue(1, 'console', 100)
  assert.equal(consoleTickets.revokeForUser(99), 1)
  assert.equal(consoleTickets.consume(mio), null)
  assert.ok(consoleTickets.consume(ajeno))
})

// --------------------------------------------------------------------------
// Lo que el cliente manda antes de que haya a donde escribirlo
// --------------------------------------------------------------------------

/** Un WebSocket de mentira con lo justo: emitir mensajes y sacar oyentes. */
function wsFalso () {
  const oyentes = []
  return {
    on: (evento, fn) => { if (evento === 'message') oyentes.push(fn) },
    off: (evento, fn) => {
      const i = oyentes.indexOf(fn)
      if (i >= 0) oyentes.splice(i, 1)
    },
    /** Simula un mensaje entrante. Se pierde si nadie lo escucha, como el de verdad. */
    recibir: (data) => oyentes.forEach((fn) => fn(data)),
    get oyentes () { return oyentes.length }
  }
}

/**
 * EL BUG QUE COSTO MEDIA TARDE, y que ningun test unitario habria encontrado
 * porque solo aparece de punta a punta.
 *
 * `ws` emite los mensajes a medida que llegan y los que no tienen oyente SE
 * PIERDEN. Atender una consola arranca con trabajo asincronico -- leer la fila y
 * correr `virsh dumpxml`, cientos de milisegundos-- y en SPICE **habla primero
 * el cliente**: manda su cabecera de enlace apenas abre.
 *
 * Sintoma: el WebSocket abre bien, no da ningun error, y del servidor no vuelve
 * jamas un solo byte. Medido el 2026-08-21 contra la VM `test111`: por TCP
 * directo el servidor contestaba su cabecera, a traves del proxy no.
 */
test('lo que llega mientras se averigua el destino no se pierde', async () => {
  const ws = wsFalso()
  const volcar = acumularDesdeYa(ws)

  // El cliente habla ya, como hace de verdad.
  ws.recibir('cabecera-de-enlace')
  ws.recibir('y-algo-mas')

  // Y recien despues el panel termina de averiguar a donde conectarse.
  await new Promise((r) => setTimeout(r, 5))

  const escrito = []
  volcar((d) => escrito.push(d))
  assert.deepEqual(escrito, ['cabecera-de-enlace', 'y-algo-mas'])
})

test('al volcar deja de acumular: lo siguiente va derecho', () => {
  const ws = wsFalso()
  const volcar = acumularDesdeYa(ws)
  assert.equal(ws.oyentes, 1)
  volcar(() => {})
  // El oyente temporal se saca, o cada mensaje se guardaria para siempre en un
  // arreglo que nadie vacia.
  assert.equal(ws.oyentes, 0)
})

test('volcar dos veces no repite lo que ya se escribio', () => {
  const ws = wsFalso()
  const volcar = acumularDesdeYa(ws)
  ws.recibir('hola')
  const escrito = []
  volcar((d) => escrito.push(d))
  volcar((d) => escrito.push(d))
  assert.deepEqual(escrito, ['hola'])
})

// --------------------------------------------------------------------------
// El XML tiene que ser XML
// --------------------------------------------------------------------------

/**
 * LA TRAMPA QUE YA ESTABA DOCUMENTADA EN ESTE REPO, y en la que se volvio a
 * caer igual.
 *
 * `--` adentro de un comentario XML es ILEGAL, y es el estilo normal de escribir
 * de todo este codigo: se usa como raya. libvirt rechaza el dominio entero con
 * «Double hyphen within comment», asi que un comentario explicando por que un
 * bloque es como es alcanza para que NINGUNA VM se pueda definir.
 *
 * `make-unattend.sh` lo advierte desde hace meses, sobre su propio heredoc. Este
 * test es la version que no depende de que alguien lea la advertencia.
 */
test('los comentarios del XML no llevan doble guion', () => {
  for (const osFamily of ['linux', 'windows']) {
    const xml = libvirtXml.buildDomainXml({ ...BASE, osFamily })
    const comentarios = xml.match(/<!--[\s\S]*?-->/g) || []
    for (const c of comentarios) {
      const adentro = c.slice(4, -3)
      assert.ok(!adentro.includes('--'), `comentario ilegal: ${c.slice(0, 80)}`)
    }
  }
})

/**
 * Y la comprobacion de fondo: que el XML PARSEE. Se saltea donde no este
 * `xmllint`, que es lo unico de este archivo que depende del host.
 */
test('el XML generado esta bien formado', (t) => {
  const { execFileSync } = require('node:child_process')
  const fs = require('node:fs')
  const os = require('node:os')
  const path = require('node:path')

  for (const osFamily of ['linux', 'windows']) {
    const xml = libvirtXml.buildDomainXml({
      ...BASE, osFamily, installIsoPath: '/i.iso', driversIsoPath: '/v.iso', kitIsoPath: '/k.iso'
    })
    const tmp = path.join(os.tmpdir(), `vpscp-dom-${osFamily}.xml`)
    fs.writeFileSync(tmp, xml)
    try {
      execFileSync('xmllint', ['--noout', tmp], { stdio: 'pipe' })
    } catch (err) {
      if (err.code === 'ENOENT') { fs.unlinkSync(tmp); return t.skip('xmllint no esta instalado') }
      fs.unlinkSync(tmp)
      throw new Error(`el XML de ${osFamily} no parsea: ${String(err.stderr || err.message).trim()}`)
    }
    fs.unlinkSync(tmp)
  }
})

// --------------------------------------------------------------------------
// La contrapresion del proxy
// --------------------------------------------------------------------------

/**
 * WebSocket de mentira que NO drena solo: lo enviado queda en la cola hasta que
 * la prueba llama a `drenar()`. Es lo que hace un navegador del otro lado de un
 * enlace mas lento que lo que produce SPICE.
 *
 * No expone callback de `send` a proposito: la primera version del proxy
 * reanudaba desde ahi y por eso se trababa (ver `empalmar`). Si alguien vuelve a
 * atarle la reanudacion a un evento del envio, estas pruebas dejan de pasar.
 */
function wsQueNoDrena () {
  return {
    OPEN: 1,
    readyState: 1,
    bufferedAmount: 0,
    enviados: [],
    on () {},
    close () {},
    send (data) { this.bufferedAmount += data.length; this.enviados.push(data) },
    drenar () { this.bufferedAmount = 0 }
  }
}

/** Socket de mentira con la parte de `net.Socket` que el proxy usa. */
function socketDeSpiceFalso () {
  const oyentes = {}
  return {
    destroyed: false,
    pausado: false,
    on (ev, fn) { oyentes[ev] = fn },
    emit (ev, arg) { if (oyentes[ev]) oyentes[ev](arg) },
    isPaused () { return this.pausado },
    pause () { this.pausado = true },
    resume () { this.pausado = false },
    write () {},
    destroy () { this.destroyed = true }
  }
}

const esperar = (ms) => new Promise((r) => setTimeout(r, ms))

/** Llena la cola del navegador de mentira hasta pasar el tope. */
function llenar (socket, megas = 2) {
  for (let i = 0; i < megas * 16; i++) socket.emit('data', Buffer.alloc(64 * 1024))
}

test('si el navegador no drena, el proxy frena a SPICE en vez de encolar sin fin', () => {
  // Es de donde salia el lag: `ws.send()` no bloquea ni falla, encola en memoria
  // del proceso. Sin frenar la lectura, la cola crece y todo lo que el usuario
  // ve pasa a ser pantalla cada vez mas vieja, sin recuperarse nunca.
  const ws = wsQueNoDrena()
  const socket = socketDeSpiceFalso()
  const cerrar = spiceProxy.empalmar(ws, socket)

  llenar(socket)

  assert.ok(socket.isPaused(), 'el socket de SPICE tendria que haber quedado pausado')
  assert.ok(ws.bufferedAmount > 1024 * 1024, 'la prueba no llego a llenar la cola')
  cerrar()
})

test('cuando la cola se vacia, la lectura se reanuda sola', async () => {
  // La otra mitad, y la que se rompio en produccion: el 2026-08-22 la
  // reanudacion colgaba de la callback de `ws.send()`, que corre cuando el cuadro
  // se le ENTREGO al socket y no cuando el socket lo mando. Si la ultima callback
  // pendiente corria con la cola todavia alta, no reanudaba nadie --- y ya no
  // quedaban callbacks, porque el socket pausado no trae datos nuevos ---. La
  // consola se congelaba hasta que el usuario apretaba F5.
  //
  // Por eso esta prueba NO toca ningun evento del envio: drena y espera. Lo unico
  // que puede sacarla de la pausa es el vigilante.
  const ws = wsQueNoDrena()
  const socket = socketDeSpiceFalso()
  const cerrar = spiceProxy.empalmar(ws, socket)

  llenar(socket)
  assert.ok(socket.isPaused())

  ws.drenar()
  await esperar(120)
  assert.equal(socket.isPaused(), false, 'quedo trabado: esto es el congelamiento que reporto el usuario')
  cerrar()
})

test('el vigilante no queda vivo despues de cerrar el empalme', async () => {
  // Un `setInterval` por consola cerrada es una fuga: el ciber abre y cierra
  // consolas todo el dia.
  const ws = wsQueNoDrena()
  const socket = socketDeSpiceFalso()
  const cerrar = spiceProxy.empalmar(ws, socket)

  llenar(socket)
  assert.ok(socket.isPaused())
  cerrar()

  ws.drenar()
  await esperar(120)
  // Si el temporizador siguiera vivo habria reanudado un socket ya destruido.
  assert.ok(socket.destroyed, 'cerrar tiene que destruir el socket')
})

test('una rafaga chica no frena nada', () => {
  // El caso normal --- un refresco de pantalla --- no tiene que pagar ni una
  // pausa: frenar de mas seria agregarle latencia a lo que ya andaba bien.
  const ws = wsQueNoDrena()
  const socket = socketDeSpiceFalso()
  const cerrar = spiceProxy.empalmar(ws, socket)

  socket.emit('data', Buffer.alloc(8 * 1024))
  assert.equal(socket.isPaused(), false)
  cerrar()
})

test('el buffer de salida del audio esta declarado y no librado al default', () => {
  /*
    Los ~46 ms que QEMU usa por defecto son menos de lo que dura un hipo del
    planificador del host con veinte VMs prendidas, y ahi la tarjeta emulada se
    queda sin muestras: eso es el sonido que se corta y vuelve. El colchon del
    lado del navegador --- `audioConsola.ts` --- tapa el jitter de la RED; este
    tapa el del HOST, que es un problema distinto y no se arregla con el otro.
  */
  const xml = libvirtXml.buildDomainXml({ ...BASE })
  assert.match(xml, /<output bufferLength='100000'\/>/)
})
