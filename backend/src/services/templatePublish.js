'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const { execFile, spawn } = require('node:child_process')
const { promisify } = require('node:util')

const db = require('../db/knex')
const config = require('../config')
const diskImage = require('./diskImage')
const libvirtDomain = require('./libvirtDomain')
const osInspect = require('./osInspect')
const { ApiError } = require('../utils/errors')

const exec = promisify(execFile)

/**
 * Convertir una VM ya instalada en una plantilla del catalogo.
 *
 * ------------------------------------------------------------------------
 * POR QUE EXISTE
 * ------------------------------------------------------------------------
 *
 * Es el tramo que faltaba. El panel ya sabia crear VMs vacias, montarles un ISO
 * y darles consola; `templates/*.sh` sabian armar un qcow2 desde la consola del
 * host. Entre las dos cosas no habia nada: publicar significaba un `mv` a mano,
 * editar un seed y correr `knex seed:run`. Eso alcanza para cinco plantillas y
 * no para un catalogo -- Windows 7, 8.1, 10, 11, Server, Debian, Mint --.
 *
 * ------------------------------------------------------------------------
 * LAS TRES REGLAS QUE NO SE NEGOCIAN
 * ------------------------------------------------------------------------
 *
 * 1. **Se trabaja sobre una COPIA, nunca sobre el disco de la VM origen.**
 *    Publicar no puede romper la maquina desde la que publicaste.
 *
 * 2. **La copia se APLANA.** Si la VM origen nacio de otra plantilla, su disco
 *    es un overlay con backing file. Copiarlo tal cual publicaria una plantilla
 *    que DEPENDE de otra, y ahi borrar la primera rompe en silencio a las
 *    nietas. `qemu-img convert` lee la imagen logica completa y produce un
 *    archivo independiente.
 *
 * 3. **Nunca se pisa un archivo ya publicado.** Los discos de las VMs son
 *    overlays con backing file hacia el archivo de la plantilla: sobrescribirlo
 *    corrompe TODAS las VMs creadas con ella, en silencio y sin vuelta atras
 *    (`templates/README.md`). Por eso el nombre lleva fecha y el archivo viejo
 *    se conserva mientras tenga hijas.
 */

// --------------------------------------------------------------------------
// Lectura del host
// --------------------------------------------------------------------------

/** Bytes que el qcow2 ocupa DE VERDAD en el disco (no su tamaño virtual). */
async function tamanoAsignado (filePath) {
  try {
    const { stdout } = await exec('qemu-img', ['info', '-U', '--output=json', filePath])
    return JSON.parse(stdout)['actual-size'] ?? null
  } catch {
    return null
  }
}

/** True si el disco tiene backing file (o sea, es un overlay que hay que aplanar). */
async function tieneBackingFile (filePath) {
  try {
    const { stdout } = await exec('qemu-img', ['info', '-U', '--output=json', filePath])
    return Boolean(JSON.parse(stdout)['backing-filename'])
  } catch {
    return false
  }
}

/**
 * Espacio libre en el filesystem que contiene `dir`.
 *
 * `fs.statfs` y no `df`: es la misma respuesta sin parsear una tabla de texto
 * que cambia de formato entre implementaciones.
 */
async function espacioLibre (dir) {
  try {
    const st = await fs.statfs(dir)
    return st.bavail * st.bsize
  } catch {
    return null
  }
}

/**
 * En Windows, si el `sysprep` de adentro llego a correr.
 *
 * El propio `templates/README.md` usa esta comprobacion para verificar un build:
 * `sysprep` deja el archivo al terminar bien. Se mira con `guestfish`, que ya es
 * dependencia de produccion (`windowsFirstBoot.js`, `linuxCredentials.js`).
 *
 * Devuelve `null` -- y no `false`-- si no se pudo mirar: "no se sabe" y "no
 * esta" llevan a avisos distintos, y confundirlos haria que un guestfish que
 * falla se lea como una imagen sin generalizar.
 */
async function sysprepHecho (diskPath) {
  try {
    const { stdout } = await exec('guestfish', [
      '--ro', '-a', diskPath, '-i', 'ls', '/Windows/System32/Sysprep'
    ], { timeout: 120_000, maxBuffer: 4 * 1024 * 1024 })
    return /sysprep_succeeded\.tag/i.test(stdout)
  } catch {
    return null
  }
}

