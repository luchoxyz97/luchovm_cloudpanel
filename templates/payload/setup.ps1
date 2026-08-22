# ============================================================================
#  VPSCP - Post-instalacion de la plantilla Windows (corre una sola vez,
#  disparado por FirstLogonCommands de autounattend.xml).
#
#  Deja la imagen lista para clonar: drivers virtio, qemu-guest-agent, el
#  agente de escritorio de SPICE (para que la pantalla siga el tamano de la
#  ventana de la consola), cloudbase-init apuntando al datasource NoCloud (el
#  mismo seed ISO que genera el panel para Linux), RDP habilitado, y sysprep
#  /generalize al final para que cada clon arranque como una maquina nueva.
# ============================================================================

$ErrorActionPreference = 'Stop'
$log = 'C:\vpscp-setup.log'
function Log($m) {
    $line = "[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $m
    Write-Host $line
    Add-Content -Path $log -Value $line
}

trap {
    Log "ERROR: $_"
    Log $_.ScriptStackTrace
    # No sysprepear una imagen a medio armar: dejar la VM encendida para poder
    # diagnosticar por la consola que fallo.
    Start-Sleep -Seconds 86400
}

# Guardia de reentrada. Hay DOS disparadores -- `SetupComplete.cmd` y
# `<FirstLogonCommands>` -- porque en la rama cliente de Windows el segundo no es
# confiable (ver payload/SetupComplete.cmd). Si los dos llegaran a correr, el
# segundo reinstalaria los MSI y volveria a lanzar sysprep sobre una imagen ya
# generalizada.
if (Test-Path $log) {
    # ${log} con llaves y no $log: en PowerShell, los dos puntos pegados a un
    # nombre de variable son el separador de AMBITO o de unidad --- $env:PATH,
    # $script:x, C: --- asi que "$log:" no parsea. Y no es un error en tiempo de
    # ejecucion: el parser rechaza el ARCHIVO ENTERO antes de correr una linea,
    # con «la referencia de variable no es valida».
    Write-Host "Ya hay un ${log}: la post-instalacion ya corrio o esta corriendo. Se sale."
    exit 0
}

Log '=== VPSCP: post-instalacion iniciada ==='

# --- Ubicar los medios por marcador, no por letra de unidad -----------------
# Las letras bailan segun el orden en que Windows monta los cdrom; buscar el
# archivo marcador es lo unico estable.
$payload = $null
$virtio  = $null
foreach ($d in (Get-PSDrive -PSProvider FileSystem)) {
    $root = $d.Root
    if (-not $payload -and (Test-Path (Join-Path $root 'payload\VPSCP_PAYLOAD'))) { $payload = Join-Path $root 'payload' }
    if (-not $virtio  -and (Test-Path (Join-Path $root 'virtio-win-gt-x64.msi')))  { $virtio  = $root }
}
if (-not $payload) { throw 'No se encontro el medio de payload (marcador VPSCP_PAYLOAD)' }
Log "payload = $payload"
Log "virtio  = $virtio"

# --- Drivers virtio + qemu-guest-agent --------------------------------------
if ($virtio) {
    $gt = Join-Path $virtio 'virtio-win-gt-x64.msi'
    Log 'Instalando virtio-win guest tools...'
    $p = Start-Process msiexec.exe -ArgumentList @('/i', "`"$gt`"", '/qn', '/norestart') -Wait -PassThru
    Log "  virtio-win-gt exit=$($p.ExitCode)"

    $ga = Join-Path $virtio 'guest-agent\qemu-ga-x86_64.msi'
    if (Test-Path $ga) {
        Log 'Instalando qemu-guest-agent...'
        $p = Start-Process msiexec.exe -ArgumentList @('/i', "`"$ga`"", '/qn', '/norestart') -Wait -PassThru
        Log "  qemu-ga exit=$($p.ExitCode)"
    }
} else {
    Log 'ADVERTENCIA: no se encontro el ISO de virtio-win'
}

