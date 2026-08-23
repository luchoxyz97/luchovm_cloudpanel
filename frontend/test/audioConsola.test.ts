import test from 'node:test'
import assert from 'node:assert/strict'

import {
  ajusteAlVivo, saltoParaDestrabar, volumenDeMensaje, silencioDeMensaje, conCapacidadDeVolumen,
  MARGEN_AL_VIVO, ACELERAR_DESDE, SALTAR_DESDE, VELOCIDAD_DE_ALCANCE, TRABA_DESDE
} from '../src/features/console/audioConsola.ts'

/**
 * El audio de la consola.
 *
 * Los dos bugs que estas funciones arreglan se reportaron el mismo día: el
 * sonido llegaba tarde, y silenciar los parlantes adentro de la VM no callaba
 * nada. Los dos son de administración del audio, no de reproducción.
 */

test('un atraso minúsculo no se toca: ni salto ni cambio de velocidad', () => {
  assert.deepEqual(ajusteAlVivo(10, 9.95), { saltarA: null, velocidad: 1 })
})

test('medio segundo guardado NO se corrige: eso es el colchón, no atraso', () => {
  /*
    Es el caso que se rompió y por el que el sonido se cortaba. La versión
    anterior aceleraba a partir de 0,2 s, o sea que trabajaba para dejar el
    buffer casi vacío --- y sobre un enlace de 170 ms un buffer vacío es un corte
    cada vez que se pierde un paquete. Medio segundo guardado es lo que se quiere
    tener, no algo que corregir.
  */
  assert.deepEqual(ajusteAlVivo(10, 9.5), { saltarA: null, velocidad: 1 })
})

test('un atraso chico se recupera acelerando, no saltando', () => {
  // Saltar por segundo y medio se oye como un chasquido cada pocos segundos.
  const a = ajusteAlVivo(10, 8.5)
  assert.equal(a.saltarA, null)
  assert.equal(a.velocidad, VELOCIDAD_DE_ALCANCE)
})

test('los tres umbrales están ordenados, que es lo que evita el bucle', () => {
  // Si el margen del salto alcanzara el umbral de aceleración, cada salto
  // dejaría la reproducción justo donde hay que volver a corregir.
  assert.ok(MARGEN_AL_VIVO < ACELERAR_DESDE, 'el salto tiene que dejar el colchón por debajo del umbral')
  assert.ok(ACELERAR_DESDE < SALTAR_DESDE, 'primero se acelera, y recién después se salta')
})

test('un atraso grande se salta, porque acelerando no se alcanza nunca', () => {
  // Treinta segundos al 5% mas rapido tardarian diez minutos en recuperarse.
  const a = ajusteAlVivo(30, 0)
  assert.equal(a.saltarA, 30 - MARGEN_AL_VIVO)
  assert.equal(a.velocidad, 1, 'despues del salto no hay nada que alcanzar')
})

test('el salto no se muerde la cola', () => {
  // Es LA propiedad que sostiene todo esto: despues de saltar, el control
  // siguiente ve la misma situacion. Si volviera a saltar, seria un bucle, y un
  // bucle de saltos es audio picado. Por eso el margen es menor que el umbral.
  const destino = ajusteAlVivo(30, 0).saltarA as number
  assert.equal(ajusteAlVivo(30, destino).saltarA, null)
})

test('sin datos no se inventa un destino', () => {
  assert.equal(ajusteAlVivo(NaN, 0).saltarA, null)
  assert.equal(ajusteAlVivo(Infinity, 0).saltarA, null)
})

function mensajeDeVolumen (canales: number[]): ArrayBuffer {
  const b = new ArrayBuffer(1 + canales.length * 2)
  const dv = new DataView(b)
  dv.setUint8(0, canales.length)
  canales.forEach((v, i) => dv.setUint16(1 + i * 2, v, true))
  return b
}

