'use strict'

/**
 * Inyeccion offline de las credenciales en el disco de un clon Windows, ANTES de
 * su primer arranque.
 *
 * ---------------------------------------------------------------------------
 * Por que existe: sacar la credencial del camino critico de cloudbase-init
 * ---------------------------------------------------------------------------
 *
 * Hasta ahora la contrasena que el panel le muestra al usuario dependia de que
 * el `UserDataPlugin` de cloudbase-init corriera adentro del huesped en el
 * momento justo. Ese plugin demostro no ser confiable: se lo vio terminar en 1
 * segundo, con codigo 0, sin ninguna salida, sin llegar a abrir su transcript, y
 * marcarse como "ya ejecutado" para no reintentar nunca. Cuando eso pasa, la
 * contrasena que el panel mostro NUNCA existio en el huesped.
 *
 * Y no hay un segundo camino que salve: el `SetUserPasswordPlugin` de
 * cloudbase-init NO aplica la contrasena del panel. `NoCloudConfigDriveService`
 * no implementa `get_admin_password`, asi que el plugin cae a `shared_data`, que
 * solo se llena cuando `CreateUserPlugin` CREO el usuario -- y `Administrator` ya
 * existe, con lo cual se le pone una `generate_random_password()` que no conoce
 * nadie. O sea que sin el user-data, la VM queda con una contrasena aleatoria.
 *
 * Aca el host escribe directo en el qcow2 del clon con libguestfs. No depende de
 * que nada corra a tiempo adentro: cuando la VM arranca, la instruccion ya esta.
 *
 * ---------------------------------------------------------------------------
 * Por que `SetupComplete.cmd` y no otra cosa
 * ---------------------------------------------------------------------------
 *
 * El problema no es solo poner la contrasena: es que en los SKU CLIENTE de
 * Windows -- Windows 10 LTSC entre ellos-- la cuenta `Administrator` integrada
 * llega DESHABILITADA, y la apaga `capisp.dll::DisableAdministratorIfApplicable`
 * en el pase `specialize` del primer arranque de CADA clon. Cualquier arreglo
 * que corra antes de ese momento lo pisa `capisp` cuarenta segundos despues.
 *
 * Eso descarta las alternativas que parecian razonables:
 *
 *   - Flipear el bit ACCOUNTDISABLE del SAM offline: lo revierte el `specialize`.
 *   - Un servicio inyectado por registro con `Start=2`: arranca en el boot 1,
 *     ANTES de `capisp`, y ademas el SCM lo mata a los 30 s por no responder al
 *     control handler.
 *   - `RunOnce`: corre en el primer logon interactivo de un administrador, que
 *     es exactamente lo que no se puede hacer si no se tiene la contrasena.
 *   - Los `LocalScripts` de cloudbase-init: no son un canal independiente, son
 *     el MISMO servicio, la misma pasada y el mismo marcado de "ya ejecutado"
 *     que el `UserDataPlugin` que falla.
 *
 * `C:\Windows\Setup\Scripts\SetupComplete.cmd` es el unico hook que corre
 * garantizadamente DESPUES del `specialize`, como SYSTEM, antes de cualquier
 * inicio de sesion y antes de que RDP escuche.
 *
 * Verificado el 2026-08-09 contra un clon real de la plantilla LTSC: la
 * plantilla trae la cuenta deshabilitada, el `specialize` del clon la volvio a
 * deshabilitar (`capisp.dll::DisableAdministratorIfApplicable disabled the admin
 * account` en `C:\Windows\Panther\setupact.log`), y aun asi la VM termino con
 * `Get-LocalUser Administrator` en `Enabled = True` -- sin seed ISO adjunto, o
 * sea sin cloudbase-init de por medio. Corre incluso con los `SkipMachineOOBE` /
 * `SkipUserOOBE` que la plantilla trae en su `conf\Unattend.xml`.
 *
 * NO sirve para una VM ya instalada: ahi el motor de setup no vuelve a correr
 * nunca. Para resetear la contrasena de una VM existente el camino es el guest
 * agent (`windowsCredentials`).
 *
 * ---------------------------------------------------------------------------
 * La contrasena, y donde NO puede aparecer
 * ---------------------------------------------------------------------------
 *
 * Los archivos se arman en un temporal 0700 del host y se suben con `upload`.
 * NUNCA se pasa el contenido como argumento de `guestfish`: quedaria visible en
 * `ps` para cualquier proceso del host. Los comandos van por stdin.
 *
 * El .ps1 con la contrasena vive dentro del disco de la VM del propio dueno,
 * toda su vida transcurre antes del primer login, y se borra a si mismo apenas
 * termina. No es una clase de exposicion nueva: la contrasena ya viaja en claro
 * en el seed ISO de `/var/lib/libvirt/images/seeds/`.
 */

