# spice-html5 (vendorizado)

Cliente SPICE del panel. **No editar los archivos de esta carpeta.**

| | |
|---|---|
| Origen | https://github.com/screamo-boop/spice-html5 (fork mantenido del oficial `gitlab.freedesktop.org/spice/spice-html5`) |
| Commit | `bd776ecc84d43a3c8e8b9364cd677c68778413b7` — 2025-08-19 |
| Licencia | **LGPL-3.0** (`COPYING.LESSER`, con la GPL-3.0 de referencia en `COPYING`) |
| Modificaciones | **Cuatro**, documentadas abajo, más el borrado indicado |

## Por qué está acá y no en `package.json`

El paquete `spice-html5` de npm se publicó una sola vez, en febrero de 2019, y se despublicó el mismo
día. No hay dónde instalarlo desde: el upstream se distribuye como código fuente.

## Qué se borró

`thirdparty/browser-es-module-loader/` (1,8 MB). Solo lo usa el HTML de demostración del upstream para
cargar módulos ES en navegadores viejos; ningún archivo de `src/` lo importa. Vite ya resuelve los
módulos.

El resto de `thirdparty/` **sí se usa**: `ticket.js` importa `rsa`, `jsbn` y `rng` para la
autenticación por contraseña de SPICE, y `simulatecursor.js` importa `sha1`.

## Qué se modificó

Todo lo tocado está marcado con `CIBERCP:` en el archivo. Se busca así.

**Los cuatro son bugs del fork, no adaptaciones al panel.** Tres son del camino
de audio, que en esta versión directamente no funcionaba: fallos que aparecen en
la PRIMERA llamada, así que nadie lo ejecutó nunca. El cuarto es del teclado.
Conviene reportarlos todos aguas arriba.

Los tres del audio están en `webm.js` y **ninguno se puede arreglar desde afuera**: son
funciones privadas del módulo, y el objeto que devuelve `import * as` es de solo
lectura, así que no hay forma de sustituirlas sin tocar el archivo.

Lo que **sí** se resolvió desde afuera fue el diagnóstico. Para encontrar esto
hubo que envolver `handle_source_open` en un `try/catch`, porque una excepción
que escapa de un oyente de evento no la registra nadie. Ese parche **se revirtió**:
`features/console/ConsolePage.tsx` escucha el evento `error` de `window` filtrando
por el chunk de esta biblioteca, y consigue lo mismo sin modificarla.

### 1. `webm.js` — `EBML_write_array` escribía un solo byte

```js
dv.setUint8(at, ...arr);   // setUint8 toma DOS argumentos
```

`setUint8(offset, value)` ignora todo lo que venga después del segundo, así que
de cada arreglo solo se escribía el **primer** byte. Como esta función escribe el
identificador de **todos** los elementos EBML, cada estructura que producía el
muxer salía malformada: la cabecera daba `1a 00 00 00` en vez de `1a 45 df a3`.
Ningún navegador puede decodificar eso.

### 2. `webm.js` — `webm_Header()` leía sus campos antes de crearlos

El constructor empezaba con `this.segment.buffer_size()` y asignaba
`this.segment` **tres líneas más abajo**. Tiraba
«Cannot read properties of undefined (reading 'buffer_size')» en su primera
línea, y como se construye desde el handler de `PLAYBACK_DATA`, la excepción
salía sin capturar y la cabecera del audio no se escribía nunca.

### 3. `webm.js` — `EBMLHeader` con los nombres cambiados

Sus métodos quedaron en camelCase (`toBuffer`, `bufferSize`) mientras
`webm_Header` la llama como al resto de los nodos (`to_buffer`, `buffer_size`):
«this.ebml.buffer_size is not a function». Se agregaron **alias** en vez de
renombrar, para no romper a nadie que use los nombres nuevos.

### 4. `inputs.js` — los modificadores extendidos no se reconocían

`code_to_scancode` codifica las teclas extendidas como `(scancode << 8) | 0xE0`
—Ctrl derecho `0x1DE0`, AltGr `0x38E0`— con el `0xE0` en el byte **bajo**, y
`keycode_to_end_scan` marca su suelta con `0x8000` en vez de `0x80` justamente
porque ese bit ya está ocupado. `check_and_update_modifiers` daba por sentado el
formato corto:

