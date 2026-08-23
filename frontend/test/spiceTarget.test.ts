import test from 'node:test'
import assert from 'node:assert/strict'

import { scancodeDe, codeDe } from '../src/features/console/spiceTarget.ts'
import { KEYSYM, F_KEYSYM, KP_DIGIT, MAIN_ROWS, NAV_GRID, NUMPAD_CELLS } from '../src/features/console/keyboardLayout.ts'
import {
  escalaParaEntrar, vistaPara, siguienteEncuadre, resolucionParaLaPantalla,
  dentroDelLienzo, esDobleToque
} from '../src/features/console/spiceTouch.ts'

/**
 * La traducción del teclado en pantalla a la consola.
 *
 * Es lo que el cliente anterior hacía solo: el teclado manda **keysyms de X11**
 * y la consola mueve **scancodes de PC**. Una entrada equivocada en esa tabla no
 * rompe nada visible — escribe otra letra adentro de la VM, y se descubre recién
 * cuando alguien aprieta esa tecla.
 *
 * Por eso el test que más vale es el último: recorre la distribución REAL, la
 * misma que se dibuja en pantalla, y exige que no falte ninguna.
 */

test('las letras salen en su tecla, y la mayúscula usa la misma que la minúscula', () => {
  assert.equal(codeDe('a'.charCodeAt(0)), 'KeyA')
  assert.equal(codeDe('z'.charCodeAt(0)), 'KeyZ')
  // La misma tecla física: lo que hace la mayúscula es el Shift, que el teclado
  // manda como una pulsación aparte.
  assert.equal(scancodeDe('A'.charCodeAt(0)), scancodeDe('a'.charCodeAt(0)))
})

test('un símbolo comparte tecla con su dígito', () => {
  // `!` es Shift+1: mandarlo como una tecla propia escribiría cualquier cosa.
  assert.equal(scancodeDe('!'.charCodeAt(0)), scancodeDe('1'.charCodeAt(0)))
  assert.equal(scancodeDe('?'.charCodeAt(0)), scancodeDe('/'.charCodeAt(0)))
  assert.equal(scancodeDe(':'.charCodeAt(0)), scancodeDe(';'.charCodeAt(0)))
})

test('los scancodes de la fila principal son los que el hardware usa', () => {
  // Valores del set 1 de AT, verificables contra cualquier tabla de scancodes.
  assert.equal(scancodeDe(KEYSYM.Escape), 0x01)
  assert.equal(scancodeDe(KEYSYM.Return), 0x1c)
  assert.equal(scancodeDe(KEYSYM.BackSpace), 0x0e)
  assert.equal(scancodeDe(KEYSYM.Tab), 0x0f)
  assert.equal(scancodeDe(KEYSYM.Space), 0x39)
  assert.equal(scancodeDe(KEYSYM.ShiftL), 0x2a)
  assert.equal(scancodeDe(KEYSYM.CtrlL), 0x1d)
  assert.equal(scancodeDe(KEYSYM.AltL), 0x38)
})

/**
 * EL MOTIVO POR EL QUE ESTO NO ES UNA TABLA DIRECTA keysym → scancode.
 *
 * Las teclas de navegación llevan el prefijo `0xE0`, que en el mensaje viaja
 * como el byte bajo de un valor de dos bytes. Escribir una segunda tabla al lado
 * de la del cliente sería tener dos descripciones de lo mismo, y una se
 * equivocaría en silencio.
 */
test('las teclas de navegación llevan el prefijo extendido', () => {
  for (const keysym of [KEYSYM.Up, KEYSYM.Down, KEYSYM.Left, KEYSYM.Right,
    KEYSYM.Home, KEYSYM.End, KEYSYM.PageUp, KEYSYM.PageDown,
    KEYSYM.Insert, KEYSYM.Delete, KEYSYM.CtrlR, KEYSYM.AltR, KEYSYM.SuperL]) {
    const sc = scancodeDe(keysym)
    assert.ok(sc != null, `sin scancode para 0x${keysym.toString(16)}`)
    assert.equal(sc & 0xff, 0xe0, `0x${keysym.toString(16)} tendría que ser extendida`)
  }
})

test('las flechas no se pisan entre sí', () => {
  const flechas = [KEYSYM.Up, KEYSYM.Down, KEYSYM.Left, KEYSYM.Right].map(scancodeDe)
  assert.equal(new Set(flechas).size, 4)
})

test('las doce teclas de función y el pad numérico están completos', () => {
  for (let n = 1; n <= 12; n++) {
    assert.ok(scancodeDe(F_KEYSYM(n)) != null, `falta F${n}`)
  }
  for (let n = 0; n <= 9; n++) {
    assert.ok(scancodeDe(KP_DIGIT(n)) != null, `falta el ${n} del pad`)
  }
  // El 5 del pad y el 5 de la fila de arriba son teclas distintas.
  assert.notEqual(scancodeDe(KP_DIGIT(5)), scancodeDe('5'.charCodeAt(0)))
})

