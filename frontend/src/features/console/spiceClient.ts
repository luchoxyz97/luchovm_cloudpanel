import { SpiceMainConn, sendCtrlAltDel } from '../../vendor/spice-html5/main.js'
import * as Messages from '../../vendor/spice-html5/spicemsg.js'
import { Constants } from '../../vendor/spice-html5/enums.js'
import { SpicePlaybackConn } from '../../vendor/spice-html5/playback.js'
import { ajusteAlVivo, saltoParaDestrabar, LATIDO_MS, volumenDeMensaje, silencioDeMensaje, conCapacidadDeVolumen } from './audioConsola'

/**
 * Envoltorio del cliente de consola.
 *
 * La biblioteca vendorizada **no se toca** (ver `vendor/spice-html5/README.md`:
 * la LGPL obliga a publicar los cambios y a dejarla reemplazable, y la forma más
 * barata de cumplir las dos es no modificarla). Todo lo que el panel necesita
 * encima vive acá.
 *
 * Lo que agrega este archivo sobre la biblioteca:
 *
 * - **Mandar una tecla por su scancode.** La biblioteca escucha eventos del
 *   teclado físico; el teclado en pantalla del panel no genera eventos, arma la
 *   pulsación a mano.
 * - **Silencio al conectar.** El `<audio>` que crea la biblioteca lleva
 *   `autoplay`, y ningún navegador deja que eso suene sin un gesto del usuario.
 *   En vez de pelear con la política, se arranca en silencio y el botón de
 *   sonido —que **es** el gesto— lo habilita.
 * - **Redimensionar con las medidas del panel.** El `resize_helper` de la
 *   biblioteca calcula el alto como `window.innerHeight - 20`, que es la altura
 *   de SU página de ejemplo. Acá arriba hay una barra de herramientas y abajo
 *   puede haber un teclado en pantalla, así que las medidas las pone el panel.
 */

export interface OpcionesDeConexion {
  uri: string
  /** El `id` del div de montaje: la biblioteca cuelga ahí el canvas y el audio. */
  mountId: string
  /**
   * El `id` de un div donde la biblioteca escribe SUS errores.
   *
   * Es una opción que ya tiene y que el panel estaba tirando a la basura: sin
   * ella, todo lo que el cliente tiene para decir —«no hay códec», «la fuente de
   * audio se cerró sola»— iba solo a la consola del navegador, que en un
   * teléfono no existe.
   */
  mensajesId: string
  onConnected: () => void
  onDisconnected: (limpio: boolean) => void
  onError: (mensaje: string) => void
  /** Se llama cuando el agente del huésped responde: recién ahí se puede redimensionar. */
  onAgent: () => void
  /**
   * El navegador rechazó reproducir el audio.
   *
   * Existe porque el caso pasa fuera de todo clic: el sonido se enciende con la
   * VM en silencio, y el `play()` de verdad ocurre minutos después, cuando la
   * máquina emite algo. Ahí ya no hay gesto del usuario y Firefox lo bloquea.
   * Sin avisar, eso es silencio sin ninguna explicación — que es exactamente
   * como se reportó el bug.
   */
  onSonidoBloqueado: (motivo: string) => void
}

/** Lo que el huésped dice sobre su propia salida de sonido. */
interface EstadoDeSonidoDelHuesped {
  volumen?: number
  silencio?: boolean
}

/**
 * Quién escucha los cambios de volumen, por `id` del div de montaje.
 *
 * Hace falta un registro porque el parche de abajo vive en el prototipo, que es
 * compartido: la única forma de saber a qué consola pertenece la conexión que
 * recibió el mensaje es preguntarle de qué pantalla cuelga.
 */
const oyentesDeSonido = new Map<string, (estado: EstadoDeSonidoDelHuesped) => void>()

let prototipoParcheado = false

/**
 * Hace que el volumen del huésped llegue a alguna parte.
 *
 * La biblioteca recibe `PLAYBACK_VOLUME` y `PLAYBACK_MUTE` y los descarta como
 * «sin implementar». Como QEMU le DELEGA el volumen al cliente en vez de
 * aplicarlo a las muestras, descartarlos significa que bajar o silenciar los
 * parlantes adentro de la VM no hacía absolutamente nada.
 *
 * Se resuelve envolviendo el método del prototipo. Es lo mismo que modificar la
 * biblioteca en efecto, pero no en la práctica: sus archivos quedan intactos y
 * reemplazables, que es lo que pide su licencia. Se puede hacer justamente
 * porque acá sí hay algo público que agarrar -- un método de una clase
 * exportada -- al revés de lo que pasaba con el muxer de WebM, donde las
 * funciones rotas eran privadas del módulo y no quedó otra que tocarlas.
 */
