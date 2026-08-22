'use strict'

const db = require('../db/knex')
const hostInventory = require('./hostInventory')
const libvirtDomain = require('./libvirtDomain')

/**
 * Que las VMs vuelvan solas cuando se reinicia el host.
 *
 * ------------------------------------------------------------------------
 * POR QUE EXISTE
 * ------------------------------------------------------------------------
 *
 * Hasta ahora el panel nunca tocaba `virsh autostart`, asi que un reinicio del
 * host -- un corte de luz, un `apt upgrade` del kernel-- dejaba a TODOS los
 * clientes apagados, y el panel se limitaba a anotar "shut off" la proxima vez
 * que alguien abria el listado. Para un proveedor de VPS eso es la falla mas
 * cara posible: nadie se entera hasta que el cliente escribe.
 *
 * La bandera de libvirt es la que hace el trabajo (ver `libvirtDomain.setAutostart`),
 * y la ponen y la sacan `startDomain` / `destroyDomain` / `shutdownDomain` /
 * `stopForSuspension` siguiendo la intencion del panel. Lo que falta es el
 * arranque del backend: las VMs que ya existian desde antes de todo esto no
 * tienen la bandera puesta, y las que se encendieron por fuera del panel
 * tampoco.
 *
 * ------------------------------------------------------------------------
 * SOLO ENCIENDE LA BANDERA, NUNCA LA APAGA
 * ------------------------------------------------------------------------
 *
 * Esta pasada mira lo que hay y solo agrega. Es tentador hacerla simetrica
 * -- "la bandera tiene que reflejar el estado real"-- y seria un desastre
 * silencioso: el momento en que mas VMs se ven apagadas es justo despues de un
 * corte de luz, y una pasada simetrica ahi les borraria la intencion a todas,
 * dejando el proximo corte peor que este. Sacar la bandera queda reservado a un
 * apagado PEDIDO por el panel, que es el unico que significa "quiero que se
 * quede apagada".
 */

/**
 * Decision pura: que dominios hay que marcar. Separada de la E/S para poder
 * probarla sin libvirt ni base.
 *
 * @param {Array<{name: string, admin_suspended: number|boolean}>} vms filas de `vms`
 * @param {Map<string, string>} estados nombre -> estado de libvirt
 * @param {Set<string>} yaMarcadas dominios que ya tienen autostart
 */
function pendientesDeMarcar (vms, estados, yaMarcadas) {
  return vms
    // Activa, no `running`: una VM DORMIDA esta encendida para su dueño, y
    // decia `=== 'running'`, asi que se quedaba sin la bandera y no volvia sola
    // del proximo corte de luz. Ampliar el filtro es seguro justamente porque
    // esta pasada solo AGREGA (ver la cabecera): nunca le saca la marca a nadie.
    .filter(vm => libvirtDomain.estaActivo(estados.get(vm.name)))
    .filter(vm => !vm.admin_suspended)
    .filter(vm => !yaMarcadas.has(vm.name))
    .map(vm => vm.name)
}

/**
 * Se corre UNA vez al arrancar el backend, con la misma forma que
 * `destrabarOperacionesColgadas`: best-effort, sin tumbar el arranque.
 */
async function reconciliarAlArrancar () {
  const vms = await db('vms').select('name', 'admin_suspended')
  if (!vms.length) return []

  const [estados, yaMarcadas] = await Promise.all([
    hostInventory.domainStates(),
    libvirtDomain.autostartDomains()
  ])

  const pendientes = pendientesDeMarcar(vms, estados, yaMarcadas)
  for (const name of pendientes) {
    await libvirtDomain.setAutostart(name, true)
    console.log(`[autostart] ${name}: encendida y sin arranque automatico; ahora vuelve sola si se reinicia el host`)
  }
  return pendientes
}

module.exports = { pendientesDeMarcar, reconciliarAlArrancar }