/**
 * Lo que se puede averiguar de una imagen Windows SIN leer el registro.
 *
 * ------------------------------------------------------------------------
 * POR QUE HACE FALTA UN CAMINO SIN INSPECTOR
 * ------------------------------------------------------------------------
 *
 * `virt-inspector` --- y `guestfish -i`, que corre la misma inspeccion --- no
 * reporta un Windows si no puede LEER SU REGISTRO, y libguestfs se niega a bajar
 * una colmena de mas de 100 MiB. El `SOFTWARE` de un Windows 11 24H2 pasa ese
 * numero solo: medido el 2026-08-22 sobre dos VMs del mismo host,
 *
 *   win10 (LTSC 2021)   100.401.152 bytes   ->  inspecciona bien
 *   win11 (LTSC 2024)   114.556.928 bytes   ->  «operatingsystems» vacio
 *
 * y la diferencia entre las dos es de 14 MB de registro, no de sistema.
 *
 * El sintoma no se parece a la causa: el preflight decia «No se encontro ningun
 * sistema operativo en el disco de esta VM» sobre un Windows 11 entero, sano,
 * generalizado y arrancable --- comprobado arrancandolo ---. Y como ese texto es
 * un PROBLEMA y no un aviso, la publicacion quedaba bloqueada. No es un caso
 * raro: le va a pasar a toda plantilla de Windows 11 moderna, porque la colmena
 * solo crece.
 *
 * Asi que cuando el inspector no encuentra nada se mira el disco a mano. No
 * reemplaza al inspector --- del registro salen el nombre del producto, la
 * edicion y la rama, y sin el hay que escribirlos ---, pero alcanza para no
 * llamar «sin sistema operativo» a algo que tiene C:\Windows\System32\config
 * adelante.
 *
 * Se mira `/Windows/System32/config` y no `/Windows` a secas: `Windows.old`, o
 * un disco de datos con una carpeta llamada asi, no tienen la carpeta del
 * registro.
 *
 * @param {string} diskPath
 * @returns {Promise<{raiz: string, marcas: object, sysprepHecho: boolean|null}|null>}
 */
async function windowsSinRegistro (diskPath) {
  const candidatas = await filesystemsNtfs(diskPath)
  for (const dev of candidatas) {
    const datos = await mirarDesdeAdentro(diskPath, dev)
    if (datos) return { raiz: dev, ...datos }
  }
  return null
}

/** Los dispositivos con NTFS de la imagen, en orden. */
async function filesystemsNtfs (diskPath) {
  try {
    const { stdout } = await exec('guestfish', [
      '--ro', '-a', diskPath, 'run', ':', 'list-filesystems'
    ], { timeout: 180_000, maxBuffer: 4 * 1024 * 1024 })
    return stdout.split('\n')
      .map((l) => l.split(':'))
      .filter(([, tipo]) => (tipo || '').trim() === 'ntfs')
      .map(([dev]) => dev.trim())
      .filter(Boolean)
  } catch {
    return []
  }
}

/**
 * Monta UNA particion y saca de una sola pasada todo lo que el preflight
 * necesita: si es la de Windows, que dejaron los instaladores, y si se corrio
 * sysprep. Devuelve `null` si esa particion no es la de Windows.
 *
 * Una sola invocacion por candidata: levantar el appliance de libguestfs cuesta
 * segundos, y este camino ya es el lento --- se llega aca justamente porque el
 * rapido no sirvio ---.
 */
async function mirarDesdeAdentro (diskPath, dev) {
  // Primero, solo preguntas de si o no. `is-dir` y `is-file` contestan `false`
  // en vez de fallar, asi que esta pasada nunca se cae por probar una particion
  // que no era --- que es exactamente lo que se esta haciendo ---.
  const donde = ['--ro', '-a', diskPath, '-m', `${dev}:/`]
  const banderas = await guestfishPregunta(donde, [
    ['is-dir', '/Windows/System32/config'],
    ['is-file', '/Windows/System32/Sysprep/Sysprep_succeeded.tag'],
    ['is-dir', '/Program Files'],
    ['is-dir', '/Program Files (x86)']
  ])
  if (!banderas || banderas[0] !== true) return null

  // Recien ahora se listan directorios, y solo los que se acaba de confirmar que
  // existen: un `ls` sobre uno que no esta hace fallar a guestfish ENTERO, y con
  // el se perderia tambien lo que ya se habia averiguado.
  const aListar = []
  if (banderas[2]) aListar.push('/Program Files')
  if (banderas[3]) aListar.push('/Program Files (x86)')
  const nombres = []
  for (const dir of aListar) {
    const { stdout } = await exec('guestfish', [...donde, 'ls', dir],
      { timeout: 180_000, maxBuffer: 4 * 1024 * 1024 }).catch(() => ({ stdout: '' }))
    nombres.push(...stdout.split('\n'))
  }

  return {
    marcas: marcasSegunDirectorios(nombres.filter(Boolean)),
    sysprepHecho: banderas[1]
  }
}