# --- Agente de escritorio de SPICE -------------------------------------------
# Es lo que hace que la pantalla del huesped SIGA EL TAMANO de la ventana de la
# consola del panel: el cliente le pide la resolucion por el canal del agente
# (com.redhat.spice.0). Sin esto la consola funciona y suena igual, pero el
# escritorio se queda con la resolucion con la que arranco.
#
# No viene en el ISO de virtio -- que si trae los drivers qxl y qxldod --: lo
# baja templates/fetch-payload.sh y viaja en el payload.
#
# Instalarlo NO es obligatorio para que la plantilla sirva, asi que un fallo aca
# se anota y se sigue: cortar el build entero por el escalado seria perder
# cuarenta minutos de instalacion por una comodidad.
$spiceTools = Join-Path $payload 'spice-guest-tools.exe'
if (Test-Path $spiceTools) {
    Log 'Instalando las herramientas de escritorio de SPICE...'
    try {
        $p = Start-Process $spiceTools -ArgumentList @('/S') -Wait -PassThru
        Log "  spice-guest-tools exit=$($p.ExitCode)"
    } catch {
        Log "  ADVERTENCIA: fallo el instalador de SPICE: $_"
    }
} else {
    Log 'ADVERTENCIA: no esta spice-guest-tools.exe en el payload; corre templates/fetch-payload.sh'
}

