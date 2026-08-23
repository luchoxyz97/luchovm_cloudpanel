'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const express = require('express')
const { z } = require('zod')

const db = require('../db/knex')
const config = require('../config')
const audit = require('../middleware/audit')
const { authenticate, authorize } = require('../middleware/auth')
const { validate } = require('../middleware/validate')
const { ApiError } = require('../utils/errors')
const { ok, created, accepted, noContent, asyncHandler, pagination, pageMeta } = require('../utils/http')
const { paginationSchema, nonEmptyPatch } = require('../utils/schemas')
const templateBuild = require('../services/templateBuild')

const router = express.Router()
router.use(authenticate)

/*
  LOS VALORES POR OMISION SON DEL ALTA, Y NO PUEDEN ESTAR ACA.

  Esto era un solo `z.object({...})` con `.default(...)` en tres campos, y de
  ahi salian el schema del alta (`baseSchema`) y el del PATCH
  (`baseSchema.partial()`). Parece razonable y es un agujero: en Zod,
  `.partial()` envuelve cada campo en `ZodOptional`, pero un `ZodDefault`
  ADENTRO SIGUE APLICANDO SU DEFAULT cuando la clave no viene. O sea que

      PATCH /templates/7  {"name": "otro"}

  no llegaba al handler como `{name: 'otro'}` sino con `min_disk_gb: 10`,
  `min_memory_mb: 1024` y `enabled: true` pegados, y el handler escribe lo que
  le llega. Consecuencias, todas silenciosas y con respuesta 200:

    1. CUALQUIER edicion --- renombrar, cambiar el logo --- reescribia los
       minimos de disco y memoria. Y `min_disk_gb` no es cosmetico: un clon se
       crea con la imagen como backing file, asi que nunca puede ser mas chico
       que ella. Bajarlo a 10 en una imagen de 40 GB deja pasar un alta que
       despues falla al copiar el disco.
    2. `enabled` volvia a `true` en cada PATCH: una plantilla apagada se
       reencendia sola al tocarle cualquier otra cosa.

  Encontrado en el panel del ciber, donde se manifesto como dos interruptores
  que se apagaban entre si. Aca no hay tales interruptores, pero el agujero es
  el mismo archivo y el mismo `.partial()`.

  Los campos se declaran SIN default. El alta agrega los suyos encima, que es
  donde tienen sentido --- una plantilla nueva necesita un valor para todo ---;
  el PATCH parte de los campos pelados y escribe exactamente lo que le mandaron.
*/
const CAMPOS = {
  name: z.string().min(1).max(128),
  os_family: z.enum(['linux', 'windows']),
  os_variant: z.string().max(64).optional(),
  logo_url: z.string().max(255).optional(),
  // Ruta al .qcow2. Se acepta absoluta o relativa a TEMPLATES_PATH.
  image_path: z.string().min(1).max(512),
  min_disk_gb: z.number().int().min(1),
  min_memory_mb: z.number().int().min(256),
  default_user: z.string().max(64).optional(),
  provisioner: z.enum(['cloud-init', 'cloudbase-init', 'none']).optional(),
  // Rama de Windows. Cambia comportamiento real, no es una etiqueta: en la rama
  // CLIENTE la cuenta Administrator integrada la deshabilita capisp.dll en cada
  // `specialize`, y los Skip*OOBE rompen los FirstLogonCommands del build. Ver
  // la migracion 20260809000003_rama_windows_plantillas.
  windows_branch: z.enum(['client', 'server']).nullable().optional(),
  enabled: z.boolean()
}

const baseSchema = z.object(CAMPOS)

/**
 * `refine` va afuera del objeto y no adentro: aplicado sobre el `z.object`
 * devuelve un `ZodEffects`, que no tiene `.partial()`, y el schema de PATCH se
 * arma justamente a partir de el.
 *
 * En el PATCH no se puede validar la coherencia con `os_family`, porque el
 * cuerpo puede traer solo uno de los dos campos. Esa combinacion la rechaza la
 * base: `windows_branch` es un enum y una plantilla Linux con rama declarada no
 * rompe nada -- es un dato sin sentido, no un estado invalido.
 *
 * Los defaults van SOLO aca.
 */
const createSchema = z.object({
  ...CAMPOS,
  min_disk_gb: CAMPOS.min_disk_gb.default(10),
  min_memory_mb: CAMPOS.min_memory_mb.default(1024),
  enabled: CAMPOS.enabled.default(true)
}).refine((v) => v.os_family === 'windows' || !v.windows_branch, {
  message: 'windows_branch solo aplica a plantillas Windows',
  path: ['windows_branch']
})