function engancharVolumenDelHuesped () {
  if (prototipoParcheado) return
  prototipoParcheado = true

  // PRIMERO HAY QUE PEDIRLOS. El servidor no manda los cambios de volumen a
  // quien no anuncio la capacidad al conectarse, y la biblioteca anuncia una
  // sola cosa en ese canal: OPUS. Con manejar los mensajes no alcanzaba porque
  // no llegaba ninguno.
  const alBuffer = (Messages.SpiceLinkMess as any).prototype.to_buffer
  ;(Messages.SpiceLinkMess as any).prototype.to_buffer = function (a: ArrayBuffer, at?: number) {
    if (this.channel_type === Constants.SPICE_CHANNEL_PLAYBACK) {
      this.channel_caps = conCapacidadDeVolumen(this.channel_caps)
    }
    return alBuffer.call(this, a, at)
  }

  const original = (SpicePlaybackConn as any).prototype.process_channel_message
  ;(SpicePlaybackConn as any).prototype.process_channel_message = function (msg: any) {
    const avisar = oyentesDeSonido.get(this?.parent?.screen_id)

    if (avisar && msg?.type === Constants.SPICE_MSG_PLAYBACK_VOLUME) {
      const volumen = volumenDeMensaje(msg.data)
      if (volumen !== null) { avisar({ volumen }); return true }
    }

    if (avisar && msg?.type === Constants.SPICE_MSG_PLAYBACK_MUTE) {
      const silencio = silencioDeMensaje(msg.data)
      if (silencio !== null) { avisar({ silencio }); return true }
    }

    return original.call(this, msg)
  }
}

/** El release se marca poniendo el bit alto del scancode. */
function scancodeDeSoltar (scancode: number): number {
  return scancode | (scancode < 0x100 ? 0x80 : 0x8000)
}

export class ConsolaRemota {
  private sc: any = null
  private mountId: string
  private agente = false

  constructor (private opciones: OpcionesDeConexion) {
    this.mountId = opciones.mountId
  }

  connect () {
    engancharVolumenDelHuesped()
    oyentesDeSonido.set(this.mountId, (estado) => {
      if (estado.volumen !== undefined) this.volumenDelHuesped = estado.volumen
      if (estado.silencio !== undefined) this.silencioDelHuesped = estado.silencio
      this.aplicarSonido()
    })

    this.sc = new SpiceMainConn({
      uri: this.opciones.uri,
      screen_id: this.mountId,
      message_id: this.opciones.mensajesId,
      onsuccess: () => {
        this.vigilarAudio()
        this.opciones.onConnected()
      },
      onagent: () => {
        this.agente = true
        this.opciones.onAgent()
      },
      onerror: (e: unknown) => {
        const mensaje = e && typeof e === 'object' && 'message' in e ? String((e as Error).message) : String(e)
        this.opciones.onError(mensaje)
      }
    })
  }

  stop () {
    this.pararElLatido()
    this.desarmarReintento()
    oyentesDeSonido.delete(this.mountId)
    this.observador?.disconnect()
    this.observador = null
    this.sonidoDeseado = false
    this.ultimoAudio = null
    try { this.sc?.stop() } catch { /* ya cerrada */ }
    this.sc = null
    this.agente = false
  }

  /** True cuando el agente del huésped contestó: sin él no hay cambio de resolución. */
  get tieneAgente () { return this.agente }

  get listo () { return this.sc?.inputs?.state === 'ready' }

  // --- Teclado --------------------------------------------------------------

