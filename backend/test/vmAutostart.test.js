'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const vmAutostart = require('../src/services/vmAutostart')
const libvirtDomain = require('../src/services/libvirtDomain')

/**
 * Que las VMs vuelvan solas despues de un reinicio del host.
 *
 * El bug que motivo esto: el 2026-08-19 se corto la luz, el host arranco solo y
 * NINGUNA VM del panel volvio -- la unica que volvio es la que tenia `virsh
 * autostart` puesto a mano desde antes del panel. El panel se limito a anotar
 * "shut off" la proxima vez que alguien abrio el listado.
 */

// --- La decision de la pasada de arranque ------------------------------------

const ESTADOS = new Map([
  ['web-01', 'running'],
  ['win-01', 'running'],
  ['apagada', 'shut off'],
  ['morosa', 'shut off'],
  ['dormida', 'pmsuspended']
])

test('una VM encendida sin la bandera queda marcada', () => {
  const vms = [{ name: 'web-01', admin_suspended: 0 }]
  assert.deepEqual(vmAutostart.pendientesDeMarcar(vms, ESTADOS, new Set()), ['web-01'])
})

test('una VM dormida tambien queda marcada: para su dueño esta encendida', () => {
  // Decia `=== 'running'`, y una VM en S3 --- Windows se duerme solo --- se
  // quedaba sin la bandera: no volvia del proximo corte de luz, sin que nada lo
  // dijera. Ampliar el filtro es seguro porque esta pasada solo AGREGA.
  assert.deepEqual(vmAutostart.pendientesDeMarcar([{ name: 'dormida' }], ESTADOS, new Set()), ['dormida'])
})

test('la que ya tiene la bandera no se vuelve a tocar', () => {
  const vms = [{ name: 'web-01', admin_suspended: 0 }, { name: 'win-01', admin_suspended: 0 }]
  assert.deepEqual(vmAutostart.pendientesDeMarcar(vms, ESTADOS, new Set(['web-01'])), ['win-01'])
})

/**
 * El corazon del asunto. Una pasada simetrica -- "que la bandera refleje el
 * estado real"-- seria un desastre silencioso: el momento en que mas VMs se ven
 * apagadas es JUSTO DESPUES de un corte de luz, y ahi les borraria la intencion
 * a todas, dejando el proximo corte peor que este. Esta pasada solo agrega.
 */
test('una VM apagada con la bandera puesta se deja como esta', () => {
  const vms = [{ name: 'apagada', admin_suspended: 0 }]
  assert.deepEqual(vmAutostart.pendientesDeMarcar(vms, ESTADOS, new Set(['apagada'])), [])
})

test('la funcion nunca devuelve nada para apagar: solo nombres a marcar', () => {
  const vms = [
    { name: 'web-01', admin_suspended: 0 },
    { name: 'apagada', admin_suspended: 0 },
    { name: 'morosa', admin_suspended: 1 }
  ]
  const salida = vmAutostart.pendientesDeMarcar(vms, ESTADOS, new Set(['apagada']))
  assert.ok(salida.every(n => typeof n === 'string'))
  assert.deepEqual(salida, ['web-01'])
})

test('una VM suspendida administrativamente no vuelve sola', () => {
  const vms = [{ name: 'win-01', admin_suspended: 1 }]
  assert.deepEqual(vmAutostart.pendientesDeMarcar(vms, ESTADOS, new Set()), [])
})

test('un dominio que ya no esta en libvirt no rompe la pasada', () => {
  const vms = [{ name: 'borrada-a-mano', admin_suspended: 0 }]
  assert.deepEqual(vmAutostart.pendientesDeMarcar(vms, ESTADOS, new Set()), [])
})

// --- La bandera sigue a la intencion del panel -------------------------------

/**
 * Se prueba con un `virsh` de mentira adelante en el PATH, y no con un mock del
 * modulo, porque lo que hay que comprobar es exactamente que ORDENES salen: el
 * dia que alguien agregue un camino de encendido nuevo, la bandera tiene que ir
 * con el sin que haya que acordarse.
 */
function conVirshFalso (t, { fallaAutostart = false, domstate = 'shut off' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'virsh-falso-'))
  const registro = path.join(dir, 'ordenes.txt')
  fs.writeFileSync(path.join(dir, 'virsh'), [
    '#!/bin/bash',
    `echo "$@" >> ${registro}`,
    'for a in "$@"; do',
    `  if [ "$a" = "domstate" ]; then echo "${domstate}"; exit 0; fi`,
    `  if [ "$a" = "autostart" ] && [ "${fallaAutostart}" = "true" ]; then`,
    '    echo "error: no se pudo escribir" >&2; exit 1',
    '  fi',
    'done',
    'exit 0'
  ].join('\n'))
  fs.chmodSync(path.join(dir, 'virsh'), 0o755)

  const pathOriginal = process.env.PATH
  process.env.PATH = `${dir}:${pathOriginal}`
  t.after(() => {
    process.env.PATH = pathOriginal
    fs.rmSync(dir, { recursive: true, force: true })
  })

  // `domstate` es una CONSULTA, no una orden: `startDomain` la usa para saber si
  // la VM esta dormida --- y entonces despertarla en vez de arrancarla ---. Se
  // filtra para que estas pruebas sigan hablando de lo que el panel ORDENA, y no
  // se rompan cada vez que aparece un sondeo nuevo.
  return () => (fs.existsSync(registro) ? fs.readFileSync(registro, 'utf8').trim().split('\n') : [])
    .filter((linea) => !/\bdomstate\b/.test(linea))
}

