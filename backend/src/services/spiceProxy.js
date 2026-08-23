'use strict'

const net = require('node:net')
const db = require('../db/knex')
const hostInventory = require('./hostInventory')
const { acumularDesdeYa } = require('./consolePipe')

/**
 * Proxy de la consola grafica: bytes crudos entre el WebSocket del navegador y
 * el puerto SPICE de la VM, que libvirt deja en `127.0.0.1` y que nunca sale
 * del host.
 *
 * ------------------------------------------------------------------------
 * POR QUE HACE FALTA UN PROXY
 * ------------------------------------------------------------------------
 *
 * SPICE no habla WebSocket: es TCP pelado. El navegador no puede abrir un
 * socket TCP, asi que alguien tiene que traducir. Es lo mismo que hacia el proxy
 * que este archivo reemplaza, y por el mismo motivo.
 *
 * ------------------------------------------------------------------------
 * LA DIFERENCIA QUE IMPORTA: UN CANAL, UNA CONEXION
 * ------------------------------------------------------------------------
 *
 * El protocolo anterior usaba un solo socket. SPICE abre **una conexion TCP por
 * canal** -- main,
 * display, inputs, cursor, playback --, asi que el navegador abre VARIOS
 * WebSockets contra la misma URL y cada uno cae aca por separado.
 *
 * Esta funcion no necesita saberlo: cada llamada abre su propio socket y lo
 * empalma con su propio WebSocket. Lo que si hubo que cambiar por esto es el
 * TICKET, que era de un solo uso y dejaba conectar solo al primer canal (ver
 * `consoleTickets.js`).
 *
 * El puerto se relev a en vivo con `describeDomain` y no se lee de la fila de la
 * base, porque libvirt lo reasigna con `autoport='yes'` en cada arranque.
 */
/**
 * Cuantos bytes se dejan encolados hacia el navegador antes de frenar a SPICE.
 *
 * ------------------------------------------------------------------------
 * ESTE NUMERO ES, LITERALMENTE, CUANTO LAG SE PERMITE
 * ------------------------------------------------------------------------
 *
 * Todo lo que este encolado es pantalla que el usuario todavia no vio. Dividido
 * por el ancho de banda de subida, da los segundos de atraso del peor caso:
 *
 *     tope / ancho de banda = atraso maximo
 *
 * El mega que habia aca salia de suponer un enlace de ~16 Mbit/s, y con eso la
 * cuenta cerraba en medio segundo. El enlace real de este host no es ese. Medido
 * sobre una sesion viva --- la misma medicion que esta en
 * `deploy/network/sysctl.d-consola` --- el socket lograba 633 kbit/s con 170 ms
 * de ida y vuelta. Con ese numero, un mega es **trece segundos** de pantalla
 * vieja en la cola: se mueve el mouse y el puntero llega cuando ya se solto.
 *
 * Y es el peor tipo de lentitud que puede tener una consola, porque no se
 * degrada la imagen: se degrada el TIEMPO. SPICE sabe bajar la calidad y saltear
 * cuadros, pero solo si el transporte le hace contrapresion antes; mientras haya
 * lugar en la cola, sigue produciendo a full.
 *
 * 256 KB sobre 633 kbit/s son ~3 s en el peor caso y ~0,4 s sobre 5 Mbit/s, y
 * ese es el punto: la cola deja de ser el cuello de botella y el que decide pasa
 * a ser SPICE, que para eso tiene los heuristicos. Mas bajo tampoco conviene:
 * por debajo de un cuadro entero comprimido se lo frena en medio de cada
 * refresco normal y la imagen se entrecorta sin necesidad.
 */
const TOPE_EN_VUELO = 256 * 1024

/**
 * Cada cuanto se mira la cola mientras el empalme esta frenado.
 *
 * Corto porque es latencia que se le agrega a la imagen justo cuando el enlace
 * viene apretado, y barato porque el temporizador solo existe durante la pausa.
 */
const INTERVALO_DE_VIGILANCIA = 25

/**
 * Empalma un WebSocket con un socket TCP, en los dos sentidos.
 *
 * ------------------------------------------------------------------------
 * LA CONTRAPRESION NO ES UN DETALLE: ES DE DONDE SALE EL LAG
 * ------------------------------------------------------------------------
 *
 * QEMU escribe en el socket de SPICE tan rapido como el host puede generar
 * pantalla. El navegador esta del otro lado de un tunel con ~30 ms y el ancho de
 * banda de una subida hogareña. Cuando el segundo no da abasto, `ws.send()` NO
 * bloquea ni falla: encola en memoria del proceso, sin limite.
 *
 * El resultado es la peor forma de lentitud que puede tener una consola. No se
 * pierde nada y no se corta nada: la cola crece, y todo lo que el usuario ve
 * pasa a ser pantalla vieja, cada vez mas vieja. Mueve el mouse y el puntero
 * llega tres segundos despues. Y **no se recupera solo**, porque nada le avisa a
 * SPICE que afloje: mientras haya cola, sigue produciendo.
 *
 * SPICE sabe adaptarse -- baja la calidad, saltea cuadros -- pero solo si el
 * transporte le hace contrapresion. Este es el transporte, y no se la hacia.
 *
 * Con `socket.pause()` el kernel deja de leer del puerto de SPICE, la ventana
 * TCP se cierra, QEMU ve el socket lleno y ajusta lo que manda. Es la unica
 * forma de que la consola se degrade en CALIDAD en vez de degradarse en RETRASO,
 * que es lo que uno quiere cuando el enlace no alcanza.
 *
 * Frenar es la mitad facil. La dificil es volver a arrancar, y hay un solo lugar
 * de donde puede salir esa senal sin depender de que ocurra otro evento: ver
 * `vigilante` mas abajo.
 *
 * El sentido contrario -- teclado y mouse hacia la VM -- no lleva contrapresion a
 * proposito: son unos pocos bytes por evento, nunca hay cola, y frenar ahi seria
 * agregar latencia justo en lo que tiene que ser inmediato.
 */