  /**
   * Manda una tecla por su scancode, sin pasar por un evento del navegador.
   *
   * Es lo mismo que hace `sendCtrlAltDel` adentro de la biblioteca: construir el
   * mensaje y ponerle el código a mano.
   */
  sendKeyScancode (scancode: number, down: boolean) {
    if (!this.listo) return
    const mensaje: any = down ? new Messages.SpiceMsgcKeyDown() : new Messages.SpiceMsgcKeyUp()
    mensaje.code = down ? scancode : scancodeDeSoltar(scancode)

    const sobre = new Messages.SpiceMiniData()
    sobre.build_msg(
      down ? Constants.SPICE_MSGC_INPUTS_KEY_DOWN : Constants.SPICE_MSGC_INPUTS_KEY_UP,
      mensaje
    )
    this.sc.inputs.send_msg(sobre)
  }

  sendCtrlAltDel () {
    if (this.sc) sendCtrlAltDel(this.sc)
  }

  // --- Resolución -----------------------------------------------------------

  /**
   * Le pide al huésped que se ponga en `ancho x alto`.
   *
   * Solo llega si adentro de la VM corre el agente de escritorio: el pedido viaja
   * por el canal del agente. Sin él no falla, simplemente no pasa nada, y por eso
   * la pantalla avisa cuando `tieneAgente` es false.
   */
  resize (ancho: number, alto: number) {
    if (!this.sc || !this.agente) return
    // Se redondea a múltiplos de 8: varios drivers de video rechazan anchos que
    // no lo sean y se quedan con la resolución anterior sin decir nada.
    const w = Math.max(640, Math.floor(ancho / 8) * 8)
    const h = Math.max(480, Math.floor(alto / 8) * 8)
    this.sc.resize_window(0, w, h, 32, 0, 0)
  }

  // --- Audio ----------------------------------------------------------------

  /**
   * EL ELEMENTO DE AUDIO NO EXISTE HASTA QUE EL HUESPED EMITE SONIDO.
   *
   * Es la pieza que hay que entender para que esto tenga sentido. El cliente crea
   * el `<audio>` al recibir un `PLAYBACK_START`, o sea cuando la VM **empieza a
   * reproducir algo**, y lo destruye en el `PLAYBACK_STOP`. Entre sonido y
   * sonido no hay elemento.
   *
   * La primera version preguntaba si el elemento existía para decidir si se podía
   * encender el sonido, y eso era imposible de acertar: en una máquina en
   * silencio -- que es como está siempre antes de que uno la use -- no hay
   * elemento, así que el botón fallaba SIEMPRE y decía que faltaba el canal.
   * Peor: hacía pensar que la VM no tenía placa de sonido, cuando la tenía y
   * Windows la veía.
   *
   * Ahora lo que se guarda es la INTENCION, y se aplica a cada elemento que
   * aparezca. El observador se queda mirando toda la sesión, no solo el primer
   * elemento.
   */
  private sonidoDeseado = false
  /**
   * Lo último que dijo el huésped sobre su propio volumen.
   *
   * Arranca en «todo abierto» porque el servidor manda el estado apenas se abre
   * el canal; hasta que llegue, lo prudente es no atenuar nada.
   */
  private volumenDelHuesped = 1
  private silencioDelHuesped = false
  private observador: MutationObserver | null = null
  /**
   * El ultimo elemento que se vio, para no repetir trabajo.
   *
   * El observador mira `childList` del contenedor, y con `streaming all` el
   * cliente **crea y destruye elementos `<video>` ahi adentro todo el tiempo**
   * para las zonas que manda como video. O sea que el observador se dispara
   * decenas de veces por segundo, no solo cuando aparece el audio.
   */
  private ultimoAudio: HTMLAudioElement | null = null

  /** El `<audio>` que la biblioteca cuelga del contenedor, si en este momento hay uno. */
  private get elementoDeAudio (): HTMLAudioElement | null {
    return document.getElementById(this.mountId)?.querySelector('audio') || null
  }

  /**
   * Aplica la intención al elemento que haya ahora.
   *
   * Arranca en silencio y eso no es una preferencia: el elemento viene con
   * `autoplay`, y ningún navegador deja que eso suene sin un gesto del usuario.
   * Sin silenciarlo, en los navegadores que sí lo permiten el sonido arrancaría
   * sin que nadie lo pidiera.
   */
  /**
   * Salta al presente si la reproducción quedó atrás.
   *
   * El porqué está en `audioEnVivo.ts`. Acá solo se aplica, y se aplica seguido:
   * al encender el sonido, al aparecer un elemento nuevo, y con cada
   * `timeupdate` mientras suena.
   */
  private ultimoSalto = 0

