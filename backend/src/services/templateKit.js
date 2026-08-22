'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')

const config = require('../config')
const { ApiError } = require('../utils/errors')

const exec = promisify(execFile)

/**
 * El kit de aprovisionamiento: lo que hay que meterle a una VM instalada a mano
 * para que sirva como plantilla.
 *
 * ------------------------------------------------------------------------
 * POR QUE EXISTE
 * ------------------------------------------------------------------------
 *
 * Una VM instalada desde un DVD -- que es el UNICO camino para Windows 7, 8.1 y
 * cualquier sistema sin imagen cloud-- no trae nada de lo que el panel necesita.
 * Publicarla asi produce una plantilla que arranca y no hace nada mas: sin IP,
 * sin contraseña y sin agente, porque el seed `cidata` que el panel genera en
 * cada alta (`services/cloudInit.js`) no tiene quien lo lea adentro del huesped.
 *
 * Conviene tener presente que son DOS cosas distintas y que solo una es esta:
 *
 *   - Instalacion desatendida (`autounattend.xml`): que Windows se instale sin
 *     que nadie apriete Siguiente. Es comodidad, una vez por plantilla.
 *   - Aprovisionamiento del clon: que CADA VM nueva reciba IP, gateway, MTU y
 *     contraseña. Es lo unico que hace que una plantilla sirva, y es esto.
 *
 * ------------------------------------------------------------------------
 * NO SE DISPARA SOLO, A PROPOSITO
 * ------------------------------------------------------------------------
 *
 * El kit se monta como CD y despues alguien corre un comando adentro. Podria
 * intentarse por el guest agent, pero el agente es justamente una de las cosas
 * que el kit INSTALA: en la VM donde hace falta, no esta. Y en la rama cliente
 * de Windows ya esta comprobado que ni `FirstLogonCommands` ni
 * `SetupComplete.cmd` son confiables (ver `templates/README.md`), asi que el
 * disparo a mano no es un atajo sino el mecanismo que funciona.
 *
 * Para que "a mano" no signifique tipear una ruta larga sobre la consola desde el
 * telefono, esta `vmTyping`: el panel manda el comando por `send-key`.
 *
 * ------------------------------------------------------------------------
 * LOS DOS TERMINAN APAGANDO LA VM
 * ------------------------------------------------------------------------
 *
 * `setup.ps1` cierra con `sysprep /generalize /shutdown` y el `setup.sh` de
 * Linux cierra con `poweroff`. Es deliberado que sea igual en las dos familias:
 * el apagado ES la señal de que el kit termino, la misma que el build
 * desatendido usa hoy, y asi la pantalla tiene UNA sola cosa que esperar.
 */

/** Donde vive el payload versionado del repo (`templates/payload`). */
const PAYLOAD_DIR = process.env.VPSCP_PAYLOAD_DIR ||
  path.resolve(__dirname, '../../../templates/payload')

/**
 * Archivos del payload de Windows. Sin estos el kit no tiene sentido: son el
 * script y el provisionador que el clon va a necesitar para recibir su IP y su
 * contrasena.
 */
const PAYLOAD_WINDOWS = [
  'setup.ps1',
  'SetupComplete.cmd',
  'cloudbase-init.conf',
  'cloudbase-init-unattend.conf',
  'CloudbaseInitSetup_x64.msi'
]

/**
 * Lo que viaja SI ESTA. El agente de escritorio de SPICE hace que la pantalla
 * del huesped siga el tamano de la ventana de la consola, y eso es una comodidad
 * y no un requisito: sin el la plantilla sirve igual, solo que con resolucion
 * fija. Frenar el armado entero por esto seria desproporcionado -- y ademas
 * `setup.ps1` ya avisa adentro cuando no lo encuentra, y el preflight de
 * publicacion lo vuelve a avisar antes de que la plantilla salga al catalogo.
 */
const PAYLOAD_WINDOWS_OPCIONAL = ['spice-guest-tools.exe']

/**
 * El kit de Linux. Se genera aca y no vive en `templates/payload/` porque hasta
 * ahora no existia: el payload versionado es todo de Windows, ya que las
 * imagenes cloud de Linux traen cloud-init puesto de fabrica. El que lo necesita
 * es justamente el caso nuevo -- un Debian o un Mint instalado desde el DVD.
 *
 * Las tres cosas que hace, y por que cada una:
 *
 *   1. `cloud-init` + `qemu-guest-agent` + `spice-vdagent`. El primero consume
 *      el seed `cidata`; el segundo es el unico canal por el que el panel mira
 *      adentro del huesped (`provisioningStatus.js`) y por el que reconcilia la
 *      red; el tercero es el que recibe los pedidos de cambio de resolucion de
 *      la consola. Sin el, la consola anda y suena pero el escritorio se queda
 *      del tamano con el que arranco.
 *   2. Datasource NoCloud EXPLICITO. Sin fijarlo, cloud-init sale a buscar
 *      datasources por la red en cada arranque y tarda minutos en rendirse antes
 *      de leer el CD que tiene al lado.
 *   3. `console=ttyS0` en la linea del kernel. Es lo que hace funcionar la
 *      consola de texto del panel; sin esto la pestaña «Terminal del panel»
 *      conecta y muestra una pantalla en blanco para siempre.
 */
