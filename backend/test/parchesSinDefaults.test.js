'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { z } = require('zod')

/**
 * Un PATCH tiene que escribir SOLO lo que le mandaron.
 *
 * ---------------------------------------------------------------------------
 * EL BUG QUE ESTO EVITA
 * ---------------------------------------------------------------------------
 *
 * El schema de edicion de plantillas salia de `baseSchema.partial()`, y
 * `baseSchema` traia `.default(...)` en cinco campos. En Zod, `.partial()`
 * envuelve cada campo en `ZodOptional`, pero un `ZodDefault` ADENTRO sigue
 * aplicando su default cuando la clave no viene. Asi que
 *
 *     PATCH /templates/7  {"en_gratis": true}
 *
 * llegaba al handler como
 *
 *     {en_gratis: true, en_paga: false, min_disk_gb: 10,
 *      min_memory_mb: 1024, enabled: true}
 *
 * y el handler escribe lo que le llega. Marcar «Gratis» apagaba «Paga» --- los
 * dos interruptores se comportaban como un boton de radio ---, cualquier
 * edicion reescribia los minimos de disco y memoria, y `enabled` volvia a
 * `true` sola.
 *
 * Nada de eso falla ruidosamente: la respuesta es 200 y el dato queda mal.
 *
 * ---------------------------------------------------------------------------
 * POR QUE SE PRUEBA ASI Y NO SOBRE EL ROUTER
 * ---------------------------------------------------------------------------
 *
 * Porque lo que hay que fijar es la PROPIEDAD, no una ruta: cualquier schema de
 * PATCH que alguien arme mañana con `.partial()` sobre un objeto con defaults
 * tiene el mismo agujero. El primer test la demuestra sobre Zod pelado --- para
 * que quede escrito que el comportamiento es de la biblioteca y no un descuido
 * nuestro --- y el segundo la exige sobre los schemas de verdad.
 */

test('`.partial()` NO desactiva los `.default()`: es la trampa', () => {
  const conDefaults = z.object({
    a: z.boolean().default(false),
    b: z.boolean().default(true)
  }).partial()

  // Si algún día Zod cambiara esto, el test falla y hay que releer el arreglo.
  assert.deepEqual(conDefaults.parse({ a: true }), { a: true, b: true },
    'los defaults siguen aplicándose adentro de un .partial()')
})

test('sin defaults, un parche parcial devuelve exactamente lo que se mandó', () => {
  const sinDefaults = z.object({
    a: z.boolean(),
    b: z.boolean()
  }).partial()

  assert.deepEqual(sinDefaults.parse({ a: true }), { a: true })
})

/* -------------------------------------------------------------------------
 * Y ahora sobre los schemas reales del panel.
 * ---------------------------------------------------------------------- */

/**
 * Los campos de `os_templates` que un PATCH nunca puede tocar sin que se lo
 * pidan. Los tres primeros son datos que rompen el aprovisionamiento si se
 * pierden; los dos últimos son la compuerta del catálogo.
 */
const NO_SE_TOCAN = ['min_disk_gb', 'min_memory_mb', 'enabled']

test('el PATCH de plantillas no inventa campos', () => {
  // Se lee el router entero y se le pide el schema por dentro: importar el
  // módulo arrastraría la base de datos.
  const fs = require('node:fs')
  const path = require('node:path')
  const fuente = fs.readFileSync(path.join(__dirname, '..', 'src', 'routes', 'templates.js'), 'utf8')

  // La forma del bug era literal: `.default(` adentro del objeto del que sale
  // el schema de PATCH. Si vuelve a aparecer ahí, esto lo dice por su nombre.
  const bloque = fuente.slice(fuente.indexOf('const CAMPOS = {'), fuente.indexOf('const baseSchema = z.object(CAMPOS)'))
  assert.ok(bloque.length > 0, 'no encontré la declaración de campos de plantillas')
  assert.ok(!bloque.includes('.default('),
    'los campos de los que sale el PATCH no pueden traer `.default(...)`: se aplican igual y el PATCH pisa lo que no le pidieron')

  for (const campo of NO_SE_TOCAN) {
    assert.ok(bloque.includes(`${campo}:`), `falta el campo ${campo} en la declaración`)
  }
})

/* ---------------------------------------------------------------------------
 * El script de Windows vive adentro de un template literal de JS
 * ------------------------------------------------------------------------- */

/**
 * `buildWindowsUserData` devuelve PowerShell escrito adentro de un template
 * literal de JavaScript. Ahí una comilla invertida CIERRA la cadena, y el
 * archivo deja de parsear: el módulo no carga, el proceso no arranca, y
 * systemd lo reintenta en un bucle. O sea que un carácter en un comentario
 * baja la API entera.
 *
 * Pasó tres veces en un mismo día escribiendo comentarios en ese bloque, dos de
 * ellas con el servicio ya reiniciado. No es un descuido que se arregle
 * prestando más atención: es un archivo donde el lenguaje de adentro y el de
 * afuera usan el mismo carácter para cosas distintas, y eso se defiende con una
 * prueba, no con cuidado.
 *
 * El módulo se CARGA de verdad: si no parsea, `require` lanza y el test falla
 * con el error de sintaxis, que es exactamente el que se quiere ver acá y no en
 * producción.
 */
test('el user-data de Windows no lleva comillas invertidas', () => {
  const cloudInit = require('../src/services/cloudInit')
  const ps = cloudInit.buildWindowsUserData({
    hostname: 'cb-1',
    adminUser: 'Administrator',
    password: 'Prueba123',
    ipAddress: '172.21.0.9',
    prefixLen: 32,
    gatewayIp: '172.21.0.1'
  })

  assert.ok(ps.length > 0, 'no devolvió nada')

  // El `require` de arriba ES la prueba: si el archivo tiene una comilla
  // invertida suelta adentro de su template literal, no parsea y lanza acá.
  // Por eso el módulo se carga DENTRO del test y no arriba con los demás
  // `require`: así el error sale con nombre y no como «fallaron catorce tests».
  //
  // No se revisa el texto devuelto: ahí SÍ puede haber comillas invertidas
  // legítimas, porque partes del script las arma `windowsNetwork.js`, que es
  // otro archivo y tiene su propio literal.
  assert.ok(ps.includes('Start-Transcript'), 'el script no tiene la forma esperada')
})