const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')

/**
 * Corre `guestfish` pasandole los comandos por STDIN.
 *
 * `spawn` y no `promisify(execFile)`: la version asincrona de `execFile` NO
 * tiene opcion `input` -- esa es de `execFileSync`-- y pasarsela igual no da
 * error, simplemente se ignora. `guestfish` se queda esperando un stdin que
 * nunca llega y el unico sintoma es que agota el plazo entero. Pasa una vez.
 */
function guestfish (args, entrada, { timeoutMs }) {
  return new Promise((resolve, reject) => {
    const hijo = spawn('guestfish', args, {
      // `direct` explicito: bajo systemd el backend de libguestfs puede no
      // resolverse solo, y el fallback es mucho mas lento.
      env: { ...process.env, LIBGUESTFS_BACKEND: 'direct' },
      stdio: ['pipe', 'pipe', 'pipe']
    })

    let salida = ''
    let error = ''
    hijo.stdout.on('data', (d) => { salida += d })
    hijo.stderr.on('data', (d) => { error += d })

    const plazo = setTimeout(() => {
      hijo.kill('SIGKILL')
      reject(new Error(`guestfish no termino en ${Math.round(timeoutMs / 1000)} s`))
    }, timeoutMs)

    hijo.on('error', (err) => { clearTimeout(plazo); reject(err) })
    hijo.on('close', (code) => {
      clearTimeout(plazo)
      if (code === 0) return resolve({ salida, error })
      reject(new Error(error.trim() || salida.trim() || `guestfish salio con codigo ${code}`))
    })

    hijo.stdin.end(entrada)
  })
}

/**
 * Los argumentos de montaje de la particion de Windows, buscada a mano.
 *
 * Se mira `/Windows/System32/config` y no `/Windows` a secas: ni `Windows.old`
 * ni un disco de datos con una carpeta asi llamada tienen la del registro.
 */
async function montajeDeWindows (donde) {
  const { salida } = await guestfish(donde, 'run\nlist-filesystems\n', { timeoutMs: TIMEOUT_MS })
  const candidatas = salida.split('\n')
    .map((l) => l.split(':'))
    .filter(([, tipo]) => (tipo || '').trim() === 'ntfs')
    .map(([dev]) => dev.trim())
    .filter(Boolean)

  for (const dev of candidatas) {
    const hay = await guestfish([...donde, '-m', `${dev}:/`], 'is-dir /Windows/System32/config\n',
      { timeoutMs: TIMEOUT_MS }).then(({ salida: s }) => s.trim() === 'true').catch(() => false)
    if (hay) return ['-m', `${dev}:/`]
  }
  throw new Error('no se encontró la partición de Windows en el disco')
}

/**
 * Plazo del `guestfish`. Medido en este host contra un clon de la plantilla
 * LTSC (qcow2 de 40 GiB con backing file): 1,7 s de punta a punta, arranque del
 * appliance incluido. El tamano de la imagen no influye -- libguestfs hace I/O
 * aleatorio, no la recorre. 60 s es un techo generoso para que un host cargado
 * no falle, y sigue MUY lejos del corte de 100 s de Cloudflare.
 */
const TIMEOUT_MS = 60_000

const SCRIPTS_DIR = '/Windows/Setup/Scripts'

/** CRLF: lo lee `cmd.exe`, que con LF solo se come la ultima linea. */
function cmdWrapper () {
  return [
    '@echo off',
    'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%SystemRoot%\\Setup\\Scripts\\vpscp-firstboot.ps1" >> "%SystemRoot%\\Temp\\vpscp-firstboot.log" 2>&1',
    'exit /b 0',
    ''
  ].join('\r\n')
}

/**
 * El payload. Se autoborra al final: sin eso quedaria en el disco del cliente
 * una contrasena en claro para siempre.
 *
 * `net user /active:yes` es lo que limpia el bit ACCOUNTDISABLE que puso
 * `capisp`, y lo hace desde adentro -- sin tocar el SAM a mano.
 */
