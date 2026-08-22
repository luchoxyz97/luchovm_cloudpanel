import test from 'node:test'
import assert from 'node:assert/strict'

import * as Inputs from '../src/vendor/spice-html5/inputs.js'
import { Constants } from '../src/vendor/spice-html5/enums.js'

/**
 * Qué scancodes salen para cada combinación del teclado FÍSICO.
 *
 * ---------------------------------------------------------------------------
 * POR QUÉ SE PRUEBA ACÁ Y NO MIRANDO LA PANTALLA
 * ---------------------------------------------------------------------------
 *
 * «El teclado no anda» es imposible de diagnosticar desde afuera: el huésped no
 * reacciona y no hay forma de saber si la tecla no salió, salió mal, o salió
 * bien y Windows la ignoró. Estas pruebas cortan esa ambigüedad por la mitad ---
 * dicen exactamente qué bytes puso el cliente en el cable ---, que es la única
 * parte de la que el panel es responsable.
 *
 * Se descubrieron dos bugs así, los dos en las teclas EXTENDIDAS. El formato es
 * `(scancode << 8) | 0xE0`, con el 0xE0 en el byte BAJO, y `check_and_update_modifiers`
 * daba por sentado el formato corto: `code & 0x80` da verdadero SIEMPRE para una
 * extendida (el 0xE0 ya tiene ese bit), así que cada pulsación se leía como una
 * suelta, y `code & ~0x80` devolvía basura que no coincidía con ningún
 * modificador. Consecuencia: el bloque de sincronización creía que Ctrl o Alt
 * habían bajado solos y **inyectaba el izquierdo**.
 *
 * Lo que se veía: apretar AltGr le mandaba al huésped un Alt izquierdo y un Ctrl
 * izquierdo que nadie tocó. En un teclado latinoamericano eso rompe `@`, `\`,
 * `|`, `~`, `[`, `]`, `{`, `}` --- o sea escribir un mail o una ruta ---.
 */

const DOWN = Constants.SPICE_MSGC_INPUTS_KEY_DOWN

interface Enviado { down: boolean, code: number }

/** Un cliente de mentira que sólo anota lo que se le manda. */
function banco () {
  const enviados: Enviado[] = []
  const sc = {
    inputs: {
      state: 'ready',
      send_msg (msg: { type: number, data: ArrayBuffer }) {
        const dv = new DataView(msg.data)
        enviados.push({ down: msg.type === DOWN, code: dv.getUint32(msg.data.byteLength - 4, true) })
      }
    }
  }
  const ctx = { sc }

  const ev = (code: string, keyCode: number, mods: Record<string, boolean> = {}) => ({
    code,
    keyCode,
    ctrlKey: !!mods.ctrl,
    shiftKey: !!mods.shift,
    altKey: !!mods.alt,
    metaKey: !!mods.meta,
    getModifierState: (m: string) => (m === 'CapsLock' ? !!mods.caps : m === 'AltGraph' ? !!mods.altgr : false),
    preventDefault () {}
  })

  return {
    enviados,
    down: (c: string, kc: number, m?: Record<string, boolean>) => Inputs.handle_keydown.call(ctx, ev(c, kc, m)),
    up: (c: string, kc: number, m?: Record<string, boolean>) => Inputs.handle_keyup.call(ctx, ev(c, kc, m)),
    /** Los scancodes en orden: los de bajada primero, con su marca. */
    traza: () => enviados.map((e) => `${e.down ? 'v' : '^'}${e.code.toString(16)}`)
  }
}

test('Ctrl+Shift+F3 sale tal cual, y en orden', () => {
  // El atajo que reinicia Windows en modo auditoría, que es lo que se usa para
  // armar una plantilla. 0x1D Ctrl izq., 0x2A Shift izq., 0x3D F3.
  const b = banco()
  b.down('ControlLeft', 17, { ctrl: true })
  b.down('ShiftLeft', 16, { ctrl: true, shift: true })
  b.down('F3', 114, { ctrl: true, shift: true })
  b.up('F3', 114, { ctrl: true, shift: true })
  b.up('ShiftLeft', 16, { ctrl: true })
  b.up('ControlLeft', 17, {})

  assert.deepEqual(b.traza(), ['v1d', 'v2a', 'v3d', '^bd', '^aa', '^9d'])
})

test('una mayúscula manda Shift y la letra, nada más', () => {
  const b = banco()
  b.down('ShiftLeft', 16, { shift: true })
  b.down('KeyA', 65, { shift: true })
  b.up('KeyA', 65, { shift: true })
  b.up('ShiftLeft', 16, {})

  assert.deepEqual(b.traza(), ['v2a', 'v1e', '^9e', '^aa'])
})

test('AltGr no inventa un Ctrl ni un Alt izquierdos', () => {
  // El bug: Windows implementa AltGr como Ctrl+Alt y el navegador informa
  // `ctrlKey` y `altKey` en verdadero, así que el cliente «reponía» los
  // izquierdos. Adentro del huésped eso abre la barra de menú y se come la tecla
  // siguiente: en un teclado latinoamericano, adiós al @ y a la barra invertida.
  const b = banco()
  const altgr = { alt: true, ctrl: true, altgr: true }
  b.down('AltRight', 18, altgr)
  b.down('KeyQ', 81, altgr)
  b.up('KeyQ', 81, altgr)
  b.up('AltRight', 18, {})

  assert.deepEqual(b.traza(), ['v38e0', 'v10', '^90', '^b8e0'])
  assert.ok(!b.enviados.some((e) => e.code === 0x1d), 'se coló un Ctrl izquierdo')
  assert.ok(!b.enviados.some((e) => e.code === 0x38), 'se coló un Alt izquierdo')
})

test('el Ctrl derecho va solo, sin arrastrar al izquierdo', () => {
  const b = banco()
  b.down('ControlRight', 17, { ctrl: true })
  b.down('KeyC', 67, { ctrl: true })
  b.up('KeyC', 67, { ctrl: true })
  b.up('ControlRight', 17, {})

  assert.deepEqual(b.traza(), ['v1de0', 'v2e', '^ae', '^9de0'])
})

test('la suelta de una tecla extendida no repite el código de la bajada', () => {
  // La máscara de suelta es 0x8000 para las extendidas y 0x80 para el resto,
  // porque el 0x80 del byte bajo ya lo ocupa el 0xE0. Con la máscara corta,
  // soltar mandaba el MISMO código que apretar y el huésped se quedaba con la
  // tecla trabada para siempre.
  const b = banco()
  b.down('ControlRight', 17, { ctrl: true })
  b.up('ControlRight', 17, {})

  const [bajada, suelta] = b.enviados
  assert.equal(bajada.code, 0x1de0)
  assert.equal(suelta.code, 0x9de0)
  assert.notEqual(bajada.code, suelta.code)
})
