'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const libvirtXml = require('../src/services/libvirtXml')

const BASE = {
  name: 'vm-fixture',
  uuid: '11111111-2222-3333-4444-555555555555',
  vcpus: 2,
  memoryMb: 2048,
  diskPath: '/var/lib/libvirt/images/vm-fixture.qcow2',
  mac: '52:54:00:aa:bb:cc',
  bridge: 'vmlan'
}

const fixture = (n) => fs.readFileSync(path.join(__dirname, 'fixtures', n), 'utf8')

/**
 * Que cambio respecto del XML que el panel generaba ANTES del arranque por
 * dispositivo. Compara linea a linea en vez de hacer un `assert.equal` del texto
 * entero: lo que hay que sostener no es que el XML sea identico -- cambio a
 * proposito-- sino que NO cambio nada mas que lo previsto. Un `equal` a secas
 * obligaria a reescribir el esperado cada vez y dejaria de avisar.
 */
function diffDeLineas (viejo, nuevo) {
  // Se recorta el margen: la indentacion cambia segun donde quede anidado el
  // bloque y no es lo que este test cuida.
  //
  // Y se descartan los COMENTARIOS del XML. El generador explica adentro del
  // XML por que cada bloque es como es -- que se lee al hacer `virsh dumpxml`,
  // que es donde alguien lo va a estar mirando --, pero un comentario no es
  // estructura: contarlos hacia que agregar una linea de explicacion rompiera
  // este test y obligara a copiar el texto del comentario adentro del esperado.
  const l = (s) => s
    .replace(/<!--[\s\S]*?-->/g, '')
    .split('\n').map((x) => x.trim()).filter((x) => x !== '')
  const antes = l(viejo)
  const despues = l(nuevo)
  const cuenta = (arr) => arr.reduce((m, x) => m.set(x, (m.get(x) || 0) + 1), new Map())
  const a = cuenta(antes)
  const d = cuenta(despues)
  const agregadas = []
  const quitadas = []
  for (const [linea, n] of d) {
    const extra = n - (a.get(linea) || 0)
    for (let i = 0; i < extra; i++) agregadas.push(linea)
  }
  for (const [linea, n] of a) {
    const faltan = n - (d.get(linea) || 0)
    for (let i = 0; i < faltan; i++) quitadas.push(linea)
  }
  return { agregadas, quitadas }
}

test('respecto del XML original: el arranque por dispositivo y la consola nueva', () => {
  const xml = libvirtXml.buildDomainXml({ ...BASE, osFamily: 'linux', isolated: true })
  const { agregadas, quitadas } = diffDeLineas(fixture('domain-linux.xml'), xml)

  assert.deepEqual(quitadas.sort(), [
    "<boot dev='hd'/>",              // el arranque global, reemplazado por el de cada dispositivo
    "<graphics type='vnc' port='-1' autoport='yes' listen='127.0.0.1'>",
    "<model type='virtio'/>",        // el video; el de la interfaz de red sigue estando
    "<audio id='1' type='none'/>",   // la VM no tenia placa de sonido en absoluto
    // Los dos que cambiaron con la puesta a punto. El disco cambio de atributos
    // y la CPU dejo de ser una linea suelta para llevar topologia adentro.
    "<driver name='qemu' type='qcow2' discard='unmap'/>",
    "<cpu mode='host-passthrough' check='none' migratable='on'/>"
  ].sort())

  assert.deepEqual(agregadas.sort(), [
    "<boot order='1'/>",             // el disco, que ahora dice su orden
    '<disk type=\'file\' device=\'cdrom\'>',
    '<driver name=\'qemu\' type=\'raw\'/>',
    '<readonly/>',
    "<target dev='sdc' bus='sata'/>",
    '</disk>',
    // La consola grafica, con su compresion.
    "<graphics type='spice' port='-1' autoport='yes' listen='127.0.0.1'>",
    "<image compression='auto_glz'/>",
    "<jpeg compression='auto'/>",
    "<zlib compression='auto'/>",
    "<playback compression='on'/>",
    "<streaming mode='all'/>",
    "<model type='qxl' ram='65536' vram='65536' vgamem='16384' heads='1'/>",
    // Audio de verdad.
    "<sound model='ich9'/>",
    // Y el canal sin el cual no hay redimensionado.
    "<channel type='spicevmc'>",
    "<target type='virtio' name='com.redhat.spice.0'/>",
    '</channel>',
    // ---- La puesta a punto ----
    // Un hilo aparte para la E/S del disco, para que el bucle principal de QEMU
    // --- que atiende el audio y la consola --- no se frene cuando la VM escribe.
    '<iothreads>1</iothreads>',
    "<driver name='qemu' type='qcow2' cache='writeback' io='threads' discard='unmap' detect_zeroes='unmap' iothread='1'/>",
    // El puerto trasero de VMware, que nadie usa y cada acceso cuesta una salida.
    "<vmport state='off'/>",
    // `migratable='off'` expone INVTSC; la topologia evita que las ramas cliente
    // de Windows ignoren los vcpu que exceden su tope de sockets.
    "<cpu mode='host-passthrough' check='none' migratable='off'>",
    "<topology sockets='1' cores='2' threads='1'/>",
    '</cpu>',
    // El buffer de salida del audio, en microsegundos.
    "<audio id='1' type='spice'>",
    "<output bufferLength='100000'/>",
    '</audio>'
  ].sort())
})

