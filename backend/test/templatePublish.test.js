'use strict'

const templateKit = require('../src/services/templateKit')
const test = require('node:test')
const assert = require('node:assert/strict')

const templatePublish = require('../src/services/templatePublish')
const vmTyping = require('../src/services/vmTyping')

/**
 * Publicar una VM como plantilla.
 *
 * Se prueba la DECISION, que es pura, y no el pipeline: `qemu-img convert` y
 * `virt-sysprep` necesitan un host con libguestfs y discos de verdad, igual que
 * pasa con el resto de `vmProvisioning`. Es la misma linea que ya trazo
 * `osInspect`, que separo `parseInspectorXml` para poder probarlo contra una
 * salida guardada.
 */

/** Hechos de una VM que se puede publicar sin objeciones. */
function hechosSanos (extra = {}) {
  return {
    rolDelDueno: 'admin',
    estado: 'shut off',
    operacionEnCurso: false,
    otraPublicacionActiva: false,
    espacioLibre: 500 * 1024 ** 3,
    tamanoAsignado: 12 * 1024 ** 3,
    tamanoVirtualGb: 40,
    memoryMb: 4096,
    vmName: 'plantilla-mint',
    inspeccion: { family: 'linux', name: 'Linux Mint 22.3', variant: 'linuxmint', windowsBranch: null },
    marcas: { provisionador: true, guestAgent: true, virtio: true, spiceAgent: true, tieneEscritorio: true },
    sysprepHecho: null,
    tieneBackingFile: false,
    seInspecciono: true,
    ...extra
  }
}

test('una VM apagada de un administrador, con el kit puesto, se publica sin objeciones', () => {
  const r = templatePublish.decidirPreflight(hechosSanos())
  assert.deepEqual(r.problemas, [])
  assert.deepEqual(r.avisos, [])
  assert.equal(r.sugerido.provisioner, 'cloud-init')
  assert.equal(r.sugerido.os_family, 'linux')
  assert.equal(r.sugerido.os_variant, 'linuxmint')
})

test('el disco de un cliente no se publica: sus archivos serian la base de todas las VMs futuras', () => {
  const r = templatePublish.decidirPreflight(hechosSanos({ rolDelDueno: 'user' }))
  assert.equal(r.problemas.length, 1)
  assert.match(r.problemas[0], /administradoras/)
})

test('una VM encendida no se publica: se copiaria un filesystem a medio sincronizar', () => {
  const r = templatePublish.decidirPreflight(hechosSanos({ estado: 'running' }))
  assert.ok(r.problemas.some((p) => /apagada/.test(p)))
})

test('con otra publicacion en curso se rechaza: el host tiene un solo disco', () => {
  const r = templatePublish.decidirPreflight(hechosSanos({ otraPublicacionActiva: true }))
  assert.ok(r.problemas.some((p) => /otra publicación/i.test(p)))
})

test('sin espacio se rechaza antes de empezar, con las dos cifras a la vista', () => {
  const r = templatePublish.decidirPreflight(hechosSanos({
    espacioLibre: 3 * 1024 ** 3, tamanoAsignado: 12 * 1024 ** 3
  }))
  const problema = r.problemas.find((p) => /espacio/.test(p))
  assert.ok(problema)
  assert.match(problema, /12\.0 GB/)
  assert.match(problema, /3\.0 GB/)
})

/**
 * Con la VM encendida no se inspecciona el disco -- se estaria leyendo algo que
 * alguien esta escribiendo--, asi que tampoco se puede afirmar que no haya
 * sistema operativo. Decirlo igual agregaba un segundo problema que ademas era
 * falso: el operador leia que su Windows no tiene sistema operativo.
 */
test('con la VM encendida no se afirma que no haya sistema operativo: no se miro', () => {
  const r = templatePublish.decidirPreflight(hechosSanos({
    estado: 'running', seInspecciono: false, inspeccion: null
  }))
  assert.equal(r.problemas.length, 1)
  assert.match(r.problemas[0], /apagada/)
})

