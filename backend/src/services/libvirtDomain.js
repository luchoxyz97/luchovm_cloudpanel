'use strict'

const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { execFile } = require('node:child_process')
const config = require('../config')
const hostInventory = require('./hostInventory')

/**
 * Escritura sobre libvirt via shell-out a `virsh`, consistente con el patron
 * de solo-lectura ya usado en `hostInventory.js`. Sin `node-libvirt`: evita
 * dependencias nativas que compilar en el host.
 */

function runVirsh (args, { timeoutMs = config.infra.virshTimeoutMs } = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      'virsh',
      ['-c', config.infra.libvirtUri, ...args],
      { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          if (err.killed) return reject(new Error(`virsh ${args[0]} agoto el timeout de ${timeoutMs}ms`))
          return reject(new Error(`virsh ${args.join(' ')} fallo: ${(stderr || err.message).trim()}`))
        }
        resolve(stdout)
      }
    )
  })
}

/**
 * Define un dominio a partir de su XML (no lo arranca). Devuelve el UUID
 * confirmado. Se escribe a un archivo temporal en vez de pasar por stdin:
 * `virsh define /dev/stdin` falla porque virsh necesita poder reabrir/seekear
 * el archivo, algo que una tuberia no soporta.
 */
async function defineDomain (xml) {
  const tmpPath = path.join(os.tmpdir(), `vpscp-domain-${process.pid}-${Date.now()}.xml`)
  await fs.writeFile(tmpPath, xml)
  try {
    await runVirsh(['define', tmpPath])
  } finally {
    await fs.unlink(tmpPath).catch(() => {})
  }
  const out = await runVirsh(['domuuid', extractName(xml)])
  return out.trim()
}

/**
 * Cambia UN dispositivo del dominio, sin tocar el resto del XML.
 *
 * Es la operacion que hace falta para mover una VM de bridge sin regenerarle el
 * dominio entero. Para una VM adoptada del host -- que tiene configuracion que
 * el generador del panel no conoce -- redefinir todo le borraria esa
 * configuracion; esto solo reemplaza el dispositivo que se le pasa.
 *
 * Solo `--config`: cambiar el bridge de una interfaz en caliente le arranca la
 * red de abajo al huesped sin avisarle, y la migracion exige la VM apagada de
 * todas formas.
 */
async function updateDevice (name, deviceXml) {
  const tmpPath = path.join(os.tmpdir(), `vpscp-device-${process.pid}-${Date.now()}.xml`)
  await fs.writeFile(tmpPath, deviceXml)
  try {
    await runVirsh(['update-device', name, tmpPath, '--config'])
  } finally {
    await fs.unlink(tmpPath).catch(() => {})
  }
}

function extractName (xml) {
  const m = xml.match(/<name>([^<]+)<\/name>/)
  if (!m) throw new Error('XML de dominio sin <name>')
  return m[1]
}

/**
 * Bandera de arranque automatico del dominio (`virsh autostart`), que es la que
 * decide si la VM vuelve sola cuando se reinicia el HOST.
 *
 * Es a proposito que el "estado deseado" de encendido viva aca y no en una
 * columna de la base: lo aplica libvirtd al arrancar, sin que el backend tenga
 * que estar vivo ni llegar a tiempo. Una columna nuestra solo serviria si algo
 * la leyera despues de un corte de luz, y justo despues de un corte de luz no
 * hay nada nuestro corriendo.
 *
 * `on_reboot=restart` del XML (`libvirtXml.js`) NO cubre esto: es el reinicio
 * pedido desde ADENTRO del huesped.
 */
async function setAutostart (name, activo) {
  await runVirsh(['autostart', name, ...(activo ? [] : ['--disable'])])
}

/** Los dominios que hoy tienen el arranque automatico puesto. */
async function autostartDomains () {
  const out = await runVirsh(['list', '--all', '--autostart', '--name'])
  return new Set(out.split('\n').map(l => l.trim()).filter(Boolean))
}