  /**
   * El latido que destraba la reproducción clavada.
   *
   * No puede ser un `timeupdate` como el ajuste de arriba: lo que este vigila es
   * que `currentTime` NO avance, y `timeupdate` es exactamente el evento que
   * deja de llegar cuando eso pasa. El porqué completo está en `audioConsola.ts`,
   * sección «1 bis».
   *
   * Vive mientras haya un elemento de audio en la pantalla, que es también
   * mientras la VM esté emitiendo sonido: entre tanda y tanda no hay elemento y
   * no hay latido.
   */
  private latido: ReturnType<typeof setInterval> | null = null
  private posicionDelLatidoAnterior = -1

  private arrancarElLatido (audio: HTMLAudioElement) {
    this.pararElLatido()
    this.posicionDelLatidoAnterior = -1
    this.latido = setInterval(() => {
      // El elemento se fue de la pantalla --- PLAYBACK_STOP --- o lo reemplazó
      // otro. `aplicarSonido` va a armar el latido del nuevo.
      if (!audio.isConnected) return this.pararElLatido()
      if (audio.paused || audio.muted) { this.posicionDelLatidoAnterior = -1; return }

      const guardado = audio.buffered
      if (!guardado.length) { this.posicionDelLatidoAnterior = -1; return }

      const anterior = this.posicionDelLatidoAnterior
      const actual = audio.currentTime
      this.posicionDelLatidoAnterior = actual
      if (anterior < 0) return

      const destino = saltoParaDestrabar(anterior, actual, guardado.end(guardado.length - 1))
      if (destino === null) return

      // Mismo freno de un salto por segundo que `irAlVivo`, y por el mismo
      // motivo: un salto que el navegador no acepta, repetido cuatro veces por
      // segundo, es un elemento que no llega a sonar nunca.
      const ahora = performance.now()
      if (ahora - this.ultimoSalto < 1000) return
      this.ultimoSalto = ahora
      audio.currentTime = destino
    }, LATIDO_MS)
  }

  private pararElLatido () {
    if (this.latido) { clearInterval(this.latido); this.latido = null }
  }

  private irAlVivo (audio: HTMLAudioElement) {
    const guardado = audio.buffered
    if (!guardado.length) return
    const ajuste = ajusteAlVivo(guardado.end(guardado.length - 1), audio.currentTime)
    if (audio.playbackRate !== ajuste.velocidad) audio.playbackRate = ajuste.velocidad
    if (ajuste.saltarA === null) return

    /*
      UN SALTO POR SEGUNDO COMO MUCHO.

      `timeupdate` llega unas cuatro veces por segundo. Si un salto no toma --
      porque el navegador lo rechaza o lo acomoda a otro lado --, el control
      siguiente ve el mismo atraso y vuelve a saltar, y un elemento que salta
      cuatro veces por segundo no llega a sonar nunca: se escucha silencio con
      todo aparentemente en orden.

      Con este freno, un salto que no funciona cuesta un segundo de atraso, no
      el audio entero.
    */
    const ahora = performance.now()
    if (ahora - this.ultimoSalto < 1000) return
    this.ultimoSalto = ahora
    audio.currentTime = ajuste.saltarA
  }