test('un disco sin sistema operativo no es una plantilla, y ahi no hay nada que sugerir', () => {
  const r = templatePublish.decidirPreflight(hechosSanos({ inspeccion: null, seInspecciono: true }))
  assert.ok(r.problemas.some((p) => /sistema operativo/.test(p)))
  assert.equal(r.sugerido, null)
})

/**
 * El caso que bloqueaba a Windows 11.
 *
 * `virt-inspector` no reporta un Windows si no puede leer su registro, y
 * libguestfs se niega a bajar una colmena de mas de 100 MiB. El `SOFTWARE` de un
 * Windows 11 24H2 pasa ese numero por su cuenta --- medido: 114.556.928 bytes
 * contra 100.401.152 del Windows 10 del mismo host ---, asi que el preflight
 * decia «no se encontro ningun sistema operativo» sobre un Windows entero,
 * generalizado y arrancable, y como eso es un PROBLEMA la publicacion no salia.
 *
 * Que no sea un caso de borde es lo que obliga a cubrirlo: la colmena solo
 * crece, asi que le va a pasar a toda plantilla de Windows 11 moderna.
 */
test('un Windows que se ve en el disco pero cuyo registro no se pudo leer se publica igual', () => {
  const r = templatePublish.decidirPreflight(hechosSanos({
    inspeccion: null,
    seInspecciono: true,
    windowsSinRegistro: true,
    marcas: { provisionador: true, guestAgent: true, virtio: true, spiceAgent: true, tieneEscritorio: true },
    sysprepHecho: true
  }))
  assert.deepEqual(r.problemas, [])
  assert.ok(r.avisos.some((a) => /registro/.test(a)),
    'tiene que decir POR QUE el formulario viene vacio: «completá el nombre» sin motivo se lee como que la imagen esta mal')
  assert.equal(r.sugerido.os_family, 'windows')
  assert.equal(r.sugerido.provisioner, 'cloudbase-init')
  // Sin registro no hay nombre de producto: cae al de la VM, que es lo unico que
  // se sabe.
  assert.equal(r.sugerido.name, 'plantilla-mint')
  assert.equal(r.sugerido.os_variant, null)
  assert.equal(r.sugerido.windows_branch, null)
})

test('sin registro y sin Windows en el disco si se afirma que no hay sistema operativo', () => {
  const r = templatePublish.decidirPreflight(hechosSanos({
    inspeccion: null, seInspecciono: true, windowsSinRegistro: false
  }))
  assert.ok(r.problemas.some((p) => /sistema operativo/.test(p)))
  assert.equal(r.sugerido, null)
})

/**
 * El aviso que da sentido a todo el trabajo: una imagen instalada a mano no
 * trae cloud-init, y publicarla sin decirlo produce una plantilla que arranca y
 * no hace nada -- sin IP y sin contraseña--. Antes eso se descubria con el
 * cliente adentro.
 */
test('sin cloud-init el provisionador es "none" y se avisa que el clon no recibe IP ni contraseña', () => {
  const r = templatePublish.decidirPreflight(hechosSanos({
    inspeccion: { family: 'linux', name: 'Debian 13', variant: 'debian', windowsBranch: null },
    marcas: { provisionador: false, guestAgent: true, virtio: true, spiceAgent: true, tieneEscritorio: true }
  }))
  assert.deepEqual(r.problemas, [])
  assert.equal(r.sugerido.provisioner, 'none')
  const aviso = r.avisos.find((a) => /cloud-init/.test(a))
  assert.ok(aviso)
  assert.match(aviso, /sin IP ni contraseña/)
})

test('en Windows la marca que se busca es cloudbase-init, no cloud-init', () => {
  const conCloudbase = templatePublish.decidirPreflight(hechosSanos({
    inspeccion: { family: 'windows', name: 'Windows 10 Enterprise LTSC', variant: null, windowsBranch: 'client' },
    marcas: { provisionador: true, guestAgent: true, virtio: true, spiceAgent: true, tieneEscritorio: true },
    sysprepHecho: true
  }))
  assert.equal(conCloudbase.sugerido.provisioner, 'cloudbase-init')
  assert.equal(conCloudbase.sugerido.windows_branch, 'client')
  assert.equal(conCloudbase.sugerido.default_user, 'Administrator')
  assert.deepEqual(conCloudbase.avisos, [])
})