/**
 * Corre varias preguntas de si/no en UNA sola invocacion de guestfish.
 *
 * Los comandos se separan con `:` --- cada uno su propio argumento --- porque
 * levantar el appliance cuesta segundos y este camino ya es el lento.
 */
async function guestfishPregunta (donde, comandos) {
  const args = [...donde]
  comandos.forEach((cmd, i) => {
    if (i > 0) args.push(':')
    args.push(...cmd)
  })
  try {
    const { stdout } = await exec('guestfish', args, { timeout: 180_000, maxBuffer: 1024 * 1024 })
    return stdout.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => l === 'true')
  } catch {
    return null
  }
}

// --------------------------------------------------------------------------
// Decision (pura: se prueba sin libvirt ni base)
// --------------------------------------------------------------------------

/**
 * Que trae la imagen adentro. Se averigua DISTINTO en cada familia, y hay un
 * motivo medido para eso.
 *
 * En Linux `virt-inspector` devuelve la base de paquetes con nombres legibles
 * (`cloud-init`, `qemu-guest-agent`) y alcanza con buscar ahi.
 *
 * En WINDOWS NO SIRVE. Comprobado el 2026-08-20 contra la plantilla
 * `windows-10-ltsc-2021.qcow2`, que fue construida por `templates/payload/setup.ps1`
 * y por lo tanto TIENE cloudbase-init, virtio y el guest agent instalados: el
 * inspector devuelve cinco entradas y tres son GUIDs crudos --
 * `{70392078-7a59-...}` --, porque para los productos instalados por MSI no
 * resuelve el `DisplayName`. Detectar por ahi habria puesto el aviso «esta
 * imagen no trae cloudbase-init» en TODAS las plantillas Windows del panel.
 *
 * Lo que si es estable son los directorios que dejan los tres instaladores.
 */
const PAQUETES_LINUX = {
  provisionador: 'cloud-init',
  guestAgent: 'qemu-guest-agent',
  // El agente de SPICE, que es lo que hace que la pantalla del huesped siga el
  // tamano de la ventana de la consola.
  spiceAgent: 'spice-vdagent'
}

const DIRECTORIOS_WINDOWS = {
  provisionador: 'cloudbase solutions',
  guestAgent: 'qemu-ga',
  virtio: 'virtio-win',
  // `spice-guest-tools` deja su propio directorio. No viene en el ISO de virtio
  // (que si trae los drivers `qxl` y `qxldod`): se baja aparte con
  // `templates/fetch-payload.sh`.
  spiceAgent: 'spice'
}

const tiene = (apps, marca) => (apps || []).some((a) => a.includes(marca))

/**
 * Señales de que la imagen tiene un ENTORNO GRAFICO.
 *
 * Hace falta para no dar un aviso que no significa nada. El agente de escritorio
 * aplica los cambios de resolucion a traves del servidor grafico: en una imagen
 * cloud sin escritorio no hay a quien pedirle nada, y avisar que "la pantalla no
 * va a seguir la ventana" sobre una consola de TEXTO es ruido. Un aviso que
 * siempre aparece es un aviso que se aprende a ignorar, y despues no se lee el
 * que si importa.
 */
const SENALES_DE_ESCRITORIO = ['xserver-xorg', 'xorg-x11-server', 'wayland', 'gdm', 'lightdm', 'sddm', 'xfce', 'gnome-shell', 'plasma-desktop', 'cinnamon']

function marcasDeLinux (apps) {
  return {
    provisionador: tiene(apps, PAQUETES_LINUX.provisionador),
    guestAgent: tiene(apps, PAQUETES_LINUX.guestAgent),
    spiceAgent: tiene(apps, PAQUETES_LINUX.spiceAgent),
    tieneEscritorio: SENALES_DE_ESCRITORIO.some((s) => tiene(apps, s)),
    virtio: true // en Linux los drivers virtio van en el kernel: no hay nada que instalar
  }
}

/** Traduce el listado de `Program Files` a las mismas tres banderas. */
function marcasSegunDirectorios (nombres) {
  const bajas = (nombres || []).map((n) => n.trim().toLowerCase())
  const hay = (marca) => bajas.some((n) => n === marca || n.startsWith(marca))
  return {
    provisionador: hay(DIRECTORIOS_WINDOWS.provisionador),
    guestAgent: hay(DIRECTORIOS_WINDOWS.guestAgent),
    virtio: hay(DIRECTORIOS_WINDOWS.virtio),
    spiceAgent: hay(DIRECTORIOS_WINDOWS.spiceAgent),
    // Windows siempre trae escritorio, incluso Server Core tiene una sesion
    // grafica minima: el aviso del agente siempre aplica.
    tieneEscritorio: true
  }
}

