'use strict'

const config = require('./src/config')

/**
 * La base `luchovm` fue creada con COLLATE utf8_bin (utf8mb3, obsoleto), asi que
 * cada migracion declara utf8mb4 explicitamente en vez de heredar ese default.
 */
const base = {
  client: 'mysql2',
  connection: {
    host: config.db.host,
    port: config.db.port,
    user: config.db.user,
    password: config.db.password,
    database: config.db.database,
    charset: 'utf8mb4',
    /**
     * EL HUSO. No es un detalle de formato: decide si los vencimientos vencen.
     *
     * ------------------------------------------------------------------------
     * LO QUE PASABA CON 'Z'
     * ------------------------------------------------------------------------
     *
     * Con `timezone: 'Z'`, mysql2 escribe cada `Date` de JavaScript convertido a
     * UTC y lee cada DATETIME como si estuviera en UTC. Pero el servidor MySQL
     * de este host tiene `time_zone = SYSTEM`, o sea la hora de Argentina, asi
     * que `NOW()` y los `DEFAULT CURRENT_TIMESTAMP` escriben hora LOCAL.
     *
     * O sea que en la misma tabla convivian dos relojes con tres horas de
     * diferencia, segun quien hubiera escrito la columna:
     *
     *     entregada_at  db.fn.now()                  -> 22:54 (local)
     *     vence_at      new Date(... + 15 min)       -> 02:09 (UTC de 23:09)
     *
     * Y el barrido pregunta `vence_at < NOW()`, que compara el reloj de UTC
     * contra el de Argentina. Medido el 2026-08-22 en el panel del
     * ciber: quince minutos de sesion vendidos, tres horas y quince minutos de
     * maquina. El sintoma no
     * era "vence tarde" sino "no vence nunca", porque para cuando llegaba el
     * momento el usuario ya habia cerrado todo.
     *
     * Le pegaba a TODO lo que se guarda como fecha limite desde JavaScript y se
     * compara contra `NOW()`: el vencimiento de las VMs, el enfriamiento de las
     * direcciones, los tokens de correo.
     *
     * ------------------------------------------------------------------------
     * POR QUE 'local' Y NO PONER EL SERVIDOR EN UTC
     * ------------------------------------------------------------------------
     *
     * Guardar en UTC es lo correcto en abstracto, pero aca ya hay filas escritas
     * en hora local por `NOW()` y por los `DEFAULT CURRENT_TIMESTAMP` --- entre
     * ellas los pagos y los bloques de tiempo, que son plata ---. Pasar el
     * servidor a UTC obligaria a correr TODAS esas columnas tres horas, y una
     * migracion que reescribe registros contables para arreglar un bug de
     * sesiones es un riesgo mucho mas grande que el bug.
     *
     * Con 'local', mysql2 usa el huso del proceso Node, que corre en el mismo
     * host y con la misma hora que MySQL. Los dos relojes pasan a ser uno solo y
     * no hay que tocar una sola fila.
     *
     * Lo que hay que cuidar: Node y MySQL tienen que seguir compartiendo huso.
     * En el panel del ciber eso lo vigila un test que compara `NOW()` con la
     * hora del proceso; aca no puede vivir, porque esta bateria corre sin base
     * (el `.env` de este clon apunta a credenciales ficticias). Si alguna vez
     * hay una base de prueba de verdad, ese test es lo primero que hay que
     * traer.
     */
    timezone: 'local',
    supportBigNumbers: true,
    dateStrings: false
  },
  pool: { min: 2, max: 10 },
  migrations: { directory: './migrations', tableName: 'knex_migrations' },
  seeds: { directory: './seeds' }
}

module.exports = {
  development: base,
  production: { ...base, pool: { min: 2, max: 20 } }
}