test('sin agente de invitado se avisa: el panel se queda sin poder mirar adentro del clon', () => {
  const r = templatePublish.decidirPreflight(hechosSanos({
    marcas: { provisionador: true, guestAgent: false, virtio: true, spiceAgent: true, tieneEscritorio: true }
  }))
  assert.ok(r.avisos.some((a) => /agente de invitado/.test(a)))
})

test('un Windows sin rastro de sysprep se avisa por el SID compartido, pero no bloquea', () => {
  const r = templatePublish.decidirPreflight(hechosSanos({
    inspeccion: { family: 'windows', name: 'Windows 7', variant: null, windowsBranch: 'client' },
    marcas: { provisionador: true, guestAgent: true, virtio: true, spiceAgent: true, tieneEscritorio: true },
    sysprepHecho: false
  }))
  assert.deepEqual(r.problemas, [])
  assert.ok(r.avisos.some((a) => /SID/.test(a)))
})

/**
 * `null` es "no se pudo mirar" y `false` es "mire y no esta". Confundirlos haria
 * que un guestfish que falla se lea como una imagen sin generalizar, y el
 * operador iria a arreglar algo que no esta roto.
 */
test('no haber podido comprobar sysprep no es lo mismo que no haberlo corrido', () => {
  const r = templatePublish.decidirPreflight(hechosSanos({
    inspeccion: { family: 'windows', name: 'Windows 7', variant: null, windowsBranch: 'client' },
    marcas: { provisionador: true, guestAgent: true, virtio: true, spiceAgent: true, tieneEscritorio: true },
    sysprepHecho: null
  }))
  assert.ok(!r.avisos.some((a) => /SID/.test(a)))
})

test('el minimo de disco sale del tamaño VIRTUAL del origen: un overlay no puede ser mas chico que su backing file', () => {
  const r = templatePublish.decidirPreflight(hechosSanos({ tamanoVirtualGb: 64 }))
  assert.equal(r.sugerido.min_disk_gb, 64)
})

test('una VM nacida de otra plantilla avisa que la copia se aplana', () => {
  const r = templatePublish.decidirPreflight(hechosSanos({ tieneBackingFile: true }))
  assert.deepEqual(r.problemas, [])
  assert.ok(r.avisos.some((a) => /aplanar/.test(a)))
})

// --------------------------------------------------------------------------
// Nombre del archivo destino
// --------------------------------------------------------------------------

test('el nombre lleva fecha, para no pisar nunca un archivo ya publicado', () => {
  const nombre = templatePublish.nombreDeArchivo('Windows 10 LTSC', new Date(2026, 7, 20), () => false)
  assert.equal(nombre, 'windows-10-ltsc-20260820.qcow2')
})

/**
 * Republicar el mismo dia es el caso normal cuando algo salio mal en el primer
 * intento. Sin el sufijo, el segundo intento PISARIA el archivo del primero --
 * que es exactamente la operacion que corrompe en silencio a todas las VMs
 * creadas desde esa plantilla.
 */
test('publicar dos veces el mismo dia agrega sufijo en vez de pisar', () => {
  const ocupados = new Set(['debian-13-20260820.qcow2', 'debian-13-20260820-2.qcow2'])
  const nombre = templatePublish.nombreDeArchivo('Debian 13', new Date(2026, 7, 20), (f) => ocupados.has(f))
  assert.equal(nombre, 'debian-13-20260820-3.qcow2')
})

test('los acentos y los simbolos no llegan al nombre de archivo', () => {
  assert.equal(templatePublish.slugify('Ubuntu 26.04 «Ñandú» LTS'), 'ubuntu-26-04-nandu-lts')
})

test('el destino nunca puede salir del directorio de plantillas', () => {
  assert.throws(() => templatePublish.assertDentroDePlantillas('/var/lib/libvirt/templates/../images/javi.qcow2'),
    /queda fuera de/)
})

// --------------------------------------------------------------------------
// Progreso de qemu-img
// --------------------------------------------------------------------------

