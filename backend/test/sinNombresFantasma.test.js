'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

/**
 * Que ningún archivo del backend nombre algo que no existe.
 *
 * ------------------------------------------------------------------------
 * POR QUÉ EXISTE ESTE ARCHIVO
 * ------------------------------------------------------------------------
 *
 * Es la tercera capa de la misma defensa, y llega donde las otras dos no:
 *
 *  - `rutasMontadas.test.js` prueba que la ruta EXISTA.
 *  - `apiSinQuinientos.test.js` prueba que ANDE, con un token —pero **sólo pide
 *    GETs**, y a propósito: corre contra la base de verdad y un test que escribe
 *    en producción es peor que el bug que busca.
 *  - Éste no ejecuta nada. Lee.
 *
 * Casi todo lo que el panel HACE es un POST o un DELETE, así que la capa que de
 * verdad ejercita las rutas es ciega justo donde más duele. El 2026-08-22
 * quedaron tres nombres fantasma en `routes/vms.js`, los tres dejados por la
 * poda del ciber, y ninguno de los 362 tests los vio:
 *
 *   `assertPuedeCambiarMedio`  la función se borró junto con dos de sus tres
 *                              llamadas. La tercera quedó en «Preparar para
 *                              plantilla»: 500 al apretar el botón.
 *   `full`                     nunca se cargaba la fila después de reinstalar.
 *                              500 **después** de haber rehecho el disco: la VM
 *                              quedaba reinstalada de verdad y el usuario veía
 *                              «error interno del servidor».
 *   `acceso`                   salía de un `networkEngine.accessForward` que se
 *                              fue con los puertos publicados.
 *
 * Son invisibles hasta que alguien aprieta el botón, que es la peor forma de
 * encontrarlas —y en el caso de la reinstalación, la más cara: el error aparece
 * cuando el trabajo destructivo ya se hizo—.
 *
 * ------------------------------------------------------------------------
 * POR QUÉ SÓLO `no-undef` Y NO EL LINTER ENTERO
 * ------------------------------------------------------------------------
 *
 * `standard` ya conocía las tres. Correrlo completo acá no es una opción hoy: el
 * backend arrastra decenas de hallazgos de estilo —comas colgando, propiedades
 * por línea— y un test que falla por una coma es un test que alguien apaga en
 * una semana.
 *
 * `no-undef` es distinto de todos ellos: **no hay ningún caso legítimo**. Un
 * identificador que no existe es un `ReferenceError` esperando que alguien pase
 * por esa línea, nunca una preferencia de formato. Por eso esta prueba defiende
 * una sola regla, y por eso puede afirmar cero sin excepciones.
 *
 * ------------------------------------------------------------------------
 * LO QUE HAY QUE COMPROBARLE A ESTA PRUEBA
 * ------------------------------------------------------------------------
 *
 * Que pueda FALLAR. La primera versión se apoyaba en `npx`, que bajaba
 * `standard` al vuelo; sin la dependencia declarada, `require.resolve` tiraba,
 * el `catch` se comía el error y la prueba pasaba con un fantasma inyectado a
 * propósito. Por eso el `catch` de abajo distingue: si `standard` no llega a
 * correr, esto falla en vez de dar por buena una lista vacía.
 */

const fs = require('node:fs')

const RAIZ = path.resolve(__dirname, '..')

/** El ejecutable de `standard`. Es `.cjs`, y su `exports` no publica el subpath. */
const CMD = path.join(RAIZ, 'node_modules', 'standard', 'bin', 'cmd.cjs')

/** Corre `standard` sobre un objetivo y devuelve su salida cruda. */
function correrStandard (objetivo) {
  try {
    return execFileSync(process.execPath, [CMD, objetivo], {
      cwd: RAIZ,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 16 * 1024 * 1024
    })
  } catch (err) {
    // Sale con codigo 1 cuando encuentra algo, que es lo normal mientras queden
    // hallazgos de estilo. La salida sirve igual.
    return `${err.stdout || ''}${err.stderr || ''}`
  }
}

/** Las lineas de `no-undef`, con la ruta relativa a la raiz del backend. */
function fantasmasDe (salida) {
  return salida
    .split('\n')
    .filter((l) => l.includes('(no-undef)'))
    .map((l) => l.trim().replace(`${RAIZ}/`, ''))
}

test('el canario: standard está vivo y sabe reportar un nombre fantasma', () => {
  // Un archivo con un fantasma conocido, que existe solo durante esta prueba. Si
  // esto no lo encuentra, la prueba de abajo no puede afirmar nada.
  // Sin punto adelante: `standard` ignora los dotfiles, y con `.canario…` no
  // lintea nada --- devolvia cero hallazgos y el canario se leia como que el
  // detector andaba. La misma trampa que las dos versiones anteriores.
  const canario = path.join(RAIZ, 'test', 'canario-no-undef.tmp.js')
  fs.writeFileSync(canario, "'use strict'\nmodule.exports = () => noExisteEsteNombre\n")
  try {
    const hallados = fantasmasDe(correrStandard('test/canario-no-undef.tmp.js'))
    assert.equal(
      hallados.length, 1,
      'standard no reportó el fantasma del canario: el detector no está funcionando, ' +
      'así que un resultado limpio sobre `src/` no significaría nada'
    )
    assert.match(hallados[0], /noExisteEsteNombre/)
  } finally {
    fs.unlinkSync(canario)
  }
})

test('ningún archivo del backend nombra un identificador que no existe', () => {
  const fantasmas = fantasmasDe(correrStandard('src/**/*.js'))

  assert.deepEqual(
    fantasmas,
    [],
    'Hay identificadores que no existen. Cada uno es un 500 esperando a que ' +
    `alguien use esa pantalla:\n  ${fantasmas.join('\n  ')}`
  )
})