/**
 * Lista `Program Files` (y su gemelo de 32 bits) adentro de la imagen.
 *
 * `guestfish -i` ya es dependencia de produccion de este panel:
 * `windowsFirstBoot.js` y `linuxCredentials.js` lo usan igual.
 */
async function directoriosDeWindows (diskPath) {
  const salidas = await Promise.all(['/Program Files', '/Program Files (x86)'].map((dir) =>
    exec('guestfish', ['--ro', '-a', diskPath, '-i', 'ls', dir],
      { timeout: 180_000, maxBuffer: 4 * 1024 * 1024 })
      .then(({ stdout }) => stdout.split('\n'))
      .catch(() => [])
  ))
  return salidas.flat().filter(Boolean)
}

/**
 * Que provisionador le corresponde a una imagen, mirando lo que TIENE adentro y
 * no lo que deberia tener.
 *
 * Declarar `cloud-init` en una plantilla que no lo trae no lo hace aparecer: lo
 * unico que consigue es que cada clon arranque esperando una configuracion que
 * nadie va a leer, y que el alta se quede clavada en «configurando». Es mas util
 * decir la verdad -- `none`-- y avisar.
 */
function provisionadorSegun (family, marcas) {
  if (!marcas.provisionador) return 'none'
  return family === 'windows' ? 'cloudbase-init' : 'cloud-init'
}

/**
 * El corazon del preflight: recibe hechos y devuelve el veredicto. Sin E/S, para
 * poder probar la tabla entera sin un host de por medio -- el mismo criterio con
 * el que `osInspect` separo `parseInspectorXml`.
 *
 * @param {object} h hechos ya recolectados
 * @returns {{problemas: string[], avisos: string[], sugerido: object}}
 */