const updateSchema = nonEmptyPatch(baseSchema.partial())


/**
 * Armado desatendido. La clave es opcional: si la edicion elegida esta en la
 * tabla de GVLK publicas se completa sola, y si no, la pantalla la pide.
 */
const buildSchema = z.object({
  name: z.string().min(1).max(128),
  iso: z.string().min(1).max(255),
  index: z.number().int().min(1),
  product_key: z.string().max(64).optional(),
  vcpus: z.number().int().min(1).max(64).optional(),
  memory_mb: z.number().int().min(1024).optional(),
  disk_gb: z.number().int().min(20).optional()
})

const listQuerySchema = z.object({
  os_family: z.enum(['linux', 'windows']).optional(),
  enabled: z.enum(['true', 'false']).optional()
}).merge(paginationSchema)

/**
 * Resuelve la ruta contra TEMPLATES_PATH y rechaza cualquier intento de salir
 * de ese directorio. Sin esto, un `image_path` con `../` permitiria apuntar el
 * catalogo a discos de VMs en produccion.
 */
function resolveImagePath (input) {
  const root = path.resolve(config.infra.templatesPath)
  const resolved = path.resolve(root, input)
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    throw ApiError.badRequest(`image_path debe quedar dentro de ${root}`)
  }
  return resolved
}

/** Marca si el archivo existe realmente; el panel lo usa para avisar plantillas rotas. */
async function withFileStatus (row) {
  let exists = false
  let sizeBytes = null
  try {
    const st = await fs.stat(row.image_path)
    exists = st.isFile()
    sizeBytes = st.size
  } catch { /* archivo ausente: se reporta como exists=false */ }
  return { ...row, image_exists: exists, image_size_bytes: sizeBytes }
}

// Windows no corre cloud-init; su equivalente es Cloudbase-Init.
function defaultProvisioner (osFamily) {
  return osFamily === 'windows' ? 'cloudbase-init' : 'cloud-init'
}

/**
 * Estado de los armados de plantilla.
 *
 * Va en su propia ruta y ANTES de `/:id` -- si no, Express le pasaria "builds"
 * como id a la ruta de detalle. Existe porque el trabajo dura minutos y no vive
 * en el request: la pantalla lo sondea, y sobre todo permite CERRAR el dialogo,
 * irse, y volver a mirar desde otro dispositivo. Que es el caso normal cuando el
 * panel se administra desde el telefono.
 */
/**
 * Las ediciones que trae un ISO de instalacion de Windows, con la rama, la
 * carpeta de drivers virtio y la clave GVLK YA DEDUCIDAS de cada una.
 *
 * Es lo que reemplaza a los cuatro argumentos sueltos de `make-unattend.sh`
 * -- indice del WIM, carpeta de drivers, clave, rama--, donde equivocarse no da
 * ningun sintoma hasta que la imagen esta construida horas despues.
 *
 * Tarda unos segundos: monta el ISO y lee `install.wim`.
 */
router.get('/isos/:filename/editions', authorize('templates.write'), asyncHandler(async (req, res) => {
  return ok(res, await templateBuild.edicionesDisponibles(req.params.filename))
}))

/**
 * Lanza una instalacion desatendida de Windows.
 *
 * Responde 202: crea la VM de armado, la arranca y se va. Windows Setup no
 * reporta progreso hacia afuera, asi que lo que se sigue es la fase y el
 * apagado del dominio -- ver `services/templateBuild.js`.
 */
router.post('/builds', authorize('templates.write'), validate(buildSchema), asyncHandler(async (req, res) => {
  const b = req.body
  const fila = await templateBuild.iniciarBuildWindows({
    actorId: req.user.id,
    isoFilename: b.iso,
    index: b.index,
    productKey: b.product_key || null,
    nombre: b.name,
    vcpus: b.vcpus,
    memoryMb: b.memory_mb,
    diskGb: b.disk_gb
  })

  await audit.record(req, {
    action: 'template.build',
    targetType: 'vm',
    targetId: fila.vm_id,
    details: { template_name: b.name, iso: b.iso, index: b.index, build_id: fila.id }
  })
  return accepted(res, fila)
}))

router.get('/builds', authorize('templates.write'), asyncHandler(async (req, res) => {
  const activos = req.query.active === 'true'
  const q = db('template_builds')
    .leftJoin('vms', 'vms.id', 'template_builds.vm_id')
    .select('template_builds.*', 'vms.name as vm_name')
    .orderBy('template_builds.id', 'desc')
  if (activos) q.whereNotIn('template_builds.state', ['listo', 'error'])
  else q.limit(20)
  return ok(res, await q)
}))