/**
 * La bandera sigue a la INTENCION, y por eso se marca aca abajo y no en cada
 * ruta: encender por el panel es pedir que la VM este encendida, y apagarla por
 * el panel es pedir que se quede apagada. Puesto en las rutas, el proximo camino
 * que llame a `startDomain` se olvida y nadie se entera hasta el siguiente corte
 * de luz.
 *
 * Nunca tumba la operacion: que no se pueda escribir un symlink en
 * /etc/libvirt/qemu/autostart no es motivo para que falle un encendido.
 */
async function marcarArranqueAutomatico (name, activo) {
  try {
    await setAutostart(name, activo)
  } catch (err) {
    console.warn(`[autostart] ${name}: no se pudo ${activo ? 'poner' : 'sacar'} el arranque automatico: ${err.message}`)
  }
}

/**
 * Que hay que hacer para ENCENDER un dominio que esta en `estado`.
 *
 * `running` no es el unico estado activo de libvirt, y este modulo daba por
 * sentado que si. `virsh start` sobre un dominio ACTIVO falla con «Domain is
 * already active», y el panel lo devolvia como un 500 a alguien que solo habia
 * apretado «Encender».
 *
 *  - `pmsuspended`: la maquina se DURMIO. Windows entra en S3 solo, por el plan
 *    de energia, sin que nadie se lo pida; para libvirt sigue activa. Lo que
 *    corresponde no es arrancarla sino despertarla.
 *  - `paused`: el vCPU esta congelado -- una migracion, un `virsh suspend`, el
 *    disco lleno --. Se reanuda.
 *
 * Pura y exportada porque es donde estuvo el error: el resto de esta funcion
 * habla con `virsh` y no se puede probar sin un host.
 */
function accionParaEncender (estado) {
  if (estado === 'pmsuspended') return 'despertar'
  if (estado === 'paused') return 'reanudar'
  return 'arrancar'
}

async function startDomain (name) {
  const accion = accionParaEncender(await hostInventory.domainState(name))
  if (accion === 'despertar') await runVirsh(['dompmwakeup', name])
  else if (accion === 'reanudar') await runVirsh(['resume', name])
  else await runVirsh(['start', name])
  await marcarArranqueAutomatico(name, true)
}

async function destroyDomain (name) {
  await runVirsh(['destroy', name])
  await marcarArranqueAutomatico(name, false)
}

async function rebootDomain (name) {
  await runVirsh(['reboot', name])
}

/** Apagado ordenado, con espera activa hasta `shut off` o timeout (sin forzar). */
async function shutdownDomain (name, { waitMs = config.infra.virshShutdownTimeoutMs, pollMs = 2000 } = {}) {
  await runVirsh(['shutdown', name])
  // Antes de la espera: la intencion ya esta expresada, y si el huesped tarda
  // mas que el timeout -Windows lo hace- la VM termina apagada igual.
  await marcarArranqueAutomatico(name, false)
  const deadline = Date.now() + waitMs
  while (Date.now() < deadline) {
    const state = await hostInventory.domainState(name)
    if (state === 'shut off') return { stopped: true }
    await new Promise(r => setTimeout(r, pollMs))
  }
  return { stopped: false }
}

/**
 * Apagado para una suspension: pide el apagado ordenado y, si el huesped no
 * responde en 10 s, lo fuerza.
 *
 * Existe como funcion propia porque hay dos caminos que suspenden -la
 * suspension manual de un administrador y la automatica por falta de creditos-
 * y tienen que apagar igual. Duplicado, uno de los dos termina forzando de mas
 * o dejando la VM encendida "suspendida".
 */
async function stopForSuspension (name) {
  const state = await hostInventory.domainState(name)
  // La bandera se saca SIEMPRE, incluso si ya estaba apagada: una VM suspendida
  // no puede volver sola en el proximo reinicio del host, y llegar aca con la
  // VM ya apagada es justo el caso en que nadie mas la iba a sacar.
  await marcarArranqueAutomatico(name, false)
  // Activa, no `running`: una VM DORMIDA sigue ocupando el host y para su dueño
  // sigue encendida, asi que una suspension que la da por apagada no suspende
  // nada. Se la baja igual, a la fuerza -- dormida no hay huesped que atienda el
  // ACPI --. Ver `estaActivo`.
  if (!estaActivo(state)) return { alreadyStopped: true }
  if (state !== 'running') {
    await destroyDomain(name)
    return { alreadyStopped: false, forced: true }
  }
  const { stopped } = await shutdownDomain(name, { waitMs: 10000 })
  if (!stopped) await destroyDomain(name)
  return { alreadyStopped: false, forced: !stopped }
}