test('sin ISO: la bandeja de instalacion existe pero esta vacia', () => {
  const xml = libvirtXml.buildDomainXml({ ...BASE })
  assert.ok(xml.includes("<target dev='sdc' bus='sata'/>"), 'falta la bandeja sdc')
  // Vacia = sin `<source>`. Una bandeja con `<source>` a un archivo inexistente
  // hace que QEMU no arranque el dominio.
  const bandeja = xml.slice(xml.indexOf("device='cdrom'"), xml.indexOf("<target dev='sdc'"))
  assert.ok(!bandeja.includes('<source'), 'la bandeja vacia no puede traer <source>')
})

test('el bloque <os> ya no lleva arranque global', () => {
  // Es la condicion que hace posible reordenar sin reescribir <os>. Si alguien
  // lo vuelve a poner, libvirt le da prioridad y el orden por dispositivo deja
  // de tener efecto -- en silencio.
  const xml = libvirtXml.buildDomainXml({ ...BASE })
  assert.ok(!xml.includes('<boot dev='), 'volvio el arranque global al bloque <os>')
})

test('con ISO montada, el CD arranca primero y el disco segundo', () => {
  const xml = libvirtXml.buildDomainXml({ ...BASE, installIsoPath: '/var/lib/libvirt/isos/ubuntu.iso' })
  const posCd = xml.indexOf("<target dev='sdc' bus='sata'/>")
  const posDisco = xml.indexOf("<target dev='vda' bus='virtio'/>")

  assert.ok(xml.includes("<source file='/var/lib/libvirt/isos/ubuntu.iso'/>"))
  // El orden del disco pasa a 2 y el del CD a 1.
  assert.ok(xml.slice(posDisco).startsWith("<target dev='vda' bus='virtio'/>\n      <boot order='2'/>"))
  assert.ok(xml.slice(posCd).includes("<boot order='1'/>"))
})

test('al expulsar vuelve a arrancar del disco', () => {
  const xml = libvirtXml.buildDomainXml({ ...BASE, installIsoPath: null })
  const posDisco = xml.indexOf("<target dev='vda' bus='virtio'/>")
  assert.ok(xml.slice(posDisco).startsWith("<target dev='vda' bus='virtio'/>\n      <boot order='1'/>"))
})

test('seed, instalacion y drivers conviven sin pisarse de target', () => {
  const xml = libvirtXml.buildDomainXml({
    ...BASE,
    osFamily: 'windows',
    seedIsoPath: '/var/lib/libvirt/images/seeds/vm-fixture-seed.iso',
    installIsoPath: '/var/lib/libvirt/isos/win2022.iso',
    driversIsoPath: '/var/lib/libvirt/isos/virtio-win.iso'
  })
  for (const target of ['sdb', 'sdc', 'sdd']) {
    assert.equal(
      (xml.match(new RegExp(`<target dev='${target}' bus='sata'/>`, 'g')) || []).length, 1,
      `${target} tiene que aparecer exactamente una vez`
    )
  }
  // El de drivers NO arranca nunca: si tuviera orden competiria con el instalador.
  const drivers = xml.slice(xml.indexOf('virtio-win.iso'))
  assert.ok(!drivers.slice(0, drivers.indexOf('</disk>')).includes('<boot order='))
})

test('el seed de cloud-init quedo igual que antes', () => {
  const xml = libvirtXml.buildDomainXml({
    ...BASE, osFamily: 'windows', seedIsoPath: '/var/lib/libvirt/images/seeds/vm-fixture-seed.iso'
  })
  const { quitadas } = diffDeLineas(fixture('domain-windows-seed.xml'), xml)
  // Lo que desaparece es lo de siempre mas la consola vieja. La linea del seed
  // NO esta en esta lista, que es lo que el test cuida: el mecanismo por el que
  // la VM recibe su IP y su contrasena no se toco al cambiar de protocolo.
  assert.deepEqual(quitadas.sort(), [
    "<boot dev='hd'/>",
    "<graphics type='vnc' port='-1' autoport='yes' listen='127.0.0.1'>",
    "<model type='vga'/>",
    "<audio id='1' type='none'/>",
    "<driver name='qemu' type='qcow2' discard='unmap'/>",
    "<cpu mode='host-passthrough' check='none' migratable='on'/>"
  ].sort())
  assert.ok(xml.includes("<target dev='sdb' bus='sata'/>"))
})

test('un nombre de ISO con espacios y comillas no rompe el XML', () => {
  // El host tiene ISOs con espacios en el nombre; y un `'` sin escapar cerraria
  // el atributo y convertiria el resto de la ruta en markup.
  const xml = libvirtXml.buildDomainXml({
    ...BASE, installIsoPath: "/var/lib/libvirt/isos/Windows 10 IoT's LTSC.iso"
  })
  assert.ok(xml.includes("<source file='/var/lib/libvirt/isos/Windows 10 IoT&apos;s LTSC.iso'/>"))
})