# --- Cloudbase-Init ----------------------------------------------------------
# RUN_SERVICE_AS_LOCAL_SYSTEM=1 hace falta para que pueda configurar la red y
# crear usuarios. No se le pasa la opcion de sysprep del MSI: el sysprep lo
# corremos nosotros al final, con nuestro propio unattend.
$cbi = Join-Path $payload 'CloudbaseInitSetup_x64.msi'
Log 'Instalando cloudbase-init...'
$p = Start-Process msiexec.exe -ArgumentList @(
    '/i', "`"$cbi`"", '/qn', '/norestart',
    'RUN_SERVICE_AS_LOCAL_SYSTEM=1',
    '/l*v', 'C:\vpscp-cloudbase-init-msi.log'
) -Wait -PassThru
Log "  cloudbase-init exit=$($p.ExitCode)"
if ($p.ExitCode -ne 0) { throw "El MSI de cloudbase-init fallo con codigo $($p.ExitCode)" }

$cbiDir = 'C:\Program Files\Cloudbase Solutions\Cloudbase-Init'
if (-not (Test-Path $cbiDir)) { throw "cloudbase-init no quedo instalado en $cbiDir" }

Log 'Escribiendo configuracion de cloudbase-init...'
Copy-Item (Join-Path $payload 'cloudbase-init.conf')          (Join-Path $cbiDir 'conf\cloudbase-init.conf')          -Force
Copy-Item (Join-Path $payload 'cloudbase-init-unattend.conf') (Join-Path $cbiDir 'conf\cloudbase-init-unattend.conf') -Force

# --- RDP ---------------------------------------------------------------------
# El panel expone RDP por un puerto alto ofuscado via DNAT en el host; adentro
# de la VM el servicio sigue en el 3389 estandar.
Log 'Habilitando RDP...'
Set-ItemProperty -Path 'HKLM:\System\CurrentControlSet\Control\Terminal Server' -Name 'fDenyTSConnections' -Value 0
# NLA queda ACTIVADO (mas seguro). El .rdp que genera el panel manda
# credenciales, asi que no molesta al usuario.
Set-ItemProperty -Path 'HKLM:\System\CurrentControlSet\Control\Terminal Server\WinStations\RDP-Tcp' -Name 'UserAuthentication' -Value 1
Enable-NetFirewallRule -DisplayGroup 'Remote Desktop' -ErrorAction SilentlyContinue
New-NetFirewallRule -DisplayName 'VPSCP RDP 3389' -Direction Inbound -Protocol TCP -LocalPort 3389 -Action Allow -ErrorAction SilentlyContinue | Out-Null

# Responder al ping: el panel lo usa como chequeo de vida basico.
New-NetFirewallRule -DisplayName 'VPSCP ICMP in' -Direction Inbound -Protocol ICMPv4 -IcmpType 8 -Action Allow -ErrorAction SilentlyContinue | Out-Null

# --- Ajustes de plantilla ----------------------------------------------------
Log 'Aplicando ajustes de plantilla...'
# Sin hibernacion: libera un archivo del tamano de la RAM en cada clon.
powercfg /h off 2>$null
# Nunca apagar la pantalla ni suspender un servidor.
powercfg /change standby-timeout-ac 0 2>$null
powercfg /change monitor-timeout-ac 0 2>$null

# Zona horaria por defecto (la VM la puede cambiar despues).
tzutil /s 'Argentina Standard Time' 2>$null

# Apagar Server Manager en cada login (solo aplica a Server).
$smKey = 'HKLM:\SOFTWARE\Microsoft\ServerManager'
if (Test-Path $smKey) { Set-ItemProperty -Path $smKey -Name 'DoNotOpenServerManagerAtLogon' -Value 1 -ErrorAction SilentlyContinue }

# IE ESC afuera: hace inusable cualquier navegador en un server recien armado.
$escAdmin = 'HKLM:\SOFTWARE\Microsoft\Active Setup\Installed Components\{A509B1A7-37EF-4b3f-8CFC-4F3A74704073}'
if (Test-Path $escAdmin) { Set-ItemProperty -Path $escAdmin -Name 'IsInstalled' -Value 0 -ErrorAction SilentlyContinue }

# --- Red de seguridad para la rama CLIENTE de Windows ------------------------
# En los SKU cliente (Windows 10/11, LTSC incluido) la cuenta Administrator
# integrada llega DESHABILITADA a cada clon: la apaga
# `capisp.dll::DisableAdministratorIfApplicable`, tanto en el sysprep de esta
# imagen como en el pase `specialize` del primer arranque de CADA clon. Una VM
# puede terminar con la contrasena correcta y el login fallando igual, que fue
# exactamente el sintoma de la plantilla Windows 10 LTSC.
#
# `SetupComplete.cmd` es el unico hook que corre DESPUES de ese `specialize`,
# como SYSTEM y antes de cualquier inicio de sesion. El panel escribe ahi su
# propio par de archivos al clonar (backend/src/services/windowsFirstBoot.js);
# esto es la red de seguridad para cuando esa inyeccion no corre -- una plantilla
# clonada a mano, un host sin libguestfs-- y para que la imagen sea correcta por
# si sola.
#
# El .cmd de la plantilla NO lleva ninguna contrasena: solo habilita la cuenta y
# le cede el paso al .ps1 del panel si esta.
$esCliente = (Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion' -Name InstallationType -ErrorAction SilentlyContinue).InstallationType -eq 'Client'
Log "InstallationType = cliente: $esCliente"

if ($esCliente) {
    Log 'Rama cliente: instalando SetupComplete.cmd de respaldo...'
    $scriptsDir = 'C:\Windows\Setup\Scripts'
    New-Item -ItemType Directory -Path $scriptsDir -Force | Out-Null
    # CRLF explicito: cmd.exe con LF solo se come la ultima linea.
    $lineas = @(
        '@echo off',
        'net user Administrator /active:yes',
        'if exist "%SystemRoot%\Setup\Scripts\vpscp-firstboot.ps1" powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%SystemRoot%\Setup\Scripts\vpscp-firstboot.ps1" >> "%SystemRoot%\Temp\vpscp-firstboot.log" 2>&1',
        'exit /b 0'
    )
    [System.IO.File]::WriteAllText("$scriptsDir\SetupComplete.cmd", ($lineas -join "`r`n") + "`r`n", [System.Text.Encoding]::ASCII)
    Log "  escrito $scriptsDir\SetupComplete.cmd"
}

# --- Limpieza antes del sysprep ---------------------------------------------
Log 'Limpiando...'
Remove-Item 'C:\Windows\Temp\*' -Recurse -Force -ErrorAction SilentlyContinue
Remove-Item "$env:TEMP\*"       -Recurse -Force -ErrorAction SilentlyContinue

# --- Los Appx que sysprep no perdona ----------------------------------------
#
# Sysprep se NIEGA a generalizar si existe un paquete Appx instalado para UN
# usuario que no este aprovisionado para todos:
#
#   SYSPRP Package Microsoft.LanguageExperiencePackes-MX_19041.62.224.0 ... was
#          installed for a user, but not provisioned for all users.
#   SYSPRP Failed to remove apps for the current user: 0x80073cf2.
#   SYSPRP ... 'SysprepGeneralizeValidate' ... dwRet = 0x3cf2
#
# y aborta con «no pudo validar la instalacion de Windows», que no menciona
# ningun paquete: el nombre esta solo en
# C:\Windows\System32\Sysprep\Panther\setuperr.log.
#
# No hace falta instalar nada raro para caer en esto. Alcanza con que Windows
# haya bajado solo el Language Experience Pack del idioma elegido al instalar
# --- en la maquina donde se detecto fue `es-MX` ---, cosa que hace en el primer
# arranque con red. O sea: le pasa a cualquier plantilla armada a mano.
#
# El filtro es la condicion de la que se queja sysprep --- instalado para un
# usuario, ausente de los aprovisionados --- MAS dos exclusiones que no son
# opcionales, y que se pagaron caras al escribir esto:
#
#   SignatureKind -ne 'System'   Las system apps --- AccountsControl, LockApp,
#   NonRemovable -ne $true       CredDialogHost, ShellExperienceHost, Edge ---
#                                NO figuran entre las aprovisionadas: ese listado
#                                cubre lo que se le instala a un usuario nuevo, y
#                                las de sistema viven aparte, en
#                                C:\Windows\SystemApps. Sin estas dos lineas el
#                                filtro las agarra a TODAS: medido en una VM real,
#                                105 paquetes, de los cuales los 71 que sobreviven
#                                son system apps. Windows se niega a quitarlas
#                                --- por eso la maquina no se rompio --- pero
#                                confiar en que se niegue es confiar en la suerte:
#                                bastaria una que si se deje.
#
# Y no una lista de nombres, que se quedaria vieja con el proximo idioma.
Log 'Quitando los Appx que bloquean el sysprep...'
$aprovisionados = @((Get-AppxProvisionedPackage -Online -ErrorAction SilentlyContinue).DisplayName)
$sobrantes = @(Get-AppxPackage -AllUsers -ErrorAction SilentlyContinue |
    Where-Object {
        $aprovisionados -notcontains $_.Name -and
        $_.SignatureKind -ne 'System' -and
        $_.NonRemovable -ne $true
    })
if ($sobrantes.Count -eq 0) {
    Log '  no habia ninguno'
} else {
    foreach ($paq in $sobrantes) {
        Log ('  quitando ' + $paq.PackageFullName)
        Remove-AppxPackage -Package $paq.PackageFullName -AllUsers -ErrorAction SilentlyContinue
    }
}

# --- Sysprep -----------------------------------------------------------------
# /generalize borra el SID y los drivers especificos -> cada clon es una
# maquina nueva. /shutdown deja el qcow2 en estado consistente para clonar.
# El unattend de cloudbase-init es el que hace que el servicio arranque en el
# primer boot del clon y lea el seed NoCloud.
Log 'Ejecutando sysprep /generalize /oobe /shutdown ...'
Add-Content -Path $log -Value '=== VPSCP: SETUP OK, sysprep lanzado ==='
& 'C:\Windows\System32\Sysprep\Sysprep.exe' `
    /generalize /oobe /shutdown `
    /unattend:"$cbiDir\conf\Unattend.xml"