/**
 * Cambia el medio de la bandeja de instalacion (`sdc`) de un dominio VIVO.
 *
 * Solo `--live`: la configuracion persistente ya la deja escrita el redefine del
 * XML completo, y pasarle ademas `--config` haria que dos caminos escriban lo
 * mismo con la posibilidad de discrepar.
 *
 * El target esta clavado en el codigo y no se recibe por parametro: es una
 * constante del generador de XML, y aceptarlo de afuera abriria la puerta a
 * apuntarle a `vda` -- el disco -- desde una ruta HTTP.
 */
async function insertMedia (name, isoPath) {
  // `--update` y NO `--insert`: `--insert` exige la bandeja vacia y falla con
  // "The disk device 'sdc' already has media" apenas hay algo puesto, que es el
  // caso normal cuando se cambia de un ISO a otro. `--update` expulsa y mete en
  // una sola operacion, y anda igual con la bandeja vacia.
  //
  // Sin `--force` a proposito: si el huesped tiene el CD montado, mantiene la
  // bandeja trabada y forzarla le saca el sistema de archivos de abajo. Es
  // preferible que falle y se lo cuente al usuario.
  await runVirsh(['change-media', name, 'sdc', '--update', isoPath, '--live'])
}

async function ejectMedia (name) {
  await runVirsh(['change-media', name, 'sdc', '--eject', '--live'])
}

/** No borra discos: solo el dominio libvirt. */
async function undefineDomain (name) {
  await runVirsh(['undefine', name, '--nvram'])
}

/**
 * True si libvirt considera al dominio ACTIVO, cualquiera sea su estado.
 *
 * Es la pregunta que media docena de lugares hacian escribiendo
 * `estado === 'running'`, y esa no es la misma pregunta: `running` es uno de los
 * seis estados activos que tiene libvirt. Las otras cinco --- `pmsuspended`,
 * `paused`, `idle`, `in shutdown`, `crashed` --- pasaban por apagadas, y cada
 * lugar donde eso importaba se rompia distinto: el borrado dejaba un dominio
 * huerfano, el formateo y la reinstalacion le sacaban el disco de abajo a un
 * QEMU vivo, el ciclo duro no llegaba a aplicar el XML nuevo, la publicacion de
 * plantillas copiaba un disco que se estaba escribiendo, la suspension por falta
 * de pago no suspendia, y el arranque automatico dejaba sin marcar a una VM que
 * su dueño ve encendida.
 *
 * `null` -- el dominio no existe -- no es activo.
 */
function estaActivo (estado) {
  return Boolean(estado) && estado !== 'shut off'
}

/**
 * Que hay que hacer para DESACTIVAR un dominio que esta en `estado`, antes de
 * sacarlo de la definicion.
 *
 *  - `null`  el dominio no existe. No hay nada que hacer.
 *  - `shut off`  ya esta apagado.
 *  - `running`  apagado ordenado, y a la fuerza si no llega a tiempo.
 *  - cualquier otro (`pmsuspended`, `paused`, `crashed`, `idle`, `in shutdown`)
 *    esta ACTIVO pero no hay huesped que atienda un ACPI: se fuerza. Es un
 *    borrado, no un apagado -- no hay nada adentro que preservar.
 */
function accionParaDesactivar (estado) {
  if (!estaActivo(estado)) return 'nada'
  if (estado === 'running') return 'apagar'
  return 'forzar'
}