const SETUP_SH = `#!/bin/sh
# ============================================================================
#  VPSCP - Kit de aprovisionamiento para una plantilla Linux armada a mano.
#  Deja adentro lo que el panel necesita: cloud-init (para recibir IP y clave),
#  el agente de QEMU (para que el panel pueda mirar adentro) y el agente de
#  SPICE (para que la pantalla siga el tamano de la ventana).
#  Corre UNA vez, adentro de la VM que se esta convirtiendo en plantilla.
#  Termina apagando la maquina: ese apagado es la señal para el panel.
# ============================================================================
set -eu

log() { echo "[vpscp] $*"; }

if [ "$(id -u)" -ne 0 ]; then
  echo "Hay que correrlo como root: sudo sh setup.sh" >&2
  exit 1
fi

log 'instalando cloud-init, qemu-guest-agent y spice-vdagent...'
if command -v apt-get >/dev/null 2>&1; then
  export DEBIAN_FRONTEND=noninteractive
  apt-get update
  apt-get install -y cloud-init qemu-guest-agent spice-vdagent
elif command -v dnf >/dev/null 2>&1; then
  dnf install -y cloud-init qemu-guest-agent spice-vdagent
elif command -v yum >/dev/null 2>&1; then
  yum install -y cloud-init qemu-guest-agent spice-vdagent
else
  echo 'No reconozco el gestor de paquetes de este sistema' >&2
  exit 1
fi

log 'fijando el datasource NoCloud...'
mkdir -p /etc/cloud/cloud.cfg.d
cat > /etc/cloud/cloud.cfg.d/99_vpscp.cfg <<'CFG'
# El panel entrega la configuracion en un CD con etiqueta \`cidata\`. Declararlo
# evita que cloud-init salga a buscar datasources por la red en cada arranque.
datasource_list: [ NoCloud, None ]
CFG

log 'habilitando la consola serie...'
if [ -f /etc/default/grub ]; then
  if ! grep -q 'console=ttyS0' /etc/default/grub; then
    sed -i 's/^GRUB_CMDLINE_LINUX="\\(.*\\)"/GRUB_CMDLINE_LINUX="\\1 console=tty0 console=ttyS0,115200n8"/' /etc/default/grub
  fi
  grep -q '^GRUB_TERMINAL=' /etc/default/grub || echo 'GRUB_TERMINAL="console serial"' >> /etc/default/grub
  if command -v update-grub >/dev/null 2>&1; then update-grub
  elif command -v grub2-mkconfig >/dev/null 2>&1; then grub2-mkconfig -o /boot/grub2/grub.cfg
  fi
fi

systemctl enable qemu-guest-agent 2>/dev/null || true
systemctl enable cloud-init 2>/dev/null || true
# El de SPICE corre en la SESION grafica, no como servicio del sistema: el
# paquete deja el .desktop de autoarranque y el spice-vdagentd por socket.
# Habilitarlo igual no molesta y cubre las distros que lo traen como servicio.
systemctl enable spice-vdagentd 2>/dev/null || true

# Borra el estado de esta corrida para que en el CLON cloud-init vuelva a
# arrancar de cero. El sellado con virt-sysprep lo repite del lado del panel;
# aca se hace igual porque es barato y porque deja la imagen consistente aunque
# alguien publique este disco por otra via.
log 'limpiando el estado de cloud-init...'
cloud-init clean --logs 2>/dev/null || rm -rf /var/lib/cloud/*

log 'listo: apagando. El panel toma este apagado como señal de que termino.'
sync
poweroff
`

/** El comando que hay que correr adentro, por familia. */
/** El comando de Windows, en una sola linea porque asi se teclea. */
const COMANDO_WINDOWS = 'powershell -ExecutionPolicy Bypass -Command \"$s=Get-PSDrive -PSProvider FileSystem|%{Join-Path $_.Root \'payload\\setup.ps1\'}|?{Test-Path $_}|select -First 1; if($s){& $s}else{Write-Host \'No se encontro el CD del kit\'}\"'

/**
 * El comando que hay que correr ADENTRO del huesped.
 *
 * ------------------------------------------------------------------------
 * LA LETRA DE UNIDAD NO SE PUEDE SUPONER
 * ------------------------------------------------------------------------
 *
 * Decia `D:\\payload\\setup.ps1`, y `D:` es solo la letra que le toca al kit
 * cuando no hay ningun otro medio montado. Con un ISO de instalacion puesto, o
 * el de virtio, o los dos, el kit se corre a `E:` o a `F:` --- las letras las
 * reparte Windows por el orden en que enumera los cdrom, y ese orden depende de
 * lo que el usuario tenga montado en ese momento ---. El comando fallaba con
 * «no se encuentra la ruta», que no se parece en nada a la causa.
 *
 * Es el mismo criterio que `setup.ps1` ya usa PARA SI MISMO cuando busca los
 * otros medios: por marcador, nunca por letra. Faltaba aplicarselo al comando
 * que lo lanza.
 *
 * Busca el CD que tenga `payload\\setup.ps1` y lo corre de ahi. Si no encuentra
 * ninguno lo dice, en vez de dejar un error de PowerShell sobre una ruta vacia.
 *
 * Todos los caracteres que usa estan en la tabla de `vmTyping`: el panel lo
 * teclea por `send-key`, y un simbolo que no este ahi llega mal escrito.
 */