  private aplicarSonido () {
    const audio = this.elementoDeAudio
    const esNuevo = audio !== this.ultimoAudio
    this.ultimoAudio = audio
    if (!audio) return

    if (esNuevo) {
      // El salto al presente va DESPUES de que empiece a sonar, nunca antes.
      // Mover `currentTime` deja el elemento buscando, y un `play()` sobre algo
      // que esta buscando es mucho mas fragil -- sobre todo en un telefono,
      // donde el permiso para reproducir se evalua en ese instante.
      audio.addEventListener('playing', () => this.irAlVivo(audio))
      // `timeupdate` llega unas cuatro veces por segundo mientras suena, que es
      // suficiente para corregir el atraso que se acumula en un corte de red y
      // no tanto como para necesitar un temporizador propio.
      audio.addEventListener('timeupdate', () => this.irAlVivo(audio))
      // Y el latido, que es lo que cubre el caso contrario: la reproducción
      // clavada, donde `timeupdate` ya no llega.
      this.arrancarElLatido(audio)
    }

    audio.volume = this.volumenDelHuesped

    /*
      NO SE REPRODUCE EN SILENCIO A LA ESPERA. ESTO ES LO QUE FALTABA.

      La version anterior arrancaba el elemento CALLADO apenas aparecia, con la
      idea de que reproducir en silencio no lo bloquea nadie -- que es cierto --
      y de que despues bastaba con quitarle el silencio. El problema es que
      «Bloquear solo audio», que es como viene Firefox en Android, significa
      exactamente eso: reproducir callado se permite, VOLVERSE AUDIBLE se
      bloquea. Y Firefox lo bloquea PAUSANDO el elemento.

      O sea que el diseño caia justo en el unico caso que ese permiso rechaza, y
      encima lo hacia siempre: primero callado, despues audible. De ahi el
      «pausa» del diagnostico, con el volumen al 90% y sin silencio: el audio
      estaba llegando y el elemento se frenaba solo en el instante de sonar.

      Un elemento EN PAUSA al que se le da `play()` con el sonido puesto durante
      un toque del usuario es otra cosa: es reproduccion pedida por el usuario, y
      eso no lo bloquea ninguna politica de autoplay, porque no es autoplay.

      El atraso que esto podria dejar -- el elemento acumula mientras espera -- lo
      resuelve el salto al presente en cuanto arranca.
    */
    const debeSonar = this.sonidoDeseado && !this.silencioDelHuesped
    if (!debeSonar) { audio.muted = true; audio.pause(); return }
    if (!audio.muted && !audio.paused) return

    this.quitarElSilencio(audio, false)
  }

  /**
   * Le saca el silencio al elemento, y se entera si el navegador lo rechaza.
   *
   * El rechazo no viene por una excepcion ni por una promesa: **Firefox contesta
   * PAUSANDO el elemento**. Por eso se escucha el `pause` durante un momento
   * corto en vez de mirar el resultado de una llamada.
   *
   * Y si lo rechaza, se vuelve a reproducir en silencio en vez de dejarlo
   * parado: parado se atrasa, y el atraso se escucha despues, cuando por fin
   * suene.
   */
  private quitarElSilencio (audio: HTMLAudioElement, conGesto: boolean) {
    const rendirse = (motivo: string) => {
      cerrar()
      // Se vuelve al silencio y se DEJA EN PAUSA: reproducir callado a la espera
      // es lo que ponia a Firefox a bloquear el momento de volverse audible.
      audio.muted = true
      audio.pause()
      /*
        EL RECHAZO SIN GESTO NO ES UNA FALLA: ES UN «TODAVIA NO».

        El intento oportunista -- el que ocurre cuando la VM vuelve a sonar y el
        cliente arma un elemento de audio NUEVO, minutos despues del ultimo
        toque -- lo rechazan casi todos los navegadores, y con razon.

        Las dos reacciones que probe antes estaban mal las dos. Fallar en
        silencio dejaba el boton encendido y el audio mudo para siempre. Avisar y
        apagar el boton le echaba al usuario la culpa de algo que no hizo, y
        encima le pedia que tocara de nuevo un boton que ya habia tocado.

        Lo que corresponde es esperar: se arma un reintento para el proximo toque
        en cualquier parte, y en una consola remota el proximo toque llega
        enseguida. El usuario no tiene que hacer nada distinto de lo que ya iba a
        hacer.
      */
      if (!conGesto) {
        // Sin gesto no se apaga nada ni se avisa: se queda esperando el proximo
        // toque, que en una consola llega enseguida.
        this.armarReintento()
        return
      }

      this.sonidoDeseado = false
      this.opciones.onSonidoBloqueado(motivo)
    }

    const alPausar = () => {
      // UNA PAUSA NO ES SIEMPRE UN RECHAZO. Sacar un elemento del documento lo
      // pausa por especificacion, y la biblioteca saca el suyo cada vez que el
      // huesped deja de emitir. Confundir eso con un bloqueo apagaba el sonido
      // solo, en el momento en que la VM se quedaba callada.
      if (!audio.isConnected) { cerrar(); return }
      rendirse(`pausa: ${this.diagnosticarSonido().detalle}`)
    }

    const cerrar = () => {
      audio.removeEventListener('pause', alPausar)
      window.clearTimeout(temporizador)
    }
    const temporizador = window.setTimeout(cerrar, 800)
    audio.addEventListener('pause', alPausar)

    /*
      PRIMERO EL SONIDO, DESPUES `play()`. El orden es todo el arreglo.

      Al reves -- reproducir callado y despues quitar el silencio -- el navegador
      ve un elemento que ya estaba sonando y que se vuelve audible solo, que es
      literalmente la definicion de reproduccion automatica con sonido, y lo
      frena. Asi, en cambio, ve un elemento en pausa al que un toque del usuario
      le da `play()` con el sonido puesto: eso no es autoplay y nadie lo bloquea.
    */
    audio.muted = false
    audio.play().catch((err: unknown) => {
      // `AbortError` es "te interrumpi otra reproduccion", no "no te dejo".
      const nombre = err && typeof err === 'object' && 'name' in err ? String((err as Error).name) : 'rechazo'
      if (nombre !== 'AbortError') rendirse(nombre)
    })
  }