function decidirPreflight (h) {
  const problemas = []
  const avisos = []

  // --- Lo que bloquea ------------------------------------------------------
  if (!['admin', 'superadmin'].includes(h.rolDelDueno)) {
    // Una vez que hay VMs colgando del backing file no hay vuelta atras: los
    // archivos, las claves y el historial de esa persona quedan siendo la base
    // de todas las maquinas que se creen desde la plantilla.
    problemas.push('Solo se pueden publicar VMs de cuentas administradoras: el disco de un cliente se convertiría en la base de todas las VMs futuras')
  }
  // Activa, no `running`: una VM dormida (`pmsuspended`) o en pausa pasaba este
  // control y su disco se copiaba con QEMU teniendolo abierto --- exactamente lo
  // que el mensaje dice que hay que evitar ---. Ver `libvirtDomain.estaActivo`.
  if (libvirtDomain.estaActivo(h.estado)) {
    problemas.push('La VM tiene que estar apagada: copiar un disco que QEMU está escribiendo produce una plantilla con el sistema de archivos a medio sincronizar')
  }
  if (h.operacionEnCurso) {
    problemas.push('La VM tiene una operación en curso: esperá a que termine')
  }
  if (h.otraPublicacionActiva) {
    problemas.push('Ya hay otra publicación en curso: el host tiene un solo disco y dos conversiones a la vez se pelean por él')
  }
  if (h.espacioLibre != null && h.tamanoAsignado != null && h.espacioLibre < h.tamanoAsignado) {
    const gb = (n) => (n / 1024 ** 3).toFixed(1)
    problemas.push(`No hay espacio: la imagen ocupa hasta ${gb(h.tamanoAsignado)} GB y quedan ${gb(h.espacioLibre)} GB libres`)
  }
  // "No hay sistema operativo" solo se puede afirmar si SE MIRO. Con la VM
  // encendida no se inspecciona -- se estaria leyendo un disco que alguien esta
  // escribiendo--, y decirlo igual agregaba un segundo problema que ademas era
  // mentira: el operador leia que su Windows no tiene sistema operativo.
  if (h.seInspecciono && !h.inspeccion && !h.windowsSinRegistro) {
    problemas.push('No se encontró ningún sistema operativo en el disco de esta VM')
  }

  if (!h.inspeccion && !h.windowsSinRegistro) return { problemas, avisos, sugerido: null }

  const family = h.inspeccion ? h.inspeccion.family : 'windows'
  const marcas = h.marcas || { provisionador: false, guestAgent: false, virtio: true, spiceAgent: false, tieneEscritorio: false }
  const provisioner = provisionadorSegun(family, marcas)

  // --- Lo que se avisa -----------------------------------------------------
  // Sin registro no hay nombre de producto, ni edicion, ni rama: el formulario
  // sale vacio y lo llena quien publica. Se dice el porque, porque «completá el
  // nombre» sin motivo se lee como que la imagen esta mal.
  if (!h.inspeccion) {
    avisos.push('No se pudo leer el registro de esta imagen: es más grande que el máximo que acepta libguestfs, cosa que le pasa a los Windows 11 recientes. El disco se ve entero y se publica igual, pero el nombre y la edición hay que escribirlos a mano.')
  }
  if (provisioner === 'none') {
    avisos.push(
      family === 'windows'
        ? 'Esta imagen no trae cloudbase-init: las VMs que salgan de acá van a arrancar sin IP ni contraseña puestas por el panel, y no se van a poder reinstalar desde el panel. Prepará la VM antes de publicarla.'
        : 'Esta imagen no trae cloud-init: las VMs que salgan de acá van a arrancar sin IP ni contraseña puestas por el panel, y no se van a poder reinstalar desde el panel. Prepará la VM antes de publicarla.'
    )
  }
  if (!marcas.guestAgent) {
    avisos.push('Esta imagen no trae el agente de invitado: el panel no va a poder ver adentro de las VMs que salgan de acá, ni confirmar que la red quedó puesta. Prepará la VM antes de publicarla.')
  }
  // Sin el agente de SPICE la consola funciona y suena, pero el escritorio se
  // queda del tamano con el que arranco: el cambio de resolucion se le pide al
  // agente de adentro. Es un aviso y no un problema porque la plantilla sirve
  // igual -- solo que la pantalla no acompana a la ventana.
  // Solo si hay un escritorio al que redimensionar: ver `SENALES_DE_ESCRITORIO`.
  if (marcas.tieneEscritorio && !marcas.spiceAgent) {
    avisos.push('Esta imagen no trae el agente de escritorio: la pantalla de las VMs que salgan de acá no va a seguir el tamaño de la ventana de la consola, se va a quedar con la resolución con la que arranquen. Prepará la VM antes de publicarla.')
  }
  // Un Windows sin viostor no ve un disco virtio, y el panel le da virtio a
  // todos los clones: la VM que salga de esta plantilla arranca en pantalla
  // azul. Es el fallo mas caro de los tres porque no se parece a un problema de
  // plantilla, se parece a un problema de la VM nueva.
  if (family === 'windows' && !marcas.virtio) {
    avisos.push('Esta imagen no trae los drivers virtio: las VMs creadas desde esta plantilla no van a poder arrancar, porque el panel les da un disco virtio. Prepará la VM antes de publicarla.')
  }
  if (family === 'windows' && h.sysprepHecho === false) {
    avisos.push('No hay rastro de que se haya corrido sysprep: todas las VMs creadas desde esta plantilla van a compartir el mismo SID y el mismo nombre de máquina.')
  }
  if (h.tieneBackingFile) {
    avisos.push('Esta VM nació de otra plantilla: la copia se va a aplanar, así que la plantilla nueva queda independiente y ocupa su tamaño real.')
  }

  // --- Lo que se propone ---------------------------------------------------
  const sugerido = {
    name: (h.inspeccion && h.inspeccion.name) || h.vmName,
    os_family: family,
    os_variant: (h.inspeccion && h.inspeccion.variant) || null,
    windows_branch: (h.inspeccion && h.inspeccion.windowsBranch) || null,
    provisioner,
    // El piso real: un overlay NUNCA puede ser mas chico que su backing file, y
    // con un minimo menor el alta falla al clonar el disco. Es la misma
    // comprobacion que `fetch-linux.sh` hace sobre las imagenes que baja.
    min_disk_gb: h.tamanoVirtualGb || 10,
    min_memory_mb: h.memoryMb || 1024,
    default_user: family === 'windows' ? 'Administrator' : null
  }

  return { problemas, avisos, sugerido }
}

// --------------------------------------------------------------------------
// Nombre del archivo destino (puro)
// --------------------------------------------------------------------------

function slugify (texto) {
  return String(texto)
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64) || 'plantilla'
}

/**
 * Nombre de archivo para una plantilla nueva, con fecha y sin pisar nada.
 *
 * La fecha no es decoracion: publicar una version nueva de una plantilla que ya
 * tiene VMs creadas EXIGE un archivo nuevo, porque las hijas cuelgan del viejo.
 * El sufijo numerico cubre el caso de publicar dos veces el mismo dia.
 *
 * @param {string} nombre nombre de la plantilla
 * @param {Date} fecha
 * @param {(f: string) => boolean} yaExiste
 */
function nombreDeArchivo (nombre, fecha, yaExiste) {
  const stamp = [
    fecha.getFullYear(),
    String(fecha.getMonth() + 1).padStart(2, '0'),
    String(fecha.getDate()).padStart(2, '0')
  ].join('')
  const base = `${slugify(nombre)}-${stamp}`
  if (!yaExiste(`${base}.qcow2`)) return `${base}.qcow2`
  for (let n = 2; n < 100; n++) {
    if (!yaExiste(`${base}-${n}.qcow2`)) return `${base}-${n}.qcow2`
  }
  throw new Error(`No se pudo encontrar un nombre libre para "${base}"`)
}