test('un keysym que no está mapeado devuelve null y no un scancode inventado', () => {
  // Mandar el scancode equivocado escribe OTRA letra adentro de la VM, y eso es
  // peor que no escribir nada: parece que anduvo.
  assert.equal(scancodeDe(0x20ac), null) // €, que no está en un teclado en-US
})

/**
 * El test que sostiene a todos los demás: la distribución que se DIBUJA es la
 * fuente de verdad, así que si alguien agrega una tecla al teclado en pantalla y
 * se olvida de mapearla, esto lo dice acá y no cuando un cliente la apriete.
 */
test('todas las teclas del teclado en pantalla tienen su scancode', () => {
  const sinMapear: string[] = []
  // Los tres bloques que se dibujan: el principal, el de navegación y el pad.
  const todas = [
    ...MAIN_ROWS.flat(),
    ...NAV_GRID.filter((k) => k !== null),
    ...NUMPAD_CELLS.map((c) => c.key)
  ]
  for (const tecla of todas) {
    if (tecla.spacer || !tecla.keysym) continue
    if (scancodeDe(tecla.keysym) == null) sinMapear.push(`${tecla.id} (0x${tecla.keysym.toString(16)})`)
    if (tecla.shiftKeysym && scancodeDe(tecla.shiftKeysym) == null) {
      sinMapear.push(`${tecla.id}+shift (0x${tecla.shiftKeysym.toString(16)})`)
    }
  }
  assert.deepEqual(sinMapear, [], `teclas sin traducción: ${sinMapear.join(', ')}`)
})

// --------------------------------------------------------------------------
// El encuadre
// --------------------------------------------------------------------------

test('el ajuste a la pantalla nunca agranda por encima del tamaño real', () => {
  // Agrandar el lienzo no muestra más información: lo deja borroso.
  assert.equal(escalaParaEntrar({ ancho: 1920, alto: 1080 }, { ancho: 800, alto: 600 }), 1)
})

test('se elige el lado que sobra, no el que entra', () => {
  // Un lienzo apaisado en un marco angosto tiene que achicarse por el ANCHO; si
  // se eligiera el alto, se saldría de pantalla a los costados.
  assert.equal(escalaParaEntrar({ ancho: 640, alto: 1000 }, { ancho: 1280, alto: 720 }), 0.5)
})

test('un lienzo sin medidas no rompe el cálculo', () => {
  // Pasa de verdad: entre que la consola conecta y el primer cuadro llega, el
  // canvas existe con 0x0.
  assert.equal(escalaParaEntrar({ ancho: 800, alto: 600 }, { ancho: 0, alto: 0 }), 1)
})

/**
 * Los encuadres.
 *
 * En una computadora sobra con «ajustar». En un teléfono no: un escritorio de
 * 16:9 dentro de una pantalla vertical entra entero ocupando una franja en el
 * medio, con dos zonas negras enormes. Se ve todo y no se lee nada.
 */

test('ajustar hace entrar todo y nunca agranda', () => {
  const v = vistaPara('ajustar', { ancho: 400, alto: 800 }, { ancho: 1280, alto: 720 })
  assert.equal(v.escala, 400 / 1280)
  assert.ok(v.y > 0, 'sobra alto, asi que queda centrado en vertical')

  const chico = vistaPara('ajustar', { ancho: 4000, alto: 4000 }, { ancho: 1280, alto: 720 })
  assert.equal(chico.escala, 1, 'agrandar no muestra mas informacion, solo emborrona')
})

test('a lo alto llena la pantalla del teléfono aunque tenga que agrandar', () => {
  const v = vistaPara('alto', { ancho: 400, alto: 800 }, { ancho: 1280, alto: 720 })
  assert.ok(v.escala > 1, 'sin agrandar no llenaria nunca, que es todo el punto del modo')
  assert.equal(v.escala, 800 / 720)
  assert.equal(v.y, 0)
  assert.ok(v.x < 0, 'se sale por los costados y se centra: lo que importa esta en el medio')
})

test('a lo ancho llena el ancho, y si se pasa de alto se alinea arriba', () => {
  const v = vistaPara('ancho', { ancho: 400, alto: 200 }, { ancho: 1280, alto: 720 })
  assert.equal(v.escala, 400 / 1280)
  assert.equal(v.x, 0)
  // Arriba y no centrado: bajar la vista es un gesto, volver a encontrar la
  // barra de titulo es un problema.
  assert.equal(v.y, 0)

  // Cuando SI entra a lo alto, se centra: dejarlo pegado arriba con una franja
  // negra abajo se ve como un error de encuadre y no como una decision.
  const entra = vistaPara('ancho', { ancho: 400, alto: 300 }, { ancho: 1280, alto: 720 })
  assert.ok(entra.y > 0)
})