/**
 * Saca el dominio del host: lo desactiva si hace falta y recien ahi lo borra de
 * la definicion. **No toca discos.**
 *
 * ------------------------------------------------------------------------
 * POR QUE NO ALCANZA CON `undefineDomain`
 * ------------------------------------------------------------------------
 *
 * `virsh undefine` sobre un dominio ACTIVO no lo borra y **no falla**: devuelve
 * 0, le saca la configuracion persistente y lo deja vivo como dominio
 * TRANSITORIO. Desde afuera parece que funciono.
 *
 * `deleteVm` hacia exactamente eso, y despues borraba el disco. Una VM que se
 * habia dormido sola --- Windows entra en S3 por el plan de energia y libvirt la
 * reporta `pmsuspended` --- no entraba en la rama `if (state === 'running')`, el
 * `undefine` la volvia transitoria, el disco se borraba por debajo de un QEMU
 * que lo tenia abierto y la fila de la base se iba. Quedaba una VM encendida que
 * el panel ya no conocia, sin disco y sin fila.
 *
 * Por eso ademas se COMPRUEBA que haya quedado borrado: `undefine` no lo dice, y
 * un fantasma con el disco abierto es una falla que no se nota hasta que alguien
 * mira `virsh list`.
 */
async function removeDomain (name, { waitMs = 10_000 } = {}) {
  const accion = accionParaDesactivar(await hostInventory.domainState(name))
  if (accion === 'apagar') {
    const { stopped } = await shutdownDomain(name, { waitMs })
    if (!stopped) await destroyDomain(name)
  } else if (accion === 'forzar') {
    await destroyDomain(name).catch(() => {})
  }

  await undefineDomain(name).catch(() => {})

  // Segunda pasada: si algo sigue vivo, el `undefine` de arriba lo dejo
  // transitorio. Es la unica forma de enterarse.
  if (await hostInventory.domainState(name)) {
    await destroyDomain(name).catch(() => {})
    await undefineDomain(name).catch(() => {})
  }

  const restante = await hostInventory.domainState(name)
  if (restante) {
    // No se lanza: el borrado ya avanzo y la fila se va igual. Pero tiene que
    // quedar dicho, porque de aca en mas el dominio no lo conoce nadie.
    console.error(`[libvirt] ${name} sigue en el host despues de borrarlo (${restante}): quedo un dominio huerfano`)
    return { removed: false, estado: restante }
  }
  return { removed: true, estado: null }
}

async function setVcpus (name, vcpus) {
  await runVirsh(['setvcpus', name, String(vcpus), '--config', '--maximum'])
  await runVirsh(['setvcpus', name, String(vcpus), '--config'])
}

async function setMemory (name, memoryMb) {
  const kib = String(memoryMb * 1024)
  await runVirsh(['setmaxmem', name, kib, '--config'])
  await runVirsh(['setmem', name, kib, '--config'])
}

/**
 * Renombra el dominio y reapunta las rutas de sus archivos.
 *
 * Dos pasos y en este orden:
 *
 *  1. `virsh domrename`, que es la unica forma correcta de cambiarle el nombre a
 *     un dominio. NO sirve definir un XML con nombre nuevo: libvirt indexa por
 *     UUID, asi que ese define renombraria el dominio existente en vez de crear
 *     otro -- y el `undefine` del nombre viejo terminaria borrando el mismo.
 *  2. `define` sobre el ya renombrado (mismo UUID y mismo nombre, o sea una
 *     actualizacion en el lugar) para reescribir las rutas. `domrename` no las
 *     toca, y en este panel el qcow2 y el seed llevan el nombre de la VM
 *     adentro: sin este paso la VM renombrada seguiria arrancando el disco viejo
 *     y el proximo borrado dejaria archivos huerfanos.
 *
 * Solo sobre dominios apagados: `domrename` rechaza los que estan corriendo.
 */
async function renameDomain (oldName, newName, replacements = []) {
  await runVirsh(['domrename', oldName, newName])

  if (!replacements.length) return

  let xml = await runVirsh(['dumpxml', newName])
  for (const { from, to } of replacements) xml = xml.split(from).join(to)
  await defineDomain(xml)
}

module.exports = {
  renameDomain,
  runVirsh,
  setAutostart,
  autostartDomains,
  defineDomain,
  startDomain,
  destroyDomain,
  rebootDomain,
  shutdownDomain,
  stopForSuspension,
  insertMedia,
  ejectMedia,
  updateDevice,
  undefineDomain,
  removeDomain,
  accionParaEncender,
  accionParaDesactivar,
  estaActivo,
  setVcpus,
  setMemory,
  domainState: hostInventory.domainState
}