test('del bloque de progreso se toma el ultimo porcentaje, que es el mas nuevo', () => {
  assert.equal(templatePublish.parsearProgreso('    (12.00/100%)\r    (35.71/100%)\r'), 35.71)
})

test('un chunk sin porcentaje no mueve la barra', () => {
  assert.equal(templatePublish.parsearProgreso('cualquier cosa'), null)
})

// --------------------------------------------------------------------------
// Tipeo por send-key
// --------------------------------------------------------------------------

/**
 * LA razon por la que este mapa existe. QEMU infiere Shift para las LETRAS pero
 * no para los simbolos: un `#` mandado como `KEY_3` a secas llega al huesped
 * como `3`. Sin esta mitad, `-ExecutionPolicy` y las rutas con `:` se escriben
 * mal adentro de la VM y fallan con un error que no se parece a la causa.
 */
test('los simbolos viajan con Shift explicito: un "#" no puede llegar como "3"', () => {
  assert.deepEqual(vmTyping.teclasPara('#'), [['KEY_LEFTSHIFT', 'KEY_3']])
  assert.deepEqual(vmTyping.teclasPara('3'), [['KEY_3']])
  assert.deepEqual(vmTyping.teclasPara(':'), [['KEY_LEFTSHIFT', 'KEY_SEMICOLON']])
})

test('las mayusculas tambien llevan Shift, y las minusculas no', () => {
  assert.deepEqual(vmTyping.teclasPara('aA'), [['KEY_A'], ['KEY_LEFTSHIFT', 'KEY_A']])
})

test('el comando real del kit de Windows se traduce entero', () => {
  // La letra de unidad NO se afirma: el comando la busca. Lo que se afirma es
  // que arranque PowerShell sin politica de ejecucion de por medio y que no
  // haya quedado ninguna letra clavada --- que era el bug.
  const comando = templateKit.comandoDe('windows')
  const teclas = vmTyping.teclasPara(comando)
  // Que TODO caracter tenga traduccion: `teclasPara` lanza ante uno que no
  // sepa tipear, asi que llegar hasta aca con la misma cantidad ya lo prueba.
  assert.equal(teclas.length, comando.length)

  // Y que no haya quedado una letra de unidad clavada, que era el bug: con un
  // ISO de instalacion montado el kit no cae en `D:` sino en `E:` o `F:`.
  assert.doesNotMatch(comando, /\b[D-Z]:\\/, `el comando volvio a clavar una unidad: ${comando}`)
})

/**
 * El script original avisaba por stderr y seguia. Desde la consola eso se ve;
 * desde el panel no: la VM recibiria un comando al que le falta un caracter y el
 * error que vuelve no se parece en nada a la causa.
 */
test('un caracter que no se puede tipear aborta la traduccion, no se omite', () => {
  assert.throws(() => vmTyping.teclasPara('café'), /No se puede tipear/)
})

// --------------------------------------------------------------------------
// Sellado
// --------------------------------------------------------------------------

test('el sellado borra la identidad y las claves de host', () => {
  const ops = templatePublish.OPERACIONES_SELLADO.split(',')
  for (const obligatoria of ['machine-id', 'ssh-hostkeys']) {
    assert.ok(ops.includes(obligatoria), `falta la operacion de sellado "${obligatoria}"`)
  }
})

/**
 * Borrar `/var/lib/cloud` es LO MAS IMPORTANTE del sellado: si queda, cloud-init
 * cree que ya corrio y los clones arrancan sin contraseña y sin red -- el
 * sintoma que hace pensar que "la plantilla no anda".
 *
 * Va por `--delete` y no como operacion porque `virt-sysprep` no trae una para
 * esto, que es justo lo que se descubrio tarde (ver el test de abajo).
 */
test('el sellado borra el estado de cloud-init', () => {
  assert.ok(templatePublish.RUTAS_A_BORRAR.includes('/var/lib/cloud'))
})