test('encender por el panel deja la VM marcada para volver sola', async (t) => {
  const ordenes = conVirshFalso(t)
  await libvirtDomain.startDomain('web-01')
  const salida = ordenes()
  assert.match(salida[0], /\bstart web-01$/)
  assert.match(salida[1], /\bautostart web-01$/)
})

/**
 * El encendido mira el estado ANTES de elegir la orden, y por eso estas dos
 * pruebas van aca y no entre las puras: lo que hay que comprobar es que sale un
 * `dompmwakeup` y no un `start`. Con `start` libvirt contesta «Domain is already
 * active» y el panel devolvia un 500 a alguien que solo apreto «Encender».
 */
test('encender una VM dormida la despierta, y la deja marcada igual', async (t) => {
  const ordenes = conVirshFalso(t, { domstate: 'pmsuspended' })
  await libvirtDomain.startDomain('win-11')
  const salida = ordenes()
  assert.match(salida[0], /\bdompmwakeup win-11$/)
  assert.doesNotMatch(salida[0], /\bstart\b/)
  assert.match(salida[1], /\bautostart win-11$/)
})

test('encender una VM en pausa la reanuda', async (t) => {
  const ordenes = conVirshFalso(t, { domstate: 'paused' })
  await libvirtDomain.startDomain('web-01')
  assert.match(ordenes()[0], /\bresume web-01$/)
})

test('apagar a la fuerza por el panel le saca la marca', async (t) => {
  const ordenes = conVirshFalso(t)
  await libvirtDomain.destroyDomain('web-01')
  const salida = ordenes()
  assert.match(salida[0], /\bdestroy web-01$/)
  assert.match(salida[1], /\bautostart web-01 --disable$/)
})

/**
 * La marca se saca al PEDIR el apagado y no al verlo terminar: `shutdownDomain`
 * se rinde a los 30 s y Windows tarda mas que eso, asi que esperar el final
 * habria dejado sin sacar la marca justo en los apagados que mas tardan.
 */
test('el apagado ordenado saca la marca aunque el huesped tarde', async (t) => {
  const ordenes = conVirshFalso(t)
  await libvirtDomain.shutdownDomain('win-01', { waitMs: 1000, pollMs: 10 })
  const salida = ordenes()
  assert.match(salida[0], /\bshutdown win-01$/)
  assert.match(salida[1], /\bautostart win-01 --disable$/)
})

test('suspender una VM ya apagada igual le saca la marca', async (t) => {
  const ordenes = conVirshFalso(t)
  const r = await libvirtDomain.stopForSuspension('apagada')
  assert.equal(r.alreadyStopped, true)
  const salida = ordenes()
  assert.ok(salida.some(o => /\bautostart apagada --disable$/.test(o)))
  assert.ok(!salida.some(o => /\bdestroy\b/.test(o)), 'no hay que forzar una VM que ya estaba apagada')
})

/**
 * Una VM DORMIDA no esta apagada: sigue ocupando el host y su dueño la ve
 * encendida. `stopForSuspension` preguntaba `!== 'running'` y la daba por
 * apagada, asi que la suspension por falta de pago no suspendia nada --- y
 * encima devolvia `alreadyStopped: true`, o sea lo decia al reves ---.
 */
test('suspender una VM dormida la baja, no la da por apagada', async (t) => {
  const ordenes = conVirshFalso(t, { domstate: 'pmsuspended' })
  const r = await libvirtDomain.stopForSuspension('dormida')
  assert.equal(r.alreadyStopped, false)
  assert.equal(r.forced, true, 'dormida no atiende el ACPI: hay que forzarla')
  const salida = ordenes()
  assert.ok(salida.some(o => /\bdestroy dormida$/.test(o)), 'no se la bajo')
  assert.ok(salida.some(o => /\bautostart dormida --disable$/.test(o)))
})

/**
 * Que no se pueda escribir el symlink de autostart no es motivo para que falle
 * un encendido: el cliente pidio encender la VM, y la VM se enciende.
 */
test('si la bandera falla, el encendido sigue adelante', async (t) => {
  const ordenes = conVirshFalso(t, { fallaAutostart: true })
  await libvirtDomain.startDomain('web-01')
  assert.match(ordenes()[0], /\bstart web-01$/)
})

test('la lista de dominios con arranque automatico se parsea sin colar vacios', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'virsh-lista-'))
  fs.writeFileSync(path.join(dir, 'virsh'), '#!/bin/bash\nprintf "web-01\\n\\nwin-01\\n\\n"\n')
  fs.chmodSync(path.join(dir, 'virsh'), 0o755)
  const pathOriginal = process.env.PATH
  process.env.PATH = `${dir}:${pathOriginal}`
  t.after(() => {
    process.env.PATH = pathOriginal
    fs.rmSync(dir, { recursive: true, force: true })
  })

  const marcados = await libvirtDomain.autostartDomains()
  assert.deepEqual([...marcados].sort(), ['web-01', 'win-01'])
})