/** Mismo guard que `templates.resolveImagePath`: nunca salir del directorio de plantillas. */
function assertDentroDePlantillas (filePath) {
  const root = path.resolve(config.infra.templatesPath)
  const resolved = path.resolve(filePath)
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    throw new Error(`${filePath} queda fuera de ${root}: operacion rechazada`)
  }
  return resolved
}

// --------------------------------------------------------------------------
// Progreso de qemu-img (puro)
// --------------------------------------------------------------------------

/**
 * `qemu-img convert -p` escribe `    (35.71/100%)` repetido y separado por `\r`.
 * Se toma el ULTIMO del bloque: entre dos lecturas del stream puede haber
 * llegado media docena y el que vale es el mas nuevo.
 */
function parsearProgreso (chunk) {
  const encontrados = [...String(chunk).matchAll(/\(\s*([\d.]+)\/100%\)/g)]
  if (!encontrados.length) return null
  return Number(encontrados[encontrados.length - 1][1])
}

// --------------------------------------------------------------------------
// Preflight (con E/S)
// --------------------------------------------------------------------------

/** Las fases que compiten por el disco del host. `instalando` NO esta: ver abajo. */
const ESTADOS_OCUPADOS = ['preparando', 'convirtiendo', 'sellando', 'publicando']

/**
 * True si hay algun armado sin terminar.
 *
 * `instalando` queda AFUERA por defecto, y es la diferencia que importa: en esa
 * fase Windows se esta instalando adentro de su VM y el disco del host casi no
 * se toca, asi que bloquear las publicaciones durante los cuarenta minutos que
 * dura seria prohibir por precaucion algo que no compite con nada. Lo que si
 * compite es `qemu-img convert`, y esas son las otras fases.
 *
 * `incluirInstalando` lo usa el lanzador de builds, que tiene un motivo
 * distinto para negarse: dos VMs de armado a la vez son 16 vCPU y 16 GB.
 */
async function hayPublicacionActiva ({ exceptoId = null, incluirInstalando = false } = {}) {
  const enCurso = incluirInstalando ? ESTADOS_OCUPADOS.concat('instalando') : ESTADOS_OCUPADOS
  const q = db('template_builds').whereIn('state', enCurso)
  if (exceptoId) q.whereNot({ id: exceptoId })
  return Boolean(await q.first())
}

/**
 * Rol del dueño de la VM.
 *
 * Se consulta aca y no se suma a `VM_COLUMNS` en la ruta: lo necesita esta sola
 * pregunta, y agregarlo al `baseQuery` de VMs pondria un JOIN mas en TODOS los
 * listados para un dato que ninguno muestra.
 */
async function rolDelDueno (ownerUserId) {
  const fila = await db('users')
    .join('roles', 'roles.id', 'users.role_id')
    .where('users.id', ownerUserId)
    .first('roles.slug as slug')
  return fila?.slug || null
}

async function preflight (vm) {
  const diskPath = diskImage.vmDiskPath(vm.name)
  const estado = await libvirtDomain.domainState(vm.name).catch(() => null)

  // La inspeccion es lo unico caro (levanta el appliance de libguestfs): se hace
  // una vez y de ahi sale casi todo lo que el formulario necesita.
  const [inspeccion, tamanoVirtualGb, asignado, libre, backing, otraActiva, rolDueno] = await Promise.all([
    // Activa, no `running`: libguestfs sobre el disco de una VM viva lee un
    // sistema de archivos que se esta escribiendo. Ver `libvirtDomain.estaActivo`.
    libvirtDomain.estaActivo(estado) ? Promise.resolve(null) : osInspect.inspect(vm.name, { conAplicaciones: true }),
    diskImage.diskSizeGb(diskPath).catch(() => null),
    tamanoAsignado(diskPath),
    espacioLibre(config.infra.templatesPath),
    tieneBackingFile(diskPath),
    hayPublicacionActiva(),
    rolDelDueno(vm.owner_user_id)
  ])

  // Cuando el inspector no encontro nada y el disco se pudo mirar, se prueba el
  // camino sin registro antes de dar la imagen por vacia. Ver `windowsSinRegistro`.
  const aCiegas = (!inspeccion && !libvirtDomain.estaActivo(estado))
    ? await windowsSinRegistro(diskPath)
    : null

  const [sysprep, marcas] = inspeccion?.family === 'windows'
    ? await Promise.all([sysprepHecho(diskPath), directoriosDeWindows(diskPath).then(marcasSegunDirectorios)])
    : aCiegas
      ? [aCiegas.sysprepHecho, aCiegas.marcas]
      : [null, inspeccion ? marcasDeLinux(inspeccion.aplicaciones) : null]

  const veredicto = decidirPreflight({
    rolDelDueno: rolDueno,
    estado,
    operacionEnCurso: ['provisioning', 'deleting'].includes(vm.last_known_state),
    otraPublicacionActiva: otraActiva,
    espacioLibre: libre,
    tamanoAsignado: asignado,
    tamanoVirtualGb,
    memoryMb: vm.memory_mb,
    vmName: vm.name,
    seInspecciono: !libvirtDomain.estaActivo(estado),
    inspeccion,
    marcas,
    sysprepHecho: sysprep,
    tieneBackingFile: backing,
    windowsSinRegistro: Boolean(aCiegas)
  })

  return {
    ...veredicto,
    disco: {
      virtual_gb: tamanoVirtualGb,
      asignado_bytes: asignado,
      tiene_backing_file: backing
    },
    espacio: {
      libre_bytes: libre,
      alcanza: libre == null || asignado == null ? null : libre >= asignado
    }
  }
}