  /**
   * Espera el próximo toque en cualquier parte y ahí reintenta.
   *
   * Un toque en el escritorio de adentro, en un botón de la barra, en cualquier
   * lado: alcanza con que exista, porque lo que el navegador exige es que la
   * reproducción arranque durante un gesto del usuario, no que el gesto sea
   * sobre el botón de sonido.
   *
   * Va en la fase de captura para que llegue igual aunque alguien detenga el
   * evento, y se desarma sola en cuanto se usa.
   */
  private reintentoConGesto: ((e: Event) => void) | null = null

  private armarReintento () {
    if (this.reintentoConGesto) return
    const alTocar = () => {
      this.desarmarReintento()
      const audio = this.elementoDeAudio
      if (audio && this.sonidoDeseado && audio.muted) this.quitarElSilencio(audio, true)
    }
    this.reintentoConGesto = alTocar
    document.addEventListener('pointerdown', alTocar, true)
  }

  private desarmarReintento () {
    if (!this.reintentoConGesto) return
    document.removeEventListener('pointerdown', this.reintentoConGesto, true)
    this.reintentoConGesto = null
  }

  private vigilarAudio () {
    const contenedor = document.getElementById(this.mountId)
    if (!contenedor) return
    this.aplicarSonido()
    this.observador = new MutationObserver(() => this.aplicarSonido())
    // Toda la sesión y no 30 segundos: el elemento se crea y se destruye con
    // cada tanda de sonido, así que hay que estar mirando siempre.
    this.observador.observe(contenedor, { childList: true })
  }