/**
 * EL TEST QUE FALTABA, y que habria ahorrado una republicacion fallida de las
 * tres plantillas Linux del catalogo.
 *
 * La lista llevaba `cloud-init`, que suena a operacion de sellado y **no es una
 * operacion de virt-sysprep**. Una sola invalida hace fallar el comando ENTERO,
 * asi que el sellado -- y con el la publicacion de cualquier plantilla Linux --
 * fallaba siempre, y solo se veia al final de una conversion de varios minutos.
 *
 * Se saltea donde no este la herramienta: es lo unico de esta suite que depende
 * del host, y vale la excepcion porque es exactamente el desacuerdo entre lo que
 * el codigo cree y lo que el host tiene.
 */
test('todas las operaciones de sellado existen de verdad en virt-sysprep', (t) => {
  const { execFileSync } = require('node:child_process')
  let salida
  try {
    salida = execFileSync('virt-sysprep', ['--list-operations'], { encoding: 'utf8' })
  } catch {
    return t.skip('virt-sysprep no esta instalado en este host')
  }
  const disponibles = new Set(
    salida.split('\n').map((l) => l.trim().split(/\s+/)[0]).filter(Boolean)
  )
  const inventadas = templatePublish.OPERACIONES_SELLADO.split(',').filter((o) => !disponibles.has(o))
  assert.deepEqual(inventadas, [], `virt-sysprep no conoce: ${inventadas.join(', ')}`)
})

test('la lista de sellado es explicita y no delega en los defaults de libguestfs', () => {
  // `defaults` cambia de contenido entre versiones: lo que se le borra a una
  // plantilla dependeria de cuando se publico.
  assert.ok(!templatePublish.OPERACIONES_SELLADO.includes('defaults'))
})

// --------------------------------------------------------------------------
// Como se averigua QUE trae la imagen adentro
// --------------------------------------------------------------------------

/**
 * En Linux alcanza con la base de paquetes, pero hay dos nombres parecidos que
 * NO son lo que se busca: `cloud-guest-utils` y `qemu-utils` vienen en la imagen
 * cloud de Debian, y contarlos como cloud-init o como agente daria por buena una
 * plantilla que arranca sin IP.
 */
test('en Linux, cloud-guest-utils y qemu-utils no cuentan como cloud-init ni como agente', () => {
  assert.deepEqual(
    templatePublish.marcasDeLinux(['cloud-guest-utils', 'qemu-utils', 'grub-cloud-amd64']),
    { provisionador: false, guestAgent: false, spiceAgent: false, tieneEscritorio: false, virtio: true }
  )
  assert.deepEqual(
    templatePublish.marcasDeLinux(['cloud-init', 'qemu-guest-agent', 'spice-vdagent']),
    { provisionador: true, guestAgent: true, spiceAgent: true, tieneEscritorio: false, virtio: true }
  )
})

/**
 * EL HALLAZGO QUE OBLIGO A SEPARAR LAS DOS FAMILIAS. Medido el 2026-08-20 contra
 * `windows-10-ltsc-2021.qcow2`, que fue construida por `templates/payload/setup.ps1`
 * y por lo tanto TIENE cloudbase-init, virtio y el guest agent: `virt-inspector`
 * devuelve cinco entradas y tres son GUIDs crudos, porque para lo instalado por
 * MSI no resuelve el `DisplayName`.
 *
 * Detectar por ahi habria puesto «esta imagen no trae cloudbase-init» en TODAS
 * las plantillas Windows del panel. Lo estable son los directorios.
 */
test('en Windows el listado de aplicaciones son GUIDs: la deteccion va por directorios', () => {
  const comoLoDevuelveElInspector = [
    'microsoft edge', 'microsoft edge update',
    '{70392078-7a59-4df6-ba2e-64b44fd0709f}',
    '{ed85f19f-057a-4ee6-bc8d-f576deace78d}',
    '{fbe4d84c-c935-4f54-b96f-49316ceb5149}'
  ]
  // Por paquetes, una imagen COMPLETA se leeria como vacia.
  assert.equal(templatePublish.marcasDeLinux(comoLoDevuelveElInspector).provisionador, false)

  // Por directorios, que es lo que realmente dejan los tres instaladores.
  assert.deepEqual(
    templatePublish.marcasSegunDirectorios(['Cloudbase Solutions', 'Qemu-ga', 'Virtio-Win', 'SPICE Guest Tools', 'Windows NT']),
    { provisionador: true, guestAgent: true, virtio: true, spiceAgent: true, tieneEscritorio: true }
  )
})