// --------------------------------------------------------------------------
// Publicacion
// --------------------------------------------------------------------------

/**
 * Operaciones de sellado, explicitas y no `defaults`.
 *
 * `defaults` cambia de contenido entre versiones de libguestfs, asi que lo que
 * se le borra a una plantilla dependeria de cuando se publico. Con la lista
 * escrita, esta escrito tambien el porque de cada una:
 *
 *   - `machine-id`: si no, todos los clones comparten identidad y systemd y el
 *     cliente de DHCP se confunden entre si.
 *   - `ssh-hostkeys`: clones con la misma clave de host es un MITM regalado
 *     entre inquilinos distintos.
 *   - `package-manager-cache`: no es higiene, es tamaño. Son cientos de MB que
 *     se copian a cada backing file y no le sirven a nadie.
 *   - el resto borra el rastro de quien armo la imagen, que no tiene por que
 *     viajar a los clientes.
 *
 * TODAS TIENEN QUE EXISTIR EN `virt-sysprep --list-operations`. No es una
 * advertencia teorica: la lista llevaba `cloud-init`, que **no es una operacion
 * de virt-sysprep** en esta version, y eso hacia fallar el sellado ENTERO -- o
 * sea, la publicacion de cualquier plantilla Linux. Se descubrio el 2026-08-21
 * al republicar las tres imagenes cloud del catalogo, y por eso ahora hay un
 * test que compara esta lista contra la herramienta de verdad.
 */
const OPERACIONES_SELLADO = [
  'machine-id',
  'ssh-hostkeys',
  'ssh-userdir',
  'logfiles',
  'bash-history',
  'tmp-files',
  'utmp',
  'net-hostname',
  'udev-persistent-net',
  'dhcp-client-state',
  'crash-data',
  'package-manager-cache'
].join(',')

/**
 * Lo que hay que BORRAR ademas, y que ninguna operacion cubre.
 *
 * `/var/lib/cloud` es el estado de cloud-init, y borrarlo es LO MAS IMPORTANTE
 * de todo el sellado: si queda, cloud-init cree que ya corrio y los clones
 * arrancan sin contraseña y sin red. Es exactamente el sintoma que hace pensar
 * que "la plantilla no anda".
 *
 * Va por `--delete` y no como operacion porque `virt-sysprep` no trae una para
 * esto -- ver arriba.
 */
const RUTAS_A_BORRAR = ['/var/lib/cloud']

async function marcar (buildId, campos) {
  await db('template_builds').where({ id: buildId }).update(campos)
}

/** `qemu-img convert` con el progreso volcado a la fila del build. */
function convertir (origen, destino, onProgreso) {
  return new Promise((resolve, reject) => {
    const hijo = spawn('qemu-img', ['convert', '-p', '-O', 'qcow2', origen, destino])
    let stderr = ''
    hijo.stdout.on('data', (d) => {
      const pct = parsearProgreso(d)
      if (pct != null) onProgreso(pct)
    })
    hijo.stderr.on('data', (d) => { stderr += d })
    hijo.on('error', reject)
    hijo.on('close', (code) => {
      if (code === 0) return resolve()
      reject(new Error(`qemu-img convert terminó con código ${code}: ${stderr.trim() || 'sin detalle'}`))
    })
  })
}

/**
 * El trabajo, en segundo plano. No lanza: todo fallo termina en la fila con
 * `state = 'error'`, que es lo unico que la pantalla puede mirar despues.
 *
 * @param {object} vm fila de `vms`
 * @param {object} opciones lo que pidio el formulario
 * @param {number} buildId fila de `template_builds` ya creada
 */
