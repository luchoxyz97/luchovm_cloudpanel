'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const libvirtDomain = require('../src/services/libvirtDomain')

const { estaActivo, accionParaEncender, accionParaDesactivar } = libvirtDomain

/**
 * `running` no es el unico estado activo de libvirt, y siete lugares del panel
 * daban por sentado que si.
 *
 * Se destapo con una VM de Windows que se durmio sola -- entra en S3 por el plan
 * de energia, sin que nadie se lo pida -- y se cobraron los dos extremos de esa
 * suposicion: encenderla devolvia un 500 («Domain is already active») y
 * borrarla dejaba un dominio huerfano, encendido, sin disco y sin fila en la
 * base. El disco se habia borrado por debajo de un QEMU que lo tenia abierto.
 *
 * Estos son los tres predicados en los que quedo esa decision. Son puros a
 * proposito: el resto de `libvirtDomain` habla con `virsh` y no se puede probar
 * sin un host, y era justamente en la decision donde estaba el error.
 */

/** Los seis estados que `virsh domstate` puede devolver, mas el "no existe". */
const ACTIVOS = ['running', 'idle', 'paused', 'in shutdown', 'crashed', 'pmsuspended']
const INACTIVOS = ['shut off', null]

test('todos los estados activos de libvirt cuentan como activos', () => {
  for (const estado of ACTIVOS) {
    assert.equal(estaActivo(estado), true, `${estado} deberia contar como activo`)
  }
})

test('apagada y "no existe" no son activos', () => {
  // `null` es lo que devuelve `domainState` cuando el dominio no existe. Si
  // contara como activo, el borrado intentaria apagar algo que no esta.
  for (const estado of INACTIVOS) {
    assert.equal(estaActivo(estado), false, `${JSON.stringify(estado)} no deberia contar como activo`)
  }
})

test('una VM dormida se despierta, no se arranca', () => {
  // `virsh start` sobre un dominio activo falla con «Domain is already active».
  // Era el 500 que veia el usuario al apretar «Encender».
  assert.equal(accionParaEncender('pmsuspended'), 'despertar')
})

test('una VM en pausa se reanuda', () => {
  assert.equal(accionParaEncender('paused'), 'reanudar')
})

test('una VM apagada -- o inexistente -- se arranca', () => {
  assert.equal(accionParaEncender('shut off'), 'arrancar')
  assert.equal(accionParaEncender(null), 'arrancar')
})

test('borrar: lo apagado no se toca', () => {
  for (const estado of INACTIVOS) assert.equal(accionParaDesactivar(estado), 'nada')
})

test('borrar: lo que corre se apaga ordenado', () => {
  assert.equal(accionParaDesactivar('running'), 'apagar')
})

test('borrar: todo otro estado activo se fuerza', () => {
  // Dormida, en pausa o colgada no hay huesped que atienda el ACPI, y un
  // apagado ordenado se quedaria esperando el timeout entero para nada. Es un
  // borrado: no hay nada adentro que preservar.
  for (const estado of ACTIVOS.filter(e => e !== 'running')) {
    assert.equal(accionParaDesactivar(estado), 'forzar', `${estado} deberia forzarse`)
  }
})

test('ningun estado activo puede caer en "nada"', () => {
  // La afirmacion que importa, y la que fallaba: si un estado activo cae en
  // "nada", el `undefine` que viene despues lo deja como dominio TRANSITORIO
  // --- devuelve 0 y no borra nada --- y el disco se borra abajo de un QEMU
  // vivo. Es exactamente lo que paso.
  for (const estado of ACTIVOS) {
    assert.notEqual(accionParaDesactivar(estado), 'nada', `${estado} quedaria sin apagar`)
  }
})