test('el botón cicla los tres y vuelve al principio', () => {
  assert.equal(siguienteEncuadre('ajustar'), 'alto')
  assert.equal(siguienteEncuadre('alto'), 'ancho')
  assert.equal(siguienteEncuadre('ancho'), 'ajustar')
})

test('sin lienzo no se divide por cero', () => {
  assert.deepEqual(vistaPara('alto', { ancho: 400, alto: 800 }, { ancho: 0, alto: 0 }), { escala: 1, x: 0, y: 0 })
})

/**
 * La resolución que se le pide al huésped.
 *
 * Es lo que hace que en un teléfono se vea como corresponde. Encuadrar mueve el
 * escritorio dentro del marco pero no le cambia la forma: uno apaisado en una
 * pantalla vertical va a sobrar o a faltar, se lo acomode como se lo acomode.
 */

test('en un teléfono se pide una resolución VERTICAL, con la forma de la pantalla', () => {
  const r = resolucionParaLaPantalla(400, 820)
  assert.ok(r.alto > r.ancho, 'si el huesped queda apaisado, no se arreglo nada')
  // La forma tiene que ser la de la pantalla, con el error del redondeo a 8.
  assert.ok(Math.abs(r.ancho / r.alto - 400 / 820) < 0.02)
})

test('se agranda proporcionalmente hasta el mínimo que aceptan los huéspedes', () => {
  const r = resolucionParaLaPantalla(400, 820)
  assert.ok(r.ancho >= 640 && r.alto >= 480)
  // Agrandar cada lado por su cuenta hasta el minimo daria 640x820, que es una
  // forma distinta a la de la pantalla: exactamente lo que se estaba arreglando.
  assert.notEqual(r.alto, 820)
})

test('en una computadora se pide el tamaño de la ventana, sin pasarse', () => {
  assert.deepEqual(resolucionParaLaPantalla(1600, 900), { ancho: 1600, alto: 896 })
  // Redondear hacia arriba pediria 904 y el escritorio quedaria unos pixeles mas
  // grande que el lugar donde tiene que entrar: bordes o barras por 4 px.
  assert.deepEqual(resolucionParaLaPantalla(1600, 1200), { ancho: 1600, alto: 1200 })
})

test('las medidas son múltiplos de 8, que es lo que aceptan los drivers', () => {
  for (const [a, b] of [[400, 820], [391, 733], [1366, 768]]) {
    const r = resolucionParaLaPantalla(a, b)
    assert.equal(r.ancho % 8, 0)
    assert.equal(r.alto % 8, 0)
  }
})

test('sin medidas no se pide una resolución de cero', () => {
  assert.deepEqual(resolucionParaLaPantalla(0, 0), { ancho: 640, alto: 480 })
})

/* ---------------------------------------------------------------------------
 * Dónde cae el dedo
 * ------------------------------------------------------------------------- */

test('un toque adentro del escritorio no se mueve', () => {
  assert.deepEqual(dentroDelLienzo({ x: 100, y: 50 }, { ancho: 1920, alto: 1080 }), { x: 100, y: 50 })
})

test('un toque en la franja negra NO se manda negativo', () => {
  /*
    Es el bug que se veía como «el puntero salta a la otra punta». La posición
    viaja como entero sin signo: -3 se manda como 4.294.967.293. Con el
    encuadre «ajustar» el escritorio queda centrado y esas franjas están
    siempre ahí, así que el caso no es raro: es la mitad de la pantalla.
  */
  assert.deepEqual(dentroDelLienzo({ x: -3, y: -120 }, { ancho: 1920, alto: 1080 }), { x: 0, y: 0 })
})

test('tampoco se pasa del borde de la derecha ni de abajo', () => {
  assert.deepEqual(dentroDelLienzo({ x: 5000, y: 5000 }, { ancho: 1920, alto: 1080 }), { x: 1919, y: 1079 })
})

test('sin medidas se recorta igual lo que se puede: el piso en cero', () => {
  // Al conectar, el lienzo puede no tener tamaño todavía. Es preferible mandar
  // el borde a mandar cuatro mil millones.
  assert.deepEqual(dentroDelLienzo({ x: -8, y: 40 }, null), { x: 0, y: 40 })
  assert.deepEqual(dentroDelLienzo({ x: -8, y: 40 }, { ancho: 0, alto: 0 }), { x: 0, y: 40 })
})

test('dos toques en el mismo lugar se encadenan; dos lejos, no', () => {
  // El doble clic tiene que ser el mismo punto de la pantalla. Dos toques
  // separados son dos cosas distintas por más rápido que salgan.
  assert.equal(esDobleToque({ x: 200, y: 300 }, { x: 206, y: 304 }), true)
  assert.equal(esDobleToque({ x: 200, y: 300 }, { x: 400, y: 300 }), false)
})

test('sin un toque anterior no hay doble toque', () => {
  assert.equal(esDobleToque(null, { x: 10, y: 10 }), false)
})