async function publish (vm, opciones, buildId) {
  const origen = diskImage.vmDiskPath(vm.name)
  let temporal = null

  try {
    await marcar(buildId, { state: 'preparando', percent: 0, detail: 'Resolviendo el destino' })

    await fs.mkdir(config.infra.templatesPath, { recursive: true })
    const existentes = new Set(await fs.readdir(config.infra.templatesPath).catch(() => []))
    const archivo = nombreDeArchivo(opciones.name, new Date(), (f) => existentes.has(f))
    const destino = assertDentroDePlantillas(path.join(config.infra.templatesPath, archivo))
    temporal = `${destino}.parcial`

    // Un intento anterior cortado pudo dejar un `.parcial` con el mismo nombre.
    await fs.unlink(temporal).catch(() => {})

    await marcar(buildId, { state: 'convirtiendo', percent: 0, detail: 'Copiando el disco y aplanando la cadena' })
    // Se redondea hacia abajo y se topea en 99: la barra no puede decir 100
    // mientras todavia falta sellar y publicar.
    await convertir(origen, temporal, (pct) => {
      marcar(buildId, { percent: Math.min(99, Math.floor(pct)) }).catch(() => {})
    })

    // En Windows `virt-sysprep` NO generaliza -- eso lo hace el `sysprep` de
    // adentro, y el preflight ya aviso si no corrio--, asi que correrlo seria
    // gastar minutos en operaciones que no aplican a ese sistema de archivos.
    if (opciones.os_family !== 'windows') {
      await marcar(buildId, { state: 'sellando', percent: 99, detail: 'Borrando identidad, claves y rastros' })
      await exec('virt-sysprep', [
        '-a', temporal,
        '--operations', OPERACIONES_SELLADO,
        ...RUTAS_A_BORRAR.flatMap((ruta) => ['--delete', ruta])
      ], { timeout: 30 * 60_000, maxBuffer: 8 * 1024 * 1024 })
    }

    await marcar(buildId, { state: 'publicando', percent: 99, detail: 'Poniendo la imagen en su lugar' })
    // `rename` dentro del mismo filesystem es atomico: no existe ningun instante
    // en el que el catalogo apunte a un archivo a medio escribir. Mismo
    // razonamiento que `diskImage.promoteDisk`.
    await fs.rename(temporal, destino)
    temporal = null
    await fs.chmod(destino, 0o644)
    const { size } = await fs.stat(destino)

    const fila = {
      name: opciones.name,
      os_family: opciones.os_family,
      os_variant: opciones.os_variant || null,
      windows_branch: opciones.os_family === 'windows' ? (opciones.windows_branch || null) : null,
      image_path: destino,
      min_disk_gb: opciones.min_disk_gb,
      min_memory_mb: opciones.min_memory_mb,
      default_user: opciones.default_user || null,
      provisioner: opciones.provisioner,
      enabled: opciones.enabled !== false
    }

    let templateId = opciones.replace_template_id || null
    if (templateId) {
      await db('os_templates').where({ id: templateId }).update({ ...fila, updated_at: db.fn.now() })
    } else {
      const [nuevo] = await db('os_templates').insert(fila)
      templateId = nuevo
    }

    await marcar(buildId, {
      state: 'listo',
      percent: 100,
      detail: 'La plantilla está publicada',
      template_id: templateId,
      image_path: destino,
      size_bytes: size,
      finished_at: db.fn.now()
    })
  } catch (err) {
    if (temporal) await fs.unlink(temporal).catch(() => {})
    await marcar(buildId, {
      state: 'error',
      detail: null,
      error: err.message,
      finished_at: db.fn.now()
    }).catch(() => {})
    console.error(`[plantilla] publicación ${buildId} falló -- ${err.message}`)
  } finally {
    // Pase lo que pase, la VM origen tiene que salir de `provisioning`: si no,
    // queda con todas sus acciones bloqueadas por `assertSinOperacionEnCurso`.
    await db('vms').where({ id: vm.id }).update({
      last_known_state: 'shut off', updated_at: db.fn.now()
    }).catch(() => {})
  }
}

module.exports = {
  preflight,
  rolDelDueno,
  ESTADOS_OCUPADOS,
  publish,
  hayPublicacionActiva,
  // Exportadas para poder probarlas sin host:
  decidirPreflight,
  provisionadorSegun,
  marcasDeLinux,
  marcasSegunDirectorios,
  nombreDeArchivo,
  slugify,
  parsearProgreso,
  assertDentroDePlantillas,
  OPERACIONES_SELLADO,
  RUTAS_A_BORRAR
}