router.get('/builds/:id', authorize('templates.write'), asyncHandler(async (req, res) => {
  const row = await db('template_builds')
    .leftJoin('vms', 'vms.id', 'template_builds.vm_id')
    .select('template_builds.*', 'vms.name as vm_name')
    .where('template_builds.id', Number(req.params.id))
    .first()
  if (!row) throw ApiError.notFound(`No existe el armado ${req.params.id}`)
  return ok(res, row)
}))

router.get('/', authorize('templates.read'), validate(listQuerySchema, 'query'), asyncHandler(async (req, res) => {
  const q = req.validatedQuery
  const page = pagination(q)

  const filtered = () => {
    const query = db('os_templates')
    if (q.os_family) query.where({ os_family: q.os_family })
    if (q.enabled !== undefined) query.where({ enabled: q.enabled === 'true' })
    return query
  }

  const [{ total }] = await filtered().count({ total: 'id' })
  const rows = await filtered().select('*').orderBy('name').limit(page.limit).offset(page.offset)

  return ok(res, await Promise.all(rows.map(withFileStatus)), pageMeta(page, Number(total)))
}))

router.get('/:id', authorize('templates.read'), asyncHandler(async (req, res) => {
  const row = await db('os_templates').where({ id: Number(req.params.id) }).first()
  if (!row) throw ApiError.notFound(`No existe la plantilla ${req.params.id}`)
  return ok(res, await withFileStatus(row))
}))

router.post('/', authorize('templates.write'), validate(createSchema), asyncHandler(async (req, res) => {
  const body = req.body
  const imagePath = resolveImagePath(body.image_path)

  if (await db('os_templates').where({ name: body.name }).first()) {
    throw ApiError.conflict(`Ya existe una plantilla llamada "${body.name}"`)
  }

  const [id] = await db('os_templates').insert({
    ...body,
    image_path: imagePath,
    provisioner: body.provisioner || defaultProvisioner(body.os_family)
  })

  await audit.record(req, { action: 'template.create', targetType: 'template', targetId: id, details: body })
  return created(res, await withFileStatus(await db('os_templates').where({ id }).first()))
}))

router.patch('/:id', authorize('templates.write'), validate(updateSchema), asyncHandler(async (req, res) => {
  const id = Number(req.params.id)
  const current = await db('os_templates').where({ id }).first()
  if (!current) throw ApiError.notFound(`No existe la plantilla ${id}`)

  const patch = { ...req.body }
  if (patch.image_path !== undefined) patch.image_path = resolveImagePath(patch.image_path)
  if (patch.name !== undefined) {
    const dup = await db('os_templates').where({ name: patch.name }).whereNot({ id }).first()
    if (dup) throw ApiError.conflict(`Ya existe una plantilla llamada "${patch.name}"`)
  }

  patch.updated_at = db.fn.now()
  await db('os_templates').where({ id }).update(patch)

  await audit.record(req, { action: 'template.update', targetType: 'template', targetId: id, details: req.body })
  return ok(res, await withFileStatus(await db('os_templates').where({ id }).first()))
}))

router.delete('/:id', authorize('templates.write'), asyncHandler(async (req, res) => {
  const id = Number(req.params.id)
  const current = await db('os_templates').where({ id }).first()
  if (!current) throw ApiError.notFound(`No existe la plantilla ${id}`)

  // A diferencia del FK (ON DELETE SET NULL), se bloquea el borrado si hay VMs
  // en uso: la Fase 2 clona el disco con backing file sobre este .qcow2, asi
  // que borrar la plantilla mientras tenga hijas activas las dejaria rotas.
  const [{ enUso }] = await db('vms').where({ template_id: id }).count({ enUso: 'id' })
  if (Number(enUso) > 0) {
    throw ApiError.conflict(`La plantilla ${id} tiene ${enUso} VM(s) creadas desde ella: no se puede borrar`)
  }

  await db('os_templates').where({ id }).del()
  // El archivo NO se borra. Puede seguir siendo el backing file de VMs que
  // nacieron de una version anterior de otra fila -- republicar deja el qcow2
  // viejo en su lugar justamente por eso-- y borrarlo las rompe en silencio.
  await audit.record(req, { action: 'template.delete', targetType: 'template', targetId: id, details: { name: current.name } })
  return noContent(res)
}))

module.exports = router
