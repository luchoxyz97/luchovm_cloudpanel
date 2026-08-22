/**
 * Captura del teclado físico para la consola.
 *
 * ---------------------------------------------------------------------------
 * QUÉ PROBLEMA RESUELVE
 * ---------------------------------------------------------------------------
 *
 * El cliente de SPICE ya manda al huésped todo lo que le llega, y hace
 * `preventDefault()` en cada tecla (`vendor/spice-html5/inputs.js`). Eso alcanza
 * para las teclas que el navegador ENTREGA a la página.
 *
 * El problema son las que no entrega. Un puñado de combinaciones las atiende el
 * navegador y nunca llegan a un `keydown`: `Ctrl+W` cierra la pestaña, `Ctrl+T`
 * abre otra, `Ctrl+N` una ventana, `Escape` y `F11` salen de pantalla completa,
 * `Ctrl+Shift+I` abre las herramientas. Adentro de la VM son atajos normales
 * —cerrar una ventana, una pestaña nueva, cancelar un diálogo— y el usuario los
 * escribe esperando que pasen. No pasan, y encima se lleva por delante su propio
 * navegador.
 *
 * `navigator.keyboard.lock()` es la respuesta del navegador a esto: mientras
 * esté puesta, esas teclas se entregan a la página como cualquier otra.
 *
 * ---------------------------------------------------------------------------
 * LAS TRES CONDICIONES, Y NINGUNA ES OPCIONAL
 * ---------------------------------------------------------------------------
 *
 *  1. **Contexto seguro.** El panel es HTTPS, así que está.
 *  2. **Pantalla completa.** Se puede llamar antes, pero la captura sólo RIGE
 *     en pantalla completa. Es una decisión del navegador y tiene sentido: una
 *     página cualquiera no puede secuestrar `Ctrl+W` sin que se note.
 *  3. **Que el navegador la tenga.** Es de Chromium (Chrome, Edge, Brave).
 *     Firefox y Safari no la implementan, y ahí `navigator.keyboard` ni existe.
 *
 * Por eso todo lo de acá abajo se detecta y nada se asume: en un navegador sin
 * la API la consola tiene que seguir funcionando exactamente como antes, con
 * las teclas que sí pasan y el teclado en pantalla para el resto.
 *
 * ---------------------------------------------------------------------------
 * LO QUE SIGUE SIN PODERSE, Y CONVIENE NO PROMETERLO
 * ---------------------------------------------------------------------------
 *
 * `Ctrl+Alt+Supr` no lo entrega NINGÚN navegador con ninguna API: lo atrapa el
 * sistema operativo antes que nadie. Para eso está el botón del teclado en
 * pantalla, que lo manda como mensaje de SPICE en vez de como tecla. Lo mismo
 * `Alt+Tab` en Windows y `Super` en algunos escritorios de Linux.
 *
 * Y una consecuencia que hay que contarle al usuario: con la captura puesta,
 * `Escape` deja de salir de pantalla completa con un toque. El navegador reserva
 * el gesto de MANTENERLO apretado (~2 s) para eso. Sin avisarlo, alguien puede
 * creerse encerrado.
 */

/** Lo que Chromium expone en `navigator.keyboard`. No está en los tipos del DOM. */
interface TecladoDelNavegador {
  lock: (codes?: string[]) => Promise<void>
  unlock: () => void
}

function teclado (): TecladoDelNavegador | null {
  const nav = navigator as Navigator & { keyboard?: TecladoDelNavegador }
  const k = nav.keyboard
  return k && typeof k.lock === 'function' && typeof k.unlock === 'function' ? k : null
}

/**
 * Si este navegador puede capturar el teclado físico.
 *
 * NO mira si el aparato tiene teclado: eso lo decide quien llama, y lo hace con
 * `pointer: coarse` —con qué se está tocando— y no con el ancho de la ventana.
 * Un teléfono apaisado es ancho y sigue sin tener teclas.
 */
export function soportaCaptura (): boolean {
  return teclado() !== null
}

/**
 * Pide la captura. Devuelve si quedó puesta.
 *
 * Sin lista de teclas: se piden TODAS las que la API permite. Pedir un subconjunto
 * obligaría a mantener una lista de atajos «importantes», y cuál es importante
 * depende del sistema que corra adentro de la VM —que es justo lo que el panel no
 * sabe—.
 *
 * Nunca lanza. Un rechazo (no está en pantalla completa, el navegador se negó)
 * es un «no se pudo», no un error: la consola sigue andando sin la captura.
 */
export async function capturar (): Promise<boolean> {
  const k = teclado()
  if (!k) return false
  try {
    await k.lock()
    return true
  } catch {
    return false
  }
}

/**
 * Suelta la captura. Idempotente y silenciosa.
 *
 * Se llama al salir de pantalla completa y ADEMÁS al desmontar la consola: el
 * navegador la suelta solo al salir, pero si la pestaña se cierra con la captura
 * puesta conviene no depender de eso.
 */
export function liberar (): void {
  try {
    teclado()?.unlock()
  } catch { /* soltar algo que ya estaba suelto no es un problema */ }
}
