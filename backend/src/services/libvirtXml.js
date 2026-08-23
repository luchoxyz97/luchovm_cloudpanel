'use strict'

/**
 * Generacion pura (sin I/O) del XML de dominio libvirt, clonando el patron
 * relevado en las VMs adoptadas (`luchoxyz97`, `pterodactyl`, `vmdev`):
 * pc-q35, cpu host-passthrough, disco vda virtio con discard=unmap, interfaz
 * bridge sin nwfilter, consola SPICE con autoport y listen SIEMPRE en 127.0.0.1
 * (a diferencia de `vmdev`, que lo dejaba implicito), watchdog itco, rng
 * virtio, guest-agent, memballoon, input tablet usb.
 *
 * Se usan template literals en vez de una libreria de XML: el patron es fijo y
 * no amerita una dependencia nueva.
 *
 * Lo que cambia segun el SO huesped (`osFamily`):
 *  - reloj: Windows espera la RTC en hora local; Linux, en UTC. Errarle deja
 *    la VM con varias horas de desfasaje.
 *  - enlightenments Hyper-V: sin ellos, Windows sobre KVM consume CPU de mas
 *    y el reloj deriva.
 *
 * El VIDEO ya no depende del sistema huesped: las dos familias llevan `qxl`.
 * Antes eran `virtio` en Linux y `vga` en Windows, elegidos para que la consola
 * nunca quedara en negro. Con SPICE la eleccion la decide otra cosa: `qxl` es el
 * unico modelo que, junto con el `spice-vdagent` de adentro, deja que el huesped
 * CAMBIE DE RESOLUCION cuando cambia el tamano de la ventana. Un huesped sin el
 * driver arranca igual, en modo VGA compatible: se ve, pero con resolucion fija.
 */