function comandoDe (osFamily) {
  return osFamily === 'windows'
    ? COMANDO_WINDOWS
    : 'sudo sh /media/cdrom/setup.sh'
}

/** Ruta del ISO del kit de una VM. Al lado de los seeds: es un medio generado igual que ellos. */
function kitIsoPathFor (vmName) {
  return path.join(config.infra.seedIsoPath, `${vmName}-kit.iso`)
}

/**
 * Arma el ISO del kit para una VM y devuelve su ruta.
 *
 * La etiqueta y el marcador `payload/VPSCP_PAYLOAD` reproducen lo que
 * `make-unattend.sh` ya deja en su ISO de respuestas, porque `setup.ps1` ubica
 * los medios POR MARCADOR y no por letra de unidad: las letras bailan segun el
 * orden en que Windows monto los cdrom.
 *
 * Con `autounattendXml` el mismo medio lleva ADEMAS el answer file en la raiz, y
 * pasa a ser el ISO de respuestas de una instalacion desatendida. Es un solo
 * armado y no dos porque el ISO de respuestas es literalmente el kit mas un
 * archivo: partirlo en dos funciones dejaria dos copias de la lista del payload
 * para mantener en sincro.
 */
async function buildKitIso (vmName, osFamily, { autounattendXml = null } = {}) {
  await fs.mkdir(config.infra.seedIsoPath, { recursive: true })
  const destPath = kitIsoPathFor(vmName)
  const stage = await fs.mkdtemp(path.join(require('node:os').tmpdir(), 'vpscp-kit-'))

  try {
    if (osFamily === 'windows') {
      const payloadDir = path.join(stage, 'payload')
      await fs.mkdir(payloadDir, { recursive: true })
      for (const archivo of PAYLOAD_WINDOWS) {
        const origen = path.join(PAYLOAD_DIR, archivo)
        await fs.copyFile(origen, path.join(payloadDir, archivo)).catch(() => {
          // El MSI de cloudbase-init pesa 62 MB y por eso NO esta versionado: lo
          // baja `templates/fetch-payload.sh`. Sin el, el kit se arma igual pero
          // la plantilla sale sin provisionador, que es el problema que el kit
          // venia a resolver. Mejor frenar aca con el remedio escrito.
          throw ApiError.badRequest(
            `Falta ${archivo} en ${PAYLOAD_DIR}. Corré \`sudo ./templates/fetch-payload.sh\` en el host y volvé a intentar.`
          )
        })
      }
      for (const archivo of PAYLOAD_WINDOWS_OPCIONAL) {
        await fs.copyFile(path.join(PAYLOAD_DIR, archivo), path.join(payloadDir, archivo))
          .catch(() => console.warn(`[plantilla] falta ${archivo} en ${PAYLOAD_DIR}: la plantilla va a salir sin escalado de pantalla. Corré \`sudo ./templates/fetch-payload.sh\`.`))
      }

      await fs.writeFile(path.join(payloadDir, 'VPSCP_PAYLOAD'), '')

      if (autounattendXml) {
        // Windows Setup busca `autounattend.xml` en la RAIZ de cualquier medio
        // extraible, asi que va suelto y no adentro de `payload/`.
        const destino = path.join(stage, 'autounattend.xml')
        await fs.writeFile(destino, autounattendXml)
        // Validar ANTES de empaquetar. Windows Setup rechaza un answer file mal
        // formado EN SILENCIO -- se queda esperando en la primera pantalla-- y
        // para enterarse hay que arrancar la VM y mirarla por la consola media hora
        // despues. Es la misma comprobacion que hace `make-unattend.sh`.
        await exec('xmllint', ['--noout', destino]).catch((err) => {
          throw new Error(`El answer file generado no es XML valido: ${String(err.stderr || err.message).trim()}`)
        })
      }
    } else {
      await fs.writeFile(path.join(stage, 'setup.sh'), SETUP_SH, { mode: 0o755 })
    }

    const etiqueta = autounattendXml ? 'VPSCPUNATT' : 'VPSCPKIT'
    await exec('genisoimage', ['-quiet', '-J', '-r', '-V', etiqueta, '-o', destPath, stage])
    return destPath
  } finally {
    await fs.rm(stage, { recursive: true, force: true })
  }
}

async function deleteKitIso (kitPath) {
  if (!kitPath) return
  await fs.unlink(kitPath).catch((err) => {
    if (err.code !== 'ENOENT') throw err
  })
}

module.exports = { buildKitIso, deleteKitIso, kitIsoPathFor, comandoDe, PAYLOAD_DIR, PAYLOAD_WINDOWS_OPCIONAL, SETUP_SH }