/**
 * El fallo mas caro de los tres, porque no se parece a un problema de plantilla:
 * el panel le da un disco virtio a todos los clones, y un Windows sin viostor no
 * lo ve. La VM nueva arranca en pantalla azul y nadie mira la plantilla.
 */
test('un Windows sin drivers virtio se avisa: sus clones no van a poder arrancar', () => {
  const r = templatePublish.decidirPreflight(hechosSanos({
    inspeccion: { family: 'windows', name: 'Windows 8.1', variant: null, windowsBranch: 'client' },
    marcas: { provisionador: true, guestAgent: true, virtio: false, spiceAgent: true, tieneEscritorio: true },
    sysprepHecho: true
  }))
  assert.deepEqual(r.problemas, [])
  assert.ok(r.avisos.some((a) => /virtio/.test(a)))
})

test('en Linux no se avisa por virtio: los drivers van en el kernel', () => {
  const r = templatePublish.decidirPreflight(hechosSanos())
  assert.ok(!r.avisos.some((a) => /virtio/.test(a)))
})

/**
 * La regla de «uno a la vez» existe por el DISCO: dos `qemu-img convert` sobre
 * el unico NVMe del host se pelean. Mientras un Windows se INSTALA no hay
 * conversion, asi que bloquear las publicaciones durante esos cuarenta minutos
 * seria prohibir por precaucion algo que no compite con nada.
 */
test('la fase de instalacion no cuenta como disco ocupado', () => {
  assert.ok(!templatePublish.ESTADOS_OCUPADOS.includes('instalando'))
  assert.deepEqual(
    templatePublish.ESTADOS_OCUPADOS,
    ['preparando', 'convirtiendo', 'sellando', 'publicando']
  )
})

/** Y lo terminado tampoco ocupa nada, obviamente, pero es lo que desbloquea la cola. */
test('lo terminado deja de ocupar el turno', () => {
  for (const final of ['listo', 'error']) {
    assert.ok(!templatePublish.ESTADOS_OCUPADOS.includes(final))
  }
})

/**
 * Sin el agente de escritorio la consola funciona y suena, pero la pantalla del
 * huesped se queda con la resolucion con la que arranco: el cambio de tamano se
 * le PIDE al agente de adentro. Es aviso y no problema porque la plantilla sirve
 * igual.
 */
test('sin el agente de escritorio se avisa: la pantalla no va a seguir a la ventana', () => {
  const r = templatePublish.decidirPreflight(hechosSanos({
    marcas: { provisionador: true, guestAgent: true, virtio: true, spiceAgent: false, tieneEscritorio: true }
  }))
  assert.deepEqual(r.problemas, [])
  const aviso = r.avisos.find((a) => /tamaño de la ventana/.test(a))
  assert.ok(aviso)
})

/**
 * Un aviso que aparece SIEMPRE es un aviso que se aprende a ignorar. El agente
 * de escritorio aplica la resolucion a traves del servidor grafico: en una
 * imagen cloud sin escritorio no hay a quien pedirle nada, y avisar sobre una
 * consola de TEXTO no significa nada.
 */
test('no se avisa por el agente de escritorio en una imagen sin escritorio', () => {
  const r = templatePublish.decidirPreflight(hechosSanos({
    marcas: { provisionador: true, guestAgent: true, virtio: true, spiceAgent: false, tieneEscritorio: false }
  }))
  assert.ok(!r.avisos.some((a) => /agente de escritorio/.test(a)))
})

test('las señales de escritorio se leen de los paquetes instalados', () => {
  assert.equal(templatePublish.marcasDeLinux(['cloud-init', 'qemu-guest-agent']).tieneEscritorio, false)
  assert.equal(templatePublish.marcasDeLinux(['xfce4-session', 'xserver-xorg-core']).tieneEscritorio, true)
  // Windows siempre: incluso Server Core tiene una sesion grafica minima.
  assert.equal(templatePublish.marcasSegunDirectorios(['Windows NT']).tieneEscritorio, true)
})