function escapeXmlAttr (value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

/**
 * @param {object} opts
 * @param {string} opts.name
 * @param {string} opts.uuid
 * @param {number} opts.vcpus
 * @param {number} opts.memoryMb
 * @param {string} opts.diskPath
 * @param {string} opts.mac
 * @param {string} opts.bridge - nombre de la interfaz del host (network_bridges.name)
 * @param {boolean} [opts.isolated=false] - aislamiento de puerto del bridge (VMs NAT)
 * @param {'linux'|'windows'} [opts.osFamily='linux']
 * @param {string} [opts.consoleListenAddr='127.0.0.1'] - siempre loopback: la sirve el proxy del panel
 * @param {string} [opts.seedIsoPath] - si se pasa, agrega un cdrom con el seed NoCloud
 * @param {string} [opts.installIsoPath] - ISO de instalacion montada en la bandeja `sdc`
 * @param {string} [opts.driversIsoPath] - ISO de drivers virtio, bandeja fija `sdd`
 * @param {string} [opts.kitIsoPath] - kit de aprovisionamiento de plantilla, bandeja fija `sde`
 */
function buildDomainXml (opts) {
  const {
    name, uuid, vcpus, memoryMb, diskPath, mac, bridge, isolated = false,
    osFamily = 'linux', consoleListenAddr = '127.0.0.1', seedIsoPath,
    installIsoPath = null, driversIsoPath = null, kitIsoPath = null
  } = opts

  // Aislamiento de puerto del bridge: la VM no puede hablar en L2 con las otras
  // VMs colgadas del mismo bridge, solo con el propio bridge (o sea, el host).
  // Es lo que convierte al firewall este-oeste de nftGenerator en algo REAL: sin
  // esto el trafico VM-a-VM se resuelve dentro del switch y el hook `forward`
  // del host no lo ve nunca -- ademas `br_netfilter` no esta cargado, asi que
  // nftables tampoco intercepta lo puenteado.
  //
  // Va JUNTO con el prefijo /32 del huesped (ver vmProvisioning): el /32 hace
  // que la VM MANDE todo al host, y la isolation le impide hacer otra cosa
  // aunque le cambien la mascara desde adentro. Uno solo de los dos no alcanza:
  // con /24 e isolation, el ARP al vecino se pierde y el este-oeste queda ROTO
  // en vez de filtrado.
  //
  // Soportado desde libvirt 6.1.0 (aca 11.3.0). Las VMs con IP dedicada NO lo
  // llevan: su trafico ya pasa por el host igual, porque su gateway (10.0.0.3)
  // esta fuera de su /32.
  const isolatedXml = isolated ? "\n      <port isolated='yes'/>" : ''

  const isWindows = osFamily === 'windows'
  const memoryKib = memoryMb * 1024
  const clockOffset = isWindows ? 'localtime' : 'utc'

  // Los cuatro ultimos son los que faltaban, y los cuatro reemplazan una
  // operacion que Windows resolvia SALIENDO al hipervisor por cada vez:
  //   tlbflush  invalidar la TLB de los otros vcpu se hacia mandando una IPI a
  //             cada uno y esperando; con esto es una sola llamada.
  //   ipi       lo mismo para cualquier IPI: una salida en vez de una por
  //             destinatario. Las dos se notan mas cuantos mas vcpu tenga la VM.
  //   runtime   el contador de tiempo de CPU del planificador de Windows deja
  //             de leerse por rdmsr trampeado.
  //   reset     Windows puede reiniciarse por la puerta del hipervisor en vez
  //             de por el triple fault, que es lento y ademas ensucia el log.
  const hypervXml = isWindows
    ? `
    <hyperv>
      <relaxed state='on'/>
      <vapic state='on'/>
      <spinlocks state='on' retries='8191'/>
      <vpindex state='on'/>
      <synic state='on'/>
      <stimer state='on'/>
      <frequencies state='on'/>
      <tlbflush state='on'/>
      <ipi state='on'/>
      <runtime state='on'/>
      <reset state='on'/>
    </hyperv>`
    : ''

  const hypervClockXml = isWindows ? "\n    <timer name='hypervclock' present='yes'/>" : ''

  const seedDiskXml = seedIsoPath
    ? `
    <disk type='file' device='cdrom'>
      <driver name='qemu' type='raw'/>
      <source file='${escapeXmlAttr(seedIsoPath)}'/>
      <target dev='sdb' bus='sata'/>
      <readonly/>
    </disk>`
    : ''

  // ---- Arranque: orden POR DISPOSITIVO, no `<os><boot dev='hd'/>` ----------
  //
  // El modelo global permite un solo orden para todo el dominio y hay que
  // reescribir el bloque `<os>` entero para cambiarlo. Con el orden declarado en
  // cada disco, montar un ISO es mover un numero, y ademas es el modelo que ya
  // usan las VMs adoptadas del host -- asi que deja de haber dos formas.
  //
  // Los targets son fijos y no se pisan: `sdb` es del seed de cloud-init (que ya
  // existia), `sdc` la bandeja de instalacion, `sdd` la de drivers y `sde` la
  // del kit de plantilla.
  const discoOrden = installIsoPath ? 2 : 1

  // La bandeja de instalacion va SIEMPRE, aunque este vacia. Es lo que permite
  // insertar un medio despues sin agregarle un dispositivo a un dominio vivo:
  // `change-media` cambia el contenido de una bandeja que ya existe, y eso si
  // funciona en caliente. Sin la bandeja, montar exigiria `attach-device`.
  const installCdromXml = `
    <disk type='file' device='cdrom'>
      <driver name='qemu' type='raw'/>${installIsoPath ? `
      <source file='${escapeXmlAttr(installIsoPath)}'/>` : ''}
      <target dev='sdc' bus='sata'/>
      <readonly/>${installIsoPath ? `
      <boot order='1'/>` : ''}
    </disk>`

  // Los drivers virtio, para las VMs vacias. El disco sigue siendo virtio -- que
  // es el rapido--, y un instalador de Windows no ve un disco virtio sin cargar
  // antes el driver: con esta segunda bandeja lo carga desde ahi, sin tener que
  // expulsar el instalador. Sin `<boot order>` a proposito: nunca se arranca de
  // aca.
  const driversCdromXml = driversIsoPath
    ? `
    <disk type='file' device='cdrom'>
      <driver name='qemu' type='raw'/>
      <source file='${escapeXmlAttr(driversIsoPath)}'/>
      <target dev='sdd' bus='sata'/>
      <readonly/>
    </disk>`
    : ''

  // El kit de aprovisionamiento, mientras se esta armando una plantilla. Es un
  // medio TRANSITORIO -- vive lo que dura el armado-- pero va en el XML igual
  // que los demas, y no insertado en caliente, porque `setup.ps1` reinicia la VM
  // varias veces y tiene que seguir encontrandolo despues de cada reinicio. Sin
  // `<boot order>`: nunca se arranca de aca.
  const kitCdromXml = kitIsoPath
    ? `
    <disk type='file' device='cdrom'>
      <driver name='qemu' type='raw'/>
      <source file='${escapeXmlAttr(kitIsoPath)}'/>
      <target dev='sde' bus='sata'/>
      <readonly/>
    </disk>`
    : ''

  return `<domain type='kvm'>
  <name>${escapeXmlAttr(name)}</name>
  <uuid>${escapeXmlAttr(uuid)}</uuid>
  <memory unit='KiB'>${memoryKib}</memory>
  <currentMemory unit='KiB'>${memoryKib}</currentMemory>
  <vcpu placement='static'>${vcpus}</vcpu>
  <!-- Un hilo de E/S propio para el disco.

       Sin esto, cada lectura y cada escritura del disco las atiende el BUCLE
       PRINCIPAL de QEMU, que es el mismo hilo que atiende el canal del agente,
       el reloj del audio y los eventos de la consola. Un git clone adentro de
       la VM, o Windows Update escribiendo, dejaban ese hilo ocupado y lo que se
       veia afuera era el sonido cortandose y el mouse a los saltos — no se
       veia como "el disco esta ocupado", que es lo que era —.

       Con <iothreads> la E/S del disco se va a un hilo aparte y el bucle
       principal queda para lo que se mira y se escucha. -->
  <iothreads>1</iothreads>
  <os>
    <type arch='x86_64' machine='pc-q35-10.0'>hvm</type>
  </os>
  <features>
    <acpi/>
    <apic/>
    <!-- El puerto trasero de VMware (0x5658). No lo usa nadie aca y cada acceso
         es una salida al hipervisor; apagarlo saca ruido gratis. -->
    <vmport state='off'/>${hypervXml}
  </features>
  <!-- migratable='off' NO es "no se puede migrar": es lo que deja pasar los
       flags de CPU que QEMU esconde cuando quiere poder migrar. El que importa
       aca es INVTSC (TSC invariante). Con el escondido, Windows descarta el TSC
       como fuente de reloj y se queda con el timer del hipervisor: cada lectura
       de tiempo — y un escritorio lee la hora miles de veces por segundo —
       es una salida al hipervisor. Con INVTSC expuesto, rdtsc se resuelve en
       el propio nucleo y no sale nunca.

       El precio es real y hay que decirlo: este dominio ya no puede migrarse en
       vivo a un host con otro modelo de CPU. Aca hay un solo host.

       La TOPOLOGIA no es cosmetica. Sin ella QEMU declara un socket POR vcpu, y
       las ramas cliente de Windows tienen tope de sockets por licencia: Pro
       reconoce 2, Home 1. Una VM de 4 vcpu corria con 2 y las otras dos
       quedaban visibles en el Administrador de tareas y sin usar. Declarando
       un socket con N nucleos, se usan los N. -->
  <cpu mode='host-passthrough' check='none' migratable='off'>
    <topology sockets='1' cores='${vcpus}' threads='1'/>
  </cpu>
  <clock offset='${clockOffset}'>
    <timer name='rtc' tickpolicy='catchup'/>
    <timer name='pit' tickpolicy='delay'/>
    <timer name='hpet' present='no'/>${hypervClockXml}
  </clock>
  <on_poweroff>destroy</on_poweroff>
  <on_reboot>restart</on_reboot>
  <on_crash>destroy</on_crash>
  <devices>
    <!-- io='threads' con iothread='1': la E/S del disco corre en el hilo
         de arriba y no en el bucle principal. detect_zeroes='unmap' hace que
         una escritura de ceros — que es lo que hace un formateo rapido o el
         borrado seguro de cualquier sistema — se traduzca en un agujero en el
         qcow2 en vez de en ceros escritos: el archivo del host no crece por
         datos que no son datos. -->
    <disk type='file' device='disk'>
      <driver name='qemu' type='qcow2' cache='writeback' io='threads' discard='unmap' detect_zeroes='unmap' iothread='1'/>
      <source file='${escapeXmlAttr(diskPath)}'/>
      <target dev='vda' bus='virtio'/>
      <boot order='${discoOrden}'/>
    </disk>${seedDiskXml}${installCdromXml}${driversCdromXml}${kitCdromXml}
    <interface type='bridge'>
      <source bridge='${escapeXmlAttr(bridge)}'/>
      <mac address='${escapeXmlAttr(mac)}'/>
      <model type='virtio'/>${isolatedXml}
    </interface>
    <!-- La consola grafica. Escucha SOLO en loopback: el panel la sirve por su
         propio proxy WebSocket (services/spiceProxy.js), autenticado con un
         ticket. El puerto nunca sale del host.

         Las cuatro lineas de compresion no son adorno; este host sale por un
         tunel WireGuard con MTU 1400 y ~30 ms:
           image auto_glz  LZ para fotos y GLZ para lo que se repite en pantalla,
                           que es casi todo en un escritorio.
           jpeg/zlib auto  el servidor decide por region segun lo que le convenga.
           playback on     el audio viaja en OPUS y no en PCM crudo. Son ~64 kbit/s
                           contra ~1,4 Mbit/s: la diferencia mas grande de la lista.
           streaming all   trata como VIDEO toda zona que cambia seguido, no solo
                           las que un heuristico da por video. Con filter, las
                           animaciones de escritorio — una ventana que se
                           minimiza, un menu que se desvanece — no entran en el
                           heuristico y viajan como mapas de bits, uno por cuadro:
                           mucho mas ancho de banda y se sienten a los tirones.
                           El precio es que un texto que se desplaza puede verse
                           un instante borroso; sobre un enlace de 30 ms es un
                           cambio que conviene. -->
    <graphics type='spice' port='-1' autoport='yes' listen='${escapeXmlAttr(consoleListenAddr)}'>
      <listen type='address' address='${escapeXmlAttr(consoleListenAddr)}'/>
      <image compression='auto_glz'/>
      <jpeg compression='auto'/>
      <zlib compression='auto'/>
      <playback compression='on'/>
      <streaming mode='all'/>
    </graphics>
    <!-- ram y vram explicitos y no por defecto: con los 16 MB que qemu asume
         para vgamem, una pantalla de 2560x1440 a 32 bits no entra y el huesped
         se queda en una resolucion menor sin decir por que. 64 MB alcanzan para
         cualquier monitor que alguien vaya a usar. -->
    <video>
      <model type='qxl' ram='65536' vram='65536' vgamem='16384' heads='1'/>
    </video>
    <!-- Audio. ich9 es HDA, que Windows y Linux modernos reconocen sin instalar
         nada. Antes habia un audio type='none' al final de este bloque: la
         VM no tenia placa de sonido en absoluto. -->
    <sound model='ich9'/>
    <!-- El buffer de salida, en microsegundos. Por defecto QEMU usa ~46 ms, y
         46 ms es menos de lo que dura un hipo del planificador del host cuando
         hay 20 VMs prendidas: la tarjeta emulada se queda sin muestras que
         entregar y eso, del lado del usuario, es el sonido que se corta y
         vuelve. 100 ms de colchon cuestan 100 ms de retraso que nadie percibe
         en un escritorio remoto, y tapan el hipo. -->
    <audio id='1' type='spice'>
      <output bufferLength='100000'/>
    </audio>
    <input type='tablet' bus='usb'/>
    <input type='mouse' bus='ps2'/>
    <input type='keyboard' bus='ps2'/>
    <!-- Consola serie: es lo que sirve la pestana de texto del panel
         (services/serialConsole.js abre este pty). Sin estos dos dispositivos
         la VM arranca igual pero la consola de texto no tiene por donde
         conectarse. Las imagenes cloud de Linux ya traen console=ttyS0
         habilitado en el kernel. -->
    <serial type='pty'>
      <target type='isa-serial' port='0'>
        <model name='isa-serial'/>
      </target>
    </serial>
    <console type='pty'>
      <target type='serial' port='0'/>
    </console>
    <channel type='unix'>
      <target type='virtio' name='org.qemu.guest_agent.0'/>
    </channel>
    <!-- ESTE canal es el que hace posible el redimensionado. Es por donde el
         cliente le pide al spice-vdagent de adentro del huesped que cambie la
         resolucion cuando cambia el tamano de la ventana. Sin el, la consola
         anda y suena, pero el escritorio se queda del tamano con el que arranco
         y lo unico que se puede hacer es escalarlo del lado del navegador. -->
    <channel type='spicevmc'>
      <target type='virtio' name='com.redhat.spice.0'/>
    </channel>
    <rng model='virtio'>
      <backend model='random'>/dev/urandom</backend>
    </rng>
    <watchdog model='itco' action='reset'/>
    <memballoon model='virtio'/>
  </devices>
</domain>`
}

module.exports = { buildDomainXml, escapeXmlAttr }