  /**
   * Por qué no se escucha, cuando el sonido está encendido y no se escucha.
   *
   * Existe porque el silencio no tiene sintoma: el boton queda encendido, no hay
   * ningun cartel, y desde un telefono no hay consola del navegador donde mirar.
   * Cada estado manda a un lugar distinto -- la VM, el permiso del navegador, o
   * el decodificador -- y sin esto los tres se ven igual.
   *
   * - `silencio`: no hay elemento, o sea que la VM no esta emitiendo nada.
   * - `bloqueado`: el elemento existe y esta en pausa. El navegador no dejo.
   * - `sin-datos`: esta reproduciendo pero no tiene nada que reproducir. El
   *   canal llega y el navegador no lo pudo decodificar.
   * - `sonando`: todo bien.
   */
  diagnosticarSonido (): {
    estado: 'silencio' | 'bloqueado' | 'sin-datos' | 'sonando' | 'esperando-toque' | 'sin-volumen' | 'silenciado-adentro'
    detalle: string
  } {
    const audio = this.elementoDeAudio
    if (!audio) return { estado: 'silencio', detalle: '' }

    const detalle = `red ${audio.networkState}, listo ${audio.readyState},`
      + ` buffers ${audio.buffered.length}${audio.error ? `, error ${audio.error.code}` : ''}`
      + `${audio.muted ? ', en silencio' : ''}, volumen ${Math.round(audio.volume * 100)}%`
      + `, huesped ${this.silencioDelHuesped ? 'silenciado' : `${Math.round(this.volumenDelHuesped * 100)}%`}`

    // EL ORDEN IMPORTA. Un elemento que no pudo decodificar tambien queda en
    // pausa, y llamar a eso «el navegador bloqueo el sonido» manda a revisar los
    // permisos cuando el problema es el codec. Solo es bloqueo si el elemento
    // TIENE con que reproducir y aun asi esta parado.
    /*
      EL SILENCIO DEL HUESPED SE DICE, NO SE ESCONDE.

      Estaba puesto como «no hay nada roto que informar», y era el peor de los
      casos posibles: el boton encendido, el audio llegando, y ni un cartel. Que
      no haya nada roto no quiere decir que no haya nada que explicar -- desde
      afuera esto se ve exactamente igual que un audio que no anda, y el usuario
      no tiene forma de saber que lo que falta esta adentro de la VM.

      Y es doblemente importante desde que el panel respeta el volumen de
      adentro: antes este estado no existia.
    */
    if (this.silencioDelHuesped) return { estado: 'silenciado-adentro', detalle }
    if (audio.error) return { estado: 'sin-datos', detalle }
    if (audio.readyState < 2 || audio.buffered.length === 0) return { estado: 'sin-datos', detalle }
    // Esperando un toque no es lo mismo que bloqueado: no hay nada roto y el
    // usuario no tiene que decidir nada, solo seguir usando la consola.
    if (audio.muted && this.reintentoConGesto) return { estado: 'esperando-toque', detalle }
    if (audio.paused || audio.muted) return { estado: 'bloqueado', detalle }
    // Todo bien salvo que no se escucha: el huesped dice tener el volumen en
    // cero. Es un caso aparte porque se arregla adentro de la VM, no aca, y
    // porque sin decirlo se ve identico a que el audio este roto.
    if (audio.volume === 0) return { estado: 'sin-volumen', detalle }
    return { estado: 'sonando', detalle }
  }

  /**
   * Enciende o apaga el sonido, y dice QUE PASO.
   *
   * Sobre pedir permiso: **para REPRODUCIR audio no hay ningún permiso que
   * pedirle al navegador**. El permiso existe para el micrófono y la cámara, no
   * para la salida. Lo que hay es la política de autoplay, que exige que la
   * reproducción empiece dentro de un gesto del usuario — y eso es exactamente
   * lo que este método aprovecha al llamarse desde el clic del botón.
   */
  setSonido (encendido: boolean): 'ok' | 'apagado' | 'sin-soporte' | 'en-silencio' {
    if (encendido && !ConsolaRemota.soportaAudio()) return 'sin-soporte'

    this.sonidoDeseado = encendido
    const audio = this.elementoDeAudio

    // Sin elemento no hay nada que hacer AHORA, y tampoco es un error: la VM
    // está en silencio. Queda anotado y se aplica en cuanto suene algo.
    if (!audio) return encendido ? 'en-silencio' : 'apagado'

    audio.volume = this.volumenDelHuesped

    if (!encendido) { audio.muted = true; audio.pause(); return 'apagado' }
    if (this.silencioDelHuesped) { audio.muted = true; return 'ok' }

    /*
      ACA ES DONDE HAY UN GESTO DEL USUARIO, Y ES LO UNICO QUE VALE.

      Quitar el silencio fuera de un toque lo rechazan todos los navegadores. Por
      eso el resto del codigo deja el elemento reproduciendo callado y deja ESTA
      llamada -- la del boton -- como el unico lugar donde se le saca el silencio.

      No se espera ningun `play()`: la promesa de `play()` sobre un elemento sin
      datos queda pendiente para siempre, ni resuelve ni rechaza. Esperandola,
      este metodo no volvia nunca y el boton parecia muerto.
    */
    this.quitarElSilencio(audio, true)
    return 'ok'
  }

  /**
   * Si el navegador puede reproducir el audio de la consola.
   *
   * Es la misma comprobación que hace el cliente antes de anunciar la capacidad
   * de Opus, y la que decide si el servidor abre el canal.
   *
   * El caso real que esto separa: **Safari en iPhone no expone `MediaSource`**
   * (usa `ManagedMediaSource`), así que ahí no hay audio y no es culpa de la VM
   * ni del panel.
   */
  static soportaAudio (): boolean {
    if (typeof window === 'undefined' || !('MediaSource' in window)) return false
    return MediaSource.isTypeSupported('audio/webm; codecs="opus"')
  }

}