test('el volumen del huésped se lee en la escala del elemento de audio', () => {
  assert.equal(volumenDeMensaje(mensajeDeVolumen([65535, 65535])), 1)
  assert.equal(volumenDeMensaje(mensajeDeVolumen([0, 0])), 0)
  assert.ok(Math.abs((volumenDeMensaje(mensajeDeVolumen([32768, 32768])) as number) - 0.5) < 0.001)
})

test('con el balance a un lado manda el canal más alto, no el promedio', () => {
  // Promediar aca bajaria el volumen a la mitad sin que nadie lo pida.
  assert.equal(volumenDeMensaje(mensajeDeVolumen([65535, 0])), 1)
})

test('un mensaje de volumen incompleto no apaga el sonido', () => {
  // Devolver 0 ante un mensaje que no se entiende seria silenciar la consola por
  // un error de lectura. Devolver null deja el volumen como estaba.
  assert.equal(volumenDeMensaje(new ArrayBuffer(0)), null)
  assert.equal(volumenDeMensaje(new ArrayBuffer(2)), null)
  assert.equal(volumenDeMensaje(mensajeDeVolumen([1, 1]).slice(0, 3)), null)
  assert.equal(volumenDeMensaje(null), null)
})

test('el silencio del huésped se lee como sí o no', () => {
  const si = new ArrayBuffer(1); new DataView(si).setUint8(0, 1)
  const no = new ArrayBuffer(1); new DataView(no).setUint8(0, 0)
  assert.equal(silencioDeMensaje(si), true)
  assert.equal(silencioDeMensaje(no), false)
  assert.equal(silencioDeMensaje(new ArrayBuffer(0)), null)
})

test('se anuncia la capacidad de volumen sin perder las que ya estaban', () => {
  const opus = 1 << 3
  const [caps] = conCapacidadDeVolumen([opus])
  assert.equal(caps & opus, opus, 'OPUS tiene que seguir anunciandose')
  assert.equal(caps & (1 << 1), 1 << 1, 'y ahora tambien VOLUME')
})

test('anunciar la capacidad no agranda el mensaje', () => {
  // El tamano del saludo se calcula ANTES de escribirlo y el bufer se reserva
  // con esa medida: un elemento de mas lo desborda y la consola no abre.
  assert.equal(conCapacidadDeVolumen([1 << 3]).length, 1)
  assert.deepEqual(conCapacidadDeVolumen([]), [])
})

/* ---------------------------------------------------------------------------
 * Destrabar la reproducción clavada
 * ------------------------------------------------------------------------- */

test('si avanzó, no hay nada que destrabar', () => {
  assert.equal(saltoParaDestrabar(5, 5.25, 30), null)
})

test('clavada con sonido por delante: se salta al presente', () => {
  // Es el caso del hueco en el MediaSource: hay dos tramos y la reproducción
  // quedó al final del primero. Nada la mueve sola, porque `timeupdate` no
  // llega mientras no avance.
  assert.equal(saltoParaDestrabar(5, 5, 30), 30 - MARGEN_AL_VIVO)
})

test('clavada SIN nada por delante no se salta: no es traba, es que no llegó', () => {
  // Saltar acá sería saltar a donde ya se está. Cuando lleguen los datos sigue
  // sola.
  assert.equal(saltoParaDestrabar(5, 5, 5 + TRABA_DESDE / 2), null)
})

test('un avance minúsculo cuenta como clavada', () => {
  // `currentTime` es punto flotante; comparar con `===` dos lecturas del reloj
  // de audio es una moneda al aire, y errarle deja la consola muda.
  assert.equal(saltoParaDestrabar(5, 5.001, 30), 30 - MARGEN_AL_VIVO)
})

test('sin números no se inventa un salto', () => {
  assert.equal(saltoParaDestrabar(NaN, 5, 30), null)
  assert.equal(saltoParaDestrabar(5, 5, Infinity), null)
})

test('el destino de un destrabe nunca es negativo', () => {
  // Al principio de una tanda el buffer puede tener menos que el margen.
  assert.equal(saltoParaDestrabar(0, 0, 0.3), 0)
})