```js
const isRelease = code & 0x80;   // 0xE0 ya tiene el bit: SIEMPRE verdadero
const keyCode = code & ~0x80;    // 0x1DE0 -> 0x1D60, que no es ninguna tecla
```

O sea que toda pulsación de una extendida se leía como una suelta, y el código
resultante no coincidía con ningún modificador conocido. Entonces el bloque de
sincronización de más abajo —que compara el estado que lleva el cliente contra
los `ctrlKey`/`altKey` del evento— concluía que Ctrl o Alt habían bajado sin que
nadie los apretara, e **inyectaba el izquierdo**.

Lo medido, apretando AltGr y la `q`:

```
DOWN 0x38     Alt izquierdo    ← nadie lo tocó
DOWN 0x1d     Ctrl izquierdo   ← nadie lo tocó
DOWN 0x38e0   el AltGr real
DOWN 0x10     la q
```

En un teclado latinoamericano eso rompe `@`, `\`, `|`, `~`, `[`, `]`, `{`, `}`:
adentro de Windows el Alt izquierdo abre la barra de menú y se come la tecla
siguiente. El Ctrl derecho tenía el mismo problema, arrastrando al izquierdo.

Se arregló en tres lugares, los tres marcados con `CIBERCP:`:

1. `es_extendida` / `es_suelta` / `sin_suelta`, que reemplazan a las máscaras
   fijas.
2. Las comparaciones de modificador, que ahora incluyen `0x1DE0` (Ctrl derecho),
   `0x38E0` (AltGr) y `0x5BE0`/`0x5CE0` (las teclas Windows). La constante que
   había para Meta era `0xE0B5`, que no es ninguna tecla Windows: es la **suelta**
   del `/` del teclado numérico.
3. `update_modifier`, que armaba la suelta con `0x80` fijo. Con una extendida eso
   manda el mismo código que la bajada y el huésped se queda con la tecla trabada.

Y un caso aparte: con AltGr apretado, los `ctrlKey`/`altKey` del evento **no se
pueden creer**. Windows implementa AltGr como Ctrl+Alt y el navegador los informa
en verdadero aunque el usuario sólo haya apretado AltGr. Mientras AltGr está
abajo no se sincroniza contra ellos; el AltGr real ya viaja por su propio
scancode, así que no hay nada que reponer.

Cubierto por `frontend/test/teclasDeLaConsola.test.ts`, que empuja eventos por
`handle_keydown`/`handle_keyup` y afirma la traza exacta de scancodes.

### Cómo se llegó a esto

La consola conectaba, el servidor mandaba audio —medido: ~110 kbit/s sostenidos
por el canal `playback`—, el elemento `<audio>` existía con `networkState = 2` y
`readyState = 0`, y no sonaba nada. Ninguna pista, en ninguna parte.

## Qué obliga la LGPL, y cómo se cumple

1. **Que se pueda reemplazar la biblioteca por otra versión.** Por eso este directorio sale en su
   **propio chunk de Vite, sin minificar y con sourcemap** (ver `vite.config.ts`), en vez de fundido
   dentro del bundle del panel.
2. **Publicar los cambios si se la modifica.** Por eso no se modifica: todo lo que el panel necesita
   encima vive en `features/console/spiceTarget.ts` y `spiceTouch.ts`, que la **envuelven**. Si algún
   día hay que tocar un archivo de acá, se anota en la tabla de arriba y el cambio queda en el
   historial de git, que es público en el repositorio del panel.

## Lo que el panel usa de acá

- `main.js` — `SpiceMainConn`, la conexión y sus canales.
- `playback.js` + `webm.js` — audio **Opus** por MediaSource. Rechaza cualquier otro modo.
- `resize.js` — le pide la resolución al `spice-vdagent` del huésped por el canal del agente.
- `inputs.js` — mouse y teclado; `sendCtrlAltDel` se usa tal cual.
- `code_to_scancode.js` — la tabla `KeyboardEvent.code` → scancode AT, **con los prefijos `0xE0`**.
  El teclado en pantalla del panel trabaja con keysyms de X11, así que `spiceTarget.ts` traduce
  keysym → `code` y deja que esta tabla haga el último tramo. Escribir una tabla de scancodes a mano
  al lado de esta sería tener dos.