function firstBootScript ({ adminUser, password }) {
  return [
    '$ErrorActionPreference = \'Continue\'',
    `$u = '${adminUser}'`,
    `$p = '${password}'`,
    '',
    'net user $u $p',
    'net user $u /active:yes',
    'Set-LocalUser -Name $u -PasswordNeverExpires $true -ErrorAction SilentlyContinue',
    '',
    '# RDP habilitado: la plantilla ya lo deja asi, esto es defensa en fondo por si',
    '# una imagen futura no lo trae.',
    'Set-ItemProperty \'HKLM:\\System\\CurrentControlSet\\Control\\Terminal Server\' -Name fDenyTSConnections -Value 0 -ErrorAction SilentlyContinue',
    'Enable-NetFirewallRule -DisplayGroup \'Remote Desktop\' -ErrorAction SilentlyContinue',
    '',
    '# Marca para el panel: permite verificar que esto corrio SIN volver a mandar',
    '# la contrasena por ningun lado.',
    'New-Item -Path \'HKLM:\\SOFTWARE\\VPSCP\' -Force | Out-Null',
    'Set-ItemProperty \'HKLM:\\SOFTWARE\\VPSCP\' -Name \'FirstBootCreds\' -Value ([int](Get-LocalUser -Name $u).Enabled) -ErrorAction SilentlyContinue',
    '',
    '# Se borra a si mismo: la contrasena en claro no puede sobrevivir al arranque.',
    'Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue',
    ''
  ].join('\r\n')
}

/**
 * Escribe la credencial en el disco del clon.
 *
 * @param {string} diskPath qcow2 del clon. La VM tiene que estar APAGADA: si
 *   QEMU la tiene abierta, libguestfs no consigue el lock de escritura.
 * @returns {Promise<{ok:true}|{ok:false, detail:string}>} nunca lanza: el
 *   llamador es el alta, y un fallo de inyeccion no puede tumbar una VM que ya
 *   quedo creada y facturando. Queda el respaldo por guest agent.
 */
async function injectCredentials (diskPath, { adminUser, password }) {
  // 0700 y dentro del directorio privado del proceso: los dos archivos llevan
  // -- uno de ellos-- la contrasena en claro mientras existen.
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vpscp-firstboot-'))
  await fs.chmod(tmpDir, 0o700)

  const cmdPath = path.join(tmpDir, 'SetupComplete.cmd')
  const ps1Path = path.join(tmpDir, 'vpscp-firstboot.ps1')

  try {
    await fs.writeFile(cmdPath, cmdWrapper(), { mode: 0o600 })
    await fs.writeFile(ps1Path, firstBootScript({ adminUser, password }), { mode: 0o600 })

    // Los comandos van por STDIN. Pasarlos como argumentos dejaria la ruta -- y
    // en otra version, el contenido-- a la vista de cualquier `ps` del host.
    const guiones = [
      `mkdir-p ${SCRIPTS_DIR}`,
      `upload ${cmdPath} ${SCRIPTS_DIR}/SetupComplete.cmd`,
      `upload ${ps1Path} ${SCRIPTS_DIR}/vpscp-firstboot.ps1`,
      ''
    ].join('\n')

    const donde = ['--rw', '--format=qcow2', '-a', diskPath]
    try {
      await guestfish([...donde, '-i'], guiones, { timeoutMs: TIMEOUT_MS })
    } catch (err) {
      // El inspector se rinde con los Windows 11 recientes: no reporta un
      // sistema si no puede LEER SU REGISTRO, y libguestfs se niega a bajar una
      // colmena de mas de 100 MiB. El `SOFTWARE` de un 24H2 pasa ese numero solo
      // --- medido: 114.556.928 bytes ---, asi que `-i` falla con «no operating
      // system was found on this disk» sobre un disco perfectamente sano.
      //
      // Se reintenta montando a mano en vez de dar la inyeccion por perdida: sin
      // esto el clon arranca sin la contrasena puesta, que es justo lo que este
      // archivo existe para evitar.
      //
      // El reintento va en el `catch` y no antes: cuando `-i` anda --- todos los
      // Linux y los Windows con la colmena chica --- esto no cuesta nada.
      if (!/no operating system was found/i.test(err.message)) throw err
      await guestfish([...donde, ...await montajeDeWindows(donde)], guiones, { timeoutMs: TIMEOUT_MS })
    }

    return { ok: true }
  } catch (err) {
    return { ok: false, detail: err.message }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
  }
}

module.exports = { injectCredentials, cmdWrapper, firstBootScript }