function empalmar (ws, socket) {
  /**
   * Vigila la cola MIENTRAS este empalme esta frenado, y nada mas.
   *
   * La primera version de esto reanudaba desde la callback de `ws.send()`, y se
   * trababa. El motivo esta en como `ws` calcula la cola:
   *
   *     bufferedAmount = socket._writableState.length + sender._bufferedBytes
   *
   * La callback de `send` corre cuando el cuadro se le ENTREGO al socket, no
   * cuando el socket lo mando: en ese momento `_writableState.length` puede
   * seguir alto. Si eso pasa justo en la ULTIMA callback pendiente, la condicion
   * para reanudar da falso... y ya no queda ninguna callback por correr, porque
   * el socket de SPICE esta pausado y no entran datos nuevos. La consola se
   * congela para siempre y solo la destraba recargar la pagina, que abre un
   * empalme nuevo.
   *
   * Un temporizador no tiene ese problema: no depende de que ocurra un evento
   * mas. Vive solamente mientras hay pausa, asi que una consola que va comoda no
   * paga ni un tick.
   */
  let vigilante = null
  const dejarDeVigilar = () => {
    if (vigilante) { clearInterval(vigilante); vigilante = null }
  }
  const reanudarSiDreno = () => {
    if (ws.readyState !== ws.OPEN || socket.destroyed) return dejarDeVigilar()
    if (ws.bufferedAmount > TOPE_EN_VUELO) return
    dejarDeVigilar()
    if (socket.isPaused()) socket.resume()
  }

  const cleanup = () => {
    dejarDeVigilar()
    socket.destroy()
    if (ws.readyState === ws.OPEN || ws.readyState === ws.CONNECTING) ws.close()
  }

  ws.on('message', (data) => {
    if (!socket.destroyed) socket.write(data)
  })

  socket.on('data', (data) => {
    if (ws.readyState !== ws.OPEN) return
    ws.send(data)
    if (ws.bufferedAmount > TOPE_EN_VUELO && !socket.isPaused()) {
      socket.pause()
      vigilante = setInterval(reanudarSiDreno, INTERVALO_DE_VIGILANCIA)
    }
  })

  ws.on('close', () => socket.destroy())
  ws.on('error', cleanup)
  socket.on('close', cleanup)
  return cleanup
}

function attach (ws, vmId) {
  // SINCRONO y antes de cualquier `await`. El porque, en `consolePipe.js`: en
  // SPICE habla primero el cliente, y averiguar el puerto lleva su tiempo.
  const volcar = acumularDesdeYa(ws)
  return conectar(ws, vmId, volcar).catch((err) => {
    if (ws.readyState === ws.OPEN) ws.close(1011, 'Error interno de la consola')
    throw err
  })
}

async function conectar (ws, vmId, volcar) {
  const vm = await db('vms').where({ id: vmId }).first()
  if (!vm) return ws.close(1011, 'La VM ya no existe')

  const info = await hostInventory.describeDomain(vm.name).catch(() => null)
  if (!info || !info.spice_port) return ws.close(1011, 'La consola no esta disponible (la VM esta apagada?)')

  const socket = net.connect({ host: '127.0.0.1', port: info.spice_port })

  // Sin esto, cada mensaje chico del canal de inputs espera hasta 40 ms a que
  // Nagle junte otro. En una consola remota eso es latencia visible al escribir:
  // se teclea y las letras aparecen a tirones.
  socket.setNoDelay(true)

  empalmar(ws, socket)
  // Lo que el cliente mando mientras se averiguaba el puerto. Escribir en un
  // `net.Socket` que todavia esta conectando es valido: Node lo encola y lo
  // manda al establecerse la conexion.
  volcar((data) => socket.write(data))

  // El error de conexion se distingue del resto: es el unico que tiene un motivo
  // que le sirva a quien esta mirando la pantalla.
  socket.once('error', (err) => {
    if (socket.connecting) ws.close(1011, 'No se pudo conectar a la consola de la VM')
    else console.warn(`[consola] ${vm.name}: se corto la conexion -- ${err.message}`)
  })
}

module.exports = { attach, empalmar }
