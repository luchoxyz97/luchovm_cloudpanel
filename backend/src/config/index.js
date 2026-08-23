'use strict'

const path = require('path')
require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env') })

function required (key) {
  const value = process.env[key]
  if (!value) throw new Error(`Falta la variable de entorno ${key} (ver .env.example)`)
  return value
}

module.exports = {
  env: process.env.NODE_ENV || 'development',
  server: {
    bindAddr: process.env.BIND_ADDR || '127.0.0.1',
    port: Number(process.env.PORT || 8080)
  },
  db: {
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    user: required('DB_USER'),
    password: required('DB_PASSWORD'),
    database: required('DB_NAME')
  },
  jwt: {
    secret: required('JWT_SECRET'),
    accessTtl: process.env.JWT_ACCESS_TTL || '15m',
    refreshTtlDays: Number(process.env.JWT_REFRESH_TTL_DAYS || 30)
  },
  auth: {
    // Plazos de los tokens que viajan por correo. El de verificacion es largo
    // porque un correo puede quedar sin abrir un dia entero; el de reset es
    // corto porque es el que da acceso a la cuenta.
    verifyTtlHours: Number(process.env.AUTH_VERIFY_TTL_HOURS || 24),
    resetTtlMinutes: Number(process.env.AUTH_RESET_TTL_MINUTES || 60),
    // Cuantos tokens del mismo proposito puede pedir una cuenta por hora. Es un
    // limite POR CUENTA y va aparte del rate limit por IP, que no frena a quien
    // rota direcciones para inundar el buzon de una victima.
    maxTokensPerHour: Number(process.env.AUTH_MAX_TOKENS_PER_HOUR || 3)
  },
  corsOrigins: (process.env.CORS_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean),
  /**
   * Correo saliente.
   *
   * NINGUNA es obligatoria, con el mismo criterio que `VPN_KEY_SECRET`: un
   * despliegue que ya existe tiene que poder arrancar sin tocar el .env, y la
   * falta se manifiesta al USARLO, con un 400 que dice exactamente que variable
   * falta. Un `required()` aca dejaria el panel entero sin levantar por una
   * funcionalidad que quiza ni se use.
   *
   * `panelPublicUrl` merece su parrafo. Es la base con la que se arman los
   * enlaces de verificacion y de reset, y sale SIEMPRE de la configuracion,
   * NUNCA de `req.get('host')` ni de `req.get('origin')`. Tomarla del
   * encabezado es el ataque clasico de host header poisoning sobre el reset de
   * contraseña: el atacante pide un reset del correo de la victima mandando
   * `Host: atacante.com`, la victima hace clic y el token viaja al atacante.
   * Tampoco sirve `corsOrigins[0]`: es una lista sin orden semantico que
   * incluye la IP de la LAN, y produciria enlaces que nadie puede abrir.
   */
  mail: {
    host: process.env.SMTP_HOST || null,
    port: Number(process.env.SMTP_PORT || 587),
    // `true` = TLS implicito (puerto 465). En 587 va `false` y se negocia
    // STARTTLS, que es lo que hace la mayoria de los proveedores.
    secure: process.env.SMTP_SECURE === 'true',
    user: process.env.SMTP_USER || null,
    password: process.env.SMTP_PASSWORD || null,
    // Solo se baja para un servidor con certificado propio, y queda escrito en
    // el .env para que se vea que fue una decision y no un descuido.
    tlsRejectUnauthorized: process.env.SMTP_TLS_REJECT_UNAUTHORIZED !== 'false',
    from: process.env.MAIL_FROM || null,
    // Si es null se usa `app_settings.support_email` en el momento del envio.
    replyTo: process.env.MAIL_REPLY_TO || null,
    panelPublicUrl: (process.env.PANEL_PUBLIC_URL || '').replace(/\/+$/, '') || null,
    sendTimeoutMs: Number(process.env.MAIL_SEND_TIMEOUT_MS || 20_000),
    queueIntervalMs: Number(process.env.MAIL_QUEUE_INTERVAL_MS ?? 20_000),
    queueMaxAttempts: Number(process.env.MAIL_QUEUE_MAX_ATTEMPTS || 5),
    // Tope de correos por destinatario y por hora. Es el unico freno que acota
    // el radio de explosion de un bug ajeno: el ciclo de cobro corre cada
    // minuto, y si algun dia un refactor hiciera que reintente un aviso, sin
    // esto serian 1440 correos por usuario por dia y el dominio en una lista
    // negra de la que no se vuelve rapido.
    maxPerUserPerHour: Number(process.env.MAIL_MAX_PER_USER_PER_HOUR || 20)
  },
  /**
   * Anti-bots de los formularios publicos (reCAPTCHA v3).
   *
   * NINGUNA es obligatoria, con el mismo criterio que `mail` y `VPN_KEY_SECRET`:
   * un despliegue que ya existe tiene que poder arrancar sin tocar el .env. Sin
   * las dos claves el captcha simplemente NO EXISTE -- el frontend no carga el
   * script de Google y el backend no pide el token--, que es lo que hace que
   * activarlo sea poner dos variables y reiniciar.
   *
   * `minScore` es lo unico ajustable de verdad. v3 no da un si/no sino un
   * puntaje de 0 a 1, y donde se corta depende del trafico de cada sitio: se
   * mira la consola de reCAPTCHA a los pocos dias y se mueve. 0,5 es el arranque
   * que recomienda Google.
   *
   * `failOpen` decide que pasa cuando Google NO CONTESTA --- caida, timeout, red
   * cortada ---, y solo eso: un token ausente o invalido se rechaza igual. No es
   * un interruptor del captcha.
   *
   * Va en `true`. Estuvo en `false` con el argumento de que dejar pasar ante un
   * error de red abre una barra libre justo cuando nadie esta mirando. El
   * argumento es cierto y pierde igual: con `false`, una caida de Google deja
   * afuera del panel a los clientes Y a quien lo administra --- login, registro
   * y "olvide mi contraseña" ---, por algo que no pasa en este servidor y que
   * desde aca no se puede arreglar. Un rato de spam en el registro se limpia; un
   * panel inaccesible durante una caida ajena, no.
   *
   * Sigue siendo una variable y no una constante: se invierte en el momento, sin
   * desplegar.
   */
  captcha: {
    siteKey: process.env.RECAPTCHA_SITE_KEY || null,
    secretKey: process.env.RECAPTCHA_SECRET_KEY || null,
    minScore: Number(process.env.RECAPTCHA_MIN_SCORE || 0.5),
    failOpen: process.env.RECAPTCHA_FAIL_OPEN === 'true',
    timeoutMs: Number(process.env.RECAPTCHA_TIMEOUT_MS || 8000)
  },

  // Datos de infraestructura relevados del host. El gateway 10.0.0.3 vive en el
  // bridge `wanip` y el MTU 1400 viene impuesto por el tunel WireGuard wg0.
  infra: {
    libvirtUri: process.env.LIBVIRT_URI || 'qemu:///system',
    bridge: process.env.VM_BRIDGE || 'wanip',
    gateway: process.env.VM_GATEWAY || '10.0.0.3',
    mtu: Number(process.env.VM_MTU || 1400),
    templatesPath: process.env.TEMPLATES_PATH || '/var/lib/libvirt/templates',
    imagesPath: process.env.IMAGES_PATH || '/var/lib/libvirt/images',
    // Seeds NoCloud (cloud-init) generados al aprovisionar; conviven con los
    // qcow2 pero en su propia carpeta para no ensuciar el listado de discos.
    seedIsoPath: process.env.SEED_ISO_PATH || '/var/lib/libvirt/images/seeds',
    // Biblioteca de ISOs de instalacion y rescate. El panel SOLO LEE de aca: los
    // archivos se dejan por scp y aparecen en el selector. No hay alta por HTTP
    // -- son varios GB por request-- ni catalogo en base que mantener en sincro
    // con lo que realmente hay en el disco.
    isosPath: process.env.ISOS_PATH || '/var/lib/libvirt/isos',
    dnsServers: (process.env.VM_DNS_SERVERS || '1.1.1.1,1.0.0.1').split(',').map(s => s.trim()).filter(Boolean),
    virshTimeoutMs: Number(process.env.VIRSH_TIMEOUT_MS || 15000),
    virshShutdownTimeoutMs: Number(process.env.VIRSH_SHUTDOWN_TIMEOUT_MS || 30000)
  },
  network: {
    // Tabla propia de nftables: separada de `ip filter`/`ip mangle`
    // (gestionadas por iptables-nft), para poder regenerarla completa sin
    // tocar reglas ajenas al panel.
    nftTableName: process.env.NFT_TABLE_NAME || 'vpscp',
    nftRulesPath: process.env.NFT_RULES_PATH || '/etc/vpscp/rules.nft',
    // Techo duro de puerto publico enrutable en esta infraestructura: nada por
    // encima de 35565 llega al host, asi que un forward mas alto se publica
    // pero nunca recibe trafico. Aplica tanto a los puertos que abre el usuario
    // como al rango ofuscado de abajo.
    //
    // El piso NO es un limite de la red: es 1 a proposito. Reservar los puertos
    // privilegiados es un reflejo heredado de los hosts donde todos comparten
    // una IP; aca cada VM publica sobre SU PROPIA IP del pool y el DNAT esta
    // acotado por `ip daddr`, asi que abrir el 80 no se lo saca a nadie. La
    // unica IP que si compartiria puerto con el host es 38.180.185.97 -- donde
    // escucha nginx --, y justamente por eso figura `reserved` en `ip_pool` y el
    // asignador nunca la entrega. Con el piso en 1024 no se podia publicar un
    // sitio web, que es el caso mas comun de todos.
    publicPortMin: Number(process.env.PUBLIC_PORT_MIN || 1),
    publicPortMax: Number(process.env.PUBLIC_PORT_MAX || 35565),
    // Rango para los puertos ofuscados de SSH/RDP: alto para no chocar con
    // servicios comunes, pero por debajo del techo enrutable.
    obfuscatedPortMin: Number(process.env.OBFUSCATED_PORT_MIN || 30000),
    obfuscatedPortMax: Number(process.env.OBFUSCATED_PORT_MAX || 35565),
    maxForwardsPerVm: Number(process.env.MAX_FORWARDS_PER_VM || 20),
    reconcileIntervalMs: Number(process.env.NETWORK_RECONCILE_INTERVAL_MS ?? 900000),

    // VPN WireGuard de acceso: UNA sola interfaz compartida, donde cada red de
    // un usuario es una SUBRED logica dentro de `cidr`. El aislamiento entre
    // redes lo hace nftables, no el kernel de WireGuard (ver nftGenerator).
    //
    // Una interfaz por red daria aislamiento por construccion, pero cada una
    // necesitaria su propio puerto UDP publicado, y publicar un puerto en este
    // host es una regla MANUAL en `ip filter` -- la cadena que el panel
    // deliberadamente no administra. Compartir la interfaz cambia N
    // intervenciones manuales por una sola.
    vpn: {
      interface: process.env.VPN_INTERFACE || 'wg2',
      cidr: process.env.VPN_CIDR || '10.9.0.0/16',
      // /24 = 254 direcciones asignables por red. Con el pool en /16 entran 256
      // redes, que contra el uso real sobra de lejos: lo que se quedaba corto no
      // era la cantidad de redes sino el tamaño de cada una -- el /28 anterior
      // daba 14 dispositivos, y una casa con telefonos, notebooks y una consola
      // llega a ese numero sin esforzarse.
      //
      // Ampliar POR RED es gratis: el CIDR sale de esta configuracion en tiempo
      // de ejecucion y nftables se regenera con un `syncAllRules()`. Ampliar el
      // POOL (`VPN_CIDR`) NO lo es: hay que editar `Address`, `PostUp` y
      // `PreDown` en /etc/wireguard/wg2.conf -- un archivo del operador, que el
      // panel no administra-- y hacer `wg-quick down/up wg2`, que corta todos los
      // tuneles vivos. Eso va con ventana de mantenimiento, no en un despliegue.
      //
      // Cambiar este numero con redes ya creadas es seguro: `allocateNetworkSubnet`
      // compara RANGOS y no textos, asi que los bloques viejos se respetan y los
      // nuevos se ubican donde no solapan. Las redes existentes conservan su
      // tamaño; para agrandar una hay que recrearla.
      networkPrefix: Number(process.env.VPN_NETWORK_PREFIX || 24),
      // Host y puerto que se escriben en el `Endpoint` del cliente. Tiene que
      // ser una IP que el host tenga LOCAL: las demas del pool estan
      // `scope link dev wanip` y el host ni las ve.
      endpointHost: process.env.VPN_ENDPOINT_HOST || '38.180.185.97',
      // Por DEBAJO de `obfuscatedPortMin` (30000), no solo por debajo del techo
      // de 35565. Si cayera dentro del rango ofuscado, el panel podria sortear
      // este mismo numero para el SSH/RDP de una VM. Hoy no chocarian -- aquel
      // es TCP y este UDP -- pero es una coincidencia del protocolo, no una
      // garantia, y no vale la pena depender de ella.
      listenPort: Number(process.env.VPN_LISTEN_PORT || 29000),
      // 1340 = 1400 (MTU real del camino de wg0) - 60 (encabezado de WireGuard
      // sobre IPv4). No es un valor conservador elegido a ojo: el tunel de los
      // clientes viaja ADENTRO de wg0, asi que su paquete externo tiene que
      // entrar en el MTU de wg0. De mas, las conexiones se cuelgan solo desde
      // algunas redes -- el mismo agujero negro que el MSS 1380 del panel.
      mtu: Number(process.env.VPN_MTU || 1340),
      keepalive: Number(process.env.VPN_KEEPALIVE || 25),
      // Clave de cifrado de las privadas de los peers (32 bytes en base64).
      // No usa `required()` a proposito: un despliegue existente que todavia no
      // la configuro tiene que poder arrancar. Quien falla, y con un mensaje
      // que dice como generarla, es `services/secretBox.js` la primera vez que
      // se crea un peer.
      keySecret: process.env.VPN_KEY_SECRET || null
    }
  },

  /**
   * Pasarela de pago para que el usuario cargue saldo por su cuenta.
   *
   * Mismo criterio que `mail` y `captcha`: sin `accessToken` la compra no
   * existe -- el frontend no la muestra y los endpoints contestan que falta la
   * variable--, y el panel arranca igual.
   *
   * `webhookSecret` es aparte del token y se saca de otra pantalla: el token
   * autoriza a NUESTRO backend contra Mercado Pago, y el secreto es lo que nos
   * deja comprobar que un aviso entrante viene de ellos. Sin el segundo, el
   * webhook seria un endpoint publico que acredita saldo a quien lo llame.
   */
  payments: {
    mercadoPago: {
      accessToken: process.env.MP_ACCESS_TOKEN || null,
      /**
       * A donde manda Mercado Pago los avisos. Va aparte de `PANEL_PUBLIC_URL`
       * porque el panel y la API viven en dominios distintos
       * (`vms.` y `api-vms.`), y el webhook lo tiene que recibir la API.
       *
       * Sale de la configuracion y NUNCA de `req.get('host')`, igual que los
       * enlaces del correo: un encabezado que manda el cliente no puede decidir
       * a donde vuelve el dinero.
       */
      apiPublicUrl: (process.env.API_PUBLIC_URL || '').replace(/\/+$/, '') || null,
      webhookSecret: process.env.MP_WEBHOOK_SECRET || null,
      // Cloudflare corta a los 100 s todo endpoint del panel; estas dos
      // llamadas contestan en milisegundos y el tope es solo por si el otro
      // lado se cuelga.
      timeoutMs: Number(process.env.MP_TIMEOUT_MS || 15_000)
    },

    /**
     * Cuanto vive un checkout sin pagar, en horas.
     *
     * Son DOS cosas a la vez y por eso es un solo numero: se le manda a Mercado
     * Pago como `expiration_date_to` al crear la preferencia, y es la edad a
     * partir de la cual el barrido marca `expired` la fila que quedo `pending`.
     *
     * Que sean el mismo numero no es comodidad, es lo que vuelve seguro al
     * barrido: marcar `expired` una fila que Mercado Pago TODAVIA aceptaria
     * pagar seria cobrarle a alguien sin darle los creditos. Poniendole
     * caducidad a la preferencia, cuando el barrido llega la pasarela ya no la
     * toma, asi que la fila y la realidad dicen lo mismo.
     */
    pendingTtlHours: Number(process.env.PAYMENTS_PENDING_TTL_HOURS || 24),

    /**
     * Cada cuanto se barren los pendientes vencidos. Una hora: no hay ninguna
     * urgencia -- lo unico que corrige es una etiqueta en el historial-- y cada
     * pasada le pregunta a Mercado Pago por cada fila, asi que tampoco conviene
     * apurarlo.
     */
    sweepIntervalMs: Number(process.env.PAYMENTS_SWEEP_INTERVAL_MS || 3_600_000)
  },

  billing: {
    // Cada cuanto corre el ciclo de cobro: un minuto. El total NO depende de
    // esto -se prorratea por segundo transcurrido-, asi que cambiarlo solo mueve
    // cada cuanto se entera el usuario, no cuanto paga. Es tambien el retardo
    // maximo entre quedarse sin saldo y que se le suspendan las VMs.
    //
    // Bajarlo de 5 min a 1 min solo es sostenible porque los cargos se acumulan
    // en una fila de libro mayor por VM por dia (`billing.record` con
    // `aggregateDaily`). Con una fila por ciclo serian 1440 por VM por dia.
    //
    // OJO, ya no es un knob puramente de cadencia: de aca sale tambien LA UNIDAD
    // MINIMA PARA CREAR (`billing.montoMinimoParaCrear`), que pide saldo para un
    // ciclo. Espaciarlo a 5 minutos encarece la entrada cinco veces; bajarlo a
    // 10 s deja crear una VM con diez segundos de saldo. Es a proposito -el gate
    // existe para no crear algo que el proximo ciclo apaga, asi que su motivo
    // sigue siendo cierto en cualquier cadencia-, pero hay que saberlo antes de
    // tocarlo por performance.
    cycleIntervalMs: Number(process.env.BILLING_CYCLE_INTERVAL_MS ?? 60000)
  },

  trial: {
    /**
     * Cada cuanto se buscan VMs de prueba con el plazo vencido.
     *
     * Una hora, y no hay ninguna urgencia en bajarlo: lo que decide CUANDO se
     * borra una VM es su `trial_delete_after`, no esta cadencia. Acelerarla solo
     * achica el retraso entre el vencimiento y la ejecucion, que a nadie le
     * importa -- la VM ya estaba suspendida y sin servicio desde horas antes.
     *
     * Con `?? ` y no `||` para que un 0 explicito sea utilizable como
     * interruptor, igual que `reconcileIntervalMs`: poner 0 apaga el barrido sin
     * tocar el codigo. Ojo que eso es distinto de poner en 0 el ajuste del panel
     * -- ese dice "no le pongas fecha a ninguna VM"; esto dice "no ejecutes las
     * fechas ya puestas", que es el freno de mano para una emergencia.
     */
    sweepIntervalMs: Number(process.env.TRIAL_SWEEP_INTERVAL_MS ?? 3_600_000)
  }
}
