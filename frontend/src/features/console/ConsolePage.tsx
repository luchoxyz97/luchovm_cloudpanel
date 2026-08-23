import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useParams, useSearchParams } from 'react-router-dom'
import {
  Box, Stack, Typography, Chip, Button, ToggleButtonGroup, ToggleButton, Alert,
  IconButton, Tooltip, Card, CardContent, Table, TableBody, TableCell, TableRow,
  CircularProgress, Snackbar, useTheme, useMediaQuery
} from '@mui/material'
import KeyboardIcon from '@mui/icons-material/KeyboardOutlined'
import KeyboardCaptureOnIcon from '@mui/icons-material/KeyboardCommandKeyOutlined'
import KeyboardCaptureOffIcon from '@mui/icons-material/KeyboardOptionKeyOutlined'
import RefreshIcon from '@mui/icons-material/RefreshOutlined'
import FullscreenIcon from '@mui/icons-material/FullscreenOutlined'
import FullscreenExitIcon from '@mui/icons-material/FullscreenExitOutlined'
import DownloadIcon from '@mui/icons-material/DownloadOutlined'
import ContentCopyIcon from '@mui/icons-material/ContentCopyOutlined'
import VolumeUpIcon from '@mui/icons-material/VolumeUpOutlined'
import VolumeOffIcon from '@mui/icons-material/VolumeOffOutlined'
import FitScreenIcon from '@mui/icons-material/FitScreenOutlined'
import CloseIcon from '@mui/icons-material/CloseOutlined'
import HelpIcon from '@mui/icons-material/HelpOutlineOutlined'
import TouchAppIcon from '@mui/icons-material/TouchAppOutlined'
import MouseIcon from '@mui/icons-material/MouseOutlined'
import ExpandMoreIcon from '@mui/icons-material/ExpandMore'
import ExpandLessIcon from '@mui/icons-material/ExpandLess'
import { useQuery } from '@tanstack/react-query'
// Sin esta hoja de estilos xterm renderiza las filas superpuestas y la consola
// de texto queda ilegible.
import '@xterm/xterm/css/xterm.css'
import { vmsApi, type ConnectionInfo } from '../../api/endpoints'
import { OnScreenKeyboard, type KeyboardTarget } from './OnScreenKeyboard'
import { ConsolaRemota } from './spiceClient'
import { crearTargetDeTeclado } from './spiceTarget'
import { soportaCaptura, capturar, liberar } from './capturaDeTeclado'
import {
  instalarGestos, aplicarVista, vistaPara, siguienteEncuadre, resolucionParaLaPantalla,
  type Vista, type Encuadre
} from './spiceTouch'
import { errorMessage } from '../../shared/errorMessage'
import { qk } from '../../shared/queryKeys'
import { useT } from '../../i18n/t'
import { Trans } from '../../i18n/Trans'

type Mode = 'console' | 'serial' | 'rdp'

const VISTA_INICIAL: Vista = { escala: 1, x: 0, y: 0 }

/**
 * Lo que la biblioteca del cliente rotula como error sin serlo.
 *
 * «main: No message handlers for this channel; message 109» sale cada vez que se
 * cambia la resolución, y el texto miente: 109 es AGENT_DATA, que el canal
 * principal sí maneja. Lo que no maneja es el mensaje de adentro. El cliente
 * anuncia la capacidad VD_AGENT_CAP_REPLY, el agente del huésped le contesta con
 * un VD_AGENT_REPLY, y su `handleAgentData` devuelve `false` para todo lo que no
 * sean capacidades o transferencia de archivos. Ese `false` sube hasta
 * `process_message`, que lo reporta como si el canal entero no supiera qué hacer.
 *
 * O sea: una función no implementada disfrazada de error. Va al mismo cajón que
 * las advertencias, y se filtra acá y no en la biblioteca.
 *
 * El otro es «Channel type 6 not implemented». El 6 es el canal de MICROFONO,
 * que el servidor ofrece por tener placa de sonido y que el cliente no
 * implementa. Mandar audio desde el navegador hacia la VM nunca estuvo en el
 * alcance, así que tampoco es una falta: es una función que no existe avisando
 * de sí misma, una vez por conexión.
 */
const RUIDO_DEL_CLIENTE = /No message handlers for this channel|Channel type \d+ not implemented/

/**
 * Consola de la VM. Se abre en una ventana aparte (`window.open` desde el
 * detalle de la VM) y no dentro del layout del panel: una consola remota
 * necesita toda la pantalla, se la quiere dejar abierta mientras se navega el
 * panel, y el teclado físico tiene que ir a la VM y no a la aplicación.
 *
 * Detalle crítico de implementación, y sigue valiendo: el contenedor donde monta
 * el cliente NO puede tener hijos manejados por React. Antes el mismo <Box>
 * llevaba el lienzo y un <Typography> de "sin conexión" como hijo JSX; al
 * terminar de conectar, el re-render de React reconciliaba ese subárbol y
 * borraba el lienzo recién creado → la consola quedaba en negro. Por eso el
 * cartel de estado va como hermano superpuesto y el div de montaje queda
 * siempre vacío para React.
 */
export function ConsolePage () {
  const t = useT()
  // Los colores del visor viven en `palette.console` y valen lo mismo en los
  // siete temas: es una excepción de VALOR (el marco tiene que quedar oscuro
  // para que lo único brillante sea la pantalla del huésped), no de ubicación.
  const theme = useTheme()
  /**
   * Si el que maneja esto es un DEDO, que no es lo mismo que una pantalla chica.
   *
   * Los controles táctiles estaban colgados del ancho, y un teléfono apaisado
   * mide más de 600 px: al girarlo desaparecían el cambio de modo y la ayuda de
   * gestos, justo cuando siguen haciendo tanta falta como antes. El ancho dice
   * cuánto lugar hay; `pointer: coarse` dice con qué se está tocando, que es lo
   * que estas dos cosas necesitan saber.
   */
  const esTactil = useMediaQuery('(pointer: coarse)')
  const { id } = useParams()
  const vmId = Number(id)
  const [params] = useSearchParams()

  const [mode, setMode] = useState<Mode>((params.get('kind') as Mode) || 'console')
  const [status, setStatus] = useState<'idle' | 'connecting' | 'connected' | 'error'>('idle')
  const [error, setError] = useState<string | null>(null)
  const [showKeyboard, setShowKeyboard] = useState(false)
  const [copied, setCopied] = useState(false)
  const [isFullscreen, setIsFullscreen] = useState(false)
  /**
   * Si el teclado físico está capturado: los atajos que el navegador se queda
   * (`Ctrl+W`, `Ctrl+T`, `Escape`, `F11`…) están yendo al huésped.
   *
   * Es estado observado y no una preferencia: lo enciende y lo apaga entrar y
   * salir de pantalla completa, que es la única condición bajo la cual el
   * navegador entrega esas teclas. Ver `capturaDeTeclado.ts`.
   */
  const [capturando, setCapturando] = useState(false)

  /**
   * Si en ESTE aparato tiene sentido capturar el teclado.
   *
   * Las dos mitades de la pregunta, y hacen falta las dos: que el navegador
   * tenga la API (Chromium sí, Firefox y Safari no) y que haya un teclado
   * físico del otro lado. Lo segundo se decide por `pointer: coarse` —con qué se
   * está tocando— y no por el ancho: un teléfono apaisado es ancho y sigue sin
   * tener teclas, y pedirle una captura de teclado a un dedo es pedir nada.
   */
  const puedeCapturar = !esTactil && soportaCaptura()
  const [sonando, setSonando] = useState(false)
  /** Se encendió el sonido pero la VM no está emitiendo nada todavía. */
  const [avisoSilencio, setAvisoSilencio] = useState(false)
  /**
   * La ayuda de gestos, que se cierra y no vuelve.
   *
   * Se recuerda en el aparato: los gestos se aprenden una vez, y a partir de ahí
   * la franja solo le come alto a la consola justo donde el alto es lo que
   * falta. Vuelve desde el botón de la barra.
   */
  const [mostrarAyuda, setMostrarAyuda] = useState(() => localStorage.getItem('consola.ayudaGestos') !== 'oculta')
  /** Lo último que el cliente tuvo para decir por su cuenta. */
  const [mensajeCliente, setMensajeCliente] = useState<string | null>(null)
  const [hayAgente, setHayAgente] = useState(false)
  /**
   * El aviso de que falta el agente de escritorio, que se cierra y no vuelve.
   *
   * Era el UNICO de la pila de abajo sin `onClose` --- error, sonido y mensajes
   * del cliente ya lo tenian --- y encima es el mas persistente: los otros
   * aparecen ante un hecho puntual, este esta desde que conecta hasta que
   * alguien instale el agente adentro de la VM. O sea que sobre una plantilla a
   * medio armar no se va nunca, y le come alto justo cuando se abre el teclado
   * en pantalla, que es cuando el alto es lo que falta.
   *
   * Se recuerda en el aparato, con el mismo criterio que la ayuda de gestos: es
   * un dato que se aprende una vez. No lleva boton para traerlo de vuelta ---
   * la ayuda si lo tiene --- porque no es ayuda: lo que informa se ve solo, en
   * cuanto el escritorio deja de seguir el tamaño de la ventana.
   */
  const [avisoAgenteVisible, setAvisoAgenteVisible] = useState(
    () => localStorage.getItem('consola.avisoAgente') !== 'oculto'
  )
  /** El mismo dato para los gestos, que se instalan una sola vez por sesión. */
  const hayAgenteRef = useRef(false)
  /**
   * En pantalla completa la barra se esconde, como hacen los clientes de
   * escritorio remoto de escritorio. Lo que se busca es que la pantalla del
   * huesped ocupe TODO: si la barra se queda, en un monitor de 1080p le come
   * cincuenta píxeles de alto y el escritorio de adentro nunca coincide con el
   * de afuera, que es justo la sensación que se busca.
   */
  const [barraVisible, setBarraVisible] = useState(true)
  /**
   * El alto REAL de la barra, medido.
   *
   * Antes acá había un `2.9rem` a ojo, y funcionaba en una computadora y en
   * ningún teléfono: la barra tiene `flexWrap`, así que en una pantalla angosta
   * se parte en dos o tres renglones y mide el doble o el triple. La lengüeta
   * quedaba en el MEDIO de la barra, tapando justo los botones.
   */
  const [altoDeLaBarra, setAltoDeLaBarra] = useState(0)
  /**
   * Modo mouse: el dedo aprieta el botón izquierdo.
   *
   * Apoyar es apretar, mover es trazar, levantar es soltar. Es el modo con el
   * que la consola se comporta como una computadora: se arrastra un icono, se
   * selecciona texto y se dibuja, todo con un dedo y sin gestos que aprender.
   *
   * EL QUE VIENE PUESTO ES EL TACTIL, con el resto de los gestos ya andando.
   * Estuvo un rato al revés mientras el modo táctil tenía roto el clic, y ahí el
   * modo mouse era lo único que funcionaba; arreglado eso, el que corresponde de
   * arranque es el que se comporta como el teléfono. El modo mouse es para
   * dibujar y para arrastrar largo, y está a un toque.
   *
   * La elección se recuerda en el aparato: es una preferencia de cómo se usa,
   * no un modo de una sola tarea.
   */
  const [modoMouse, setModoMouse] = useState(() => localStorage.getItem('consola.modo') === 'mouse')
  const modoMouseRef = useRef(localStorage.getItem('consola.modo') === 'mouse')
  const gestosRef = useRef<{ soltarTodo: () => void } | null>(null)
  const barraRef = useRef<HTMLDivElement>(null)

  // Refs y no estado: cambiarlos no debe disparar un re-render que remonte el
  // contenedor y mate la sesión.
  const viewportRef = useRef<HTMLDivElement>(null)
  const mountRef = useRef<HTMLDivElement>(null)
  const consolaRef = useRef<ConsolaRemota | null>(null)
  const targetRef = useRef<KeyboardTarget | null>(null)
  const cleanupRef = useRef<(() => void) | null>(null)
  const vistaRef = useRef<Vista>({ ...VISTA_INICIAL })
  /**
   * El encuadre elegido, recordado entre sesiones.
   *
   * Se guarda porque es una preferencia del aparato y no de la VM: el que
   * administra desde el teléfono quiere el mismo encuadre siempre, y volver a
   * elegirlo cada vez que abre una consola es exactamente el tipo de fricción
   * que hace que no se use desde el teléfono.
   */
  const [encuadre, setEncuadre] = useState<Encuadre>(() => {
    const guardado = localStorage.getItem('consola.encuadre')
    if (guardado === 'alto' || guardado === 'ancho' || guardado === 'ajustar') return guardado
    // EN UN TELEFONO EL QUE VIENE POR DEFECTO ES «A LO ALTO», y no es una
    // preferencia estetica: «ajustar» en una pantalla vertical deja el
    // escritorio como una franja ilegible en el medio. Se pregunta por el dedo y
    // no por el ancho: un telefono apaisado sigue siendo un telefono. Nadie quiere eso, asi que
    // no puede ser lo primero que se ve. En una computadora sigue siendo
    // «ajustar», donde si entra entero y ocupa la ventana.
    return window.matchMedia('(pointer: coarse)').matches ? 'alto' : 'ajustar'
  })
  const encuadreRef = useRef<Encuadre>(encuadre)
  /** La revisión de por qué no se escucha, unos segundos después de encender. */
  const revisionSonidoRef = useRef<number | null>(null)

  const mountId = useMemo(() => `consola-${vmId}`, [vmId])
  const mensajesId = useMemo(() => `consola-msg-${vmId}`, [vmId])
  const enConsola = mode === 'console'

  const vmQuery = useQuery({ queryKey: qk.vm(vmId), queryFn: () => vmsApi.get(vmId) })
  const connQuery = useQuery({ queryKey: [...qk.vm(vmId), 'connection'], queryFn: () => vmsApi.connection(vmId) })

  const vm = vmQuery.data
  const conn: ConnectionInfo | undefined = connQuery.data

  useEffect(() => {
    if (vm) document.title = `${vm.name} — consola`
  }, [vm])

  const setVista = useCallback((v: Vista) => {
    vistaRef.current = v
    if (mountRef.current) aplicarVista(mountRef.current, v)
  }, [])

  /**
   * Encuadra el lienzo en el marco según el modo elegido.
   *
   * Lee el encuadre de una ref y no del estado a propósito: esta función la
   * llaman el `ResizeObserver` y el doble toque, y si dependiera del estado se
   * volvería a crear con cada cambio y reinstalaría los dos observadores.
   */
  const ajustar = useCallback(() => {
    const marco = viewportRef.current
    const lienzo = mountRef.current?.querySelector('canvas')
    if (!marco || !lienzo) return setVista({ ...VISTA_INICIAL })
    setVista(vistaPara(
      encuadreRef.current,
      { ancho: marco.clientWidth, alto: marco.clientHeight },
      { ancho: lienzo.width, alto: lienzo.height }
    ))
  }, [setVista])

  /**
   * Mide la barra para que la lengüeta se le pegue justo debajo.
   *
   * Un `ResizeObserver` y no una medición al montar: la barra cambia de alto
   * sola -- al girar el teléfono, al aparecer un botón, al cambiar de pestaña --
   * y una medición vieja deja la lengüeta flotando en el aire o encima.
   */
  useEffect(() => {
    const barra = barraRef.current
    if (!barra) return
    const medir = () => setAltoDeLaBarra(barra.getBoundingClientRect().height)
    medir()
    const observador = new ResizeObserver(medir)
    observador.observe(barra)
    return () => observador.disconnect()
  }, [isFullscreen, mode, status])

  /**
   * La pantalla del teléfono no se apaga mientras la consola está abierta.
   *
   * Es de las cosas que más delatan que esto es una página: uno está mirando el
   * escritorio, no toca la pantalla por treinta segundos, y el teléfono la apaga
   * como si estuviera leyendo texto. Un escritorio remoto de verdad no hace eso.
   *
   * El permiso se pierde si la pestaña pasa a segundo plano, así que se vuelve a
   * pedir al volver. No está en todos los navegadores y no importa: donde no
   * está, se comporta como antes.
   */
  useEffect(() => {
    if (!enConsola || status !== 'connected') return
    let candado: { release: () => Promise<void> } | null = null
    let vivo = true

    const pedir = async () => {
      try {
        const wl = (navigator as any).wakeLock
        if (!wl || !vivo || document.visibilityState !== 'visible') return
        candado = await wl.request('screen')
      } catch { /* el navegador puede negarlo; no es un error del panel */ }
    }
    pedir()
    document.addEventListener('visibilitychange', pedir)

    return () => {
      vivo = false
      document.removeEventListener('visibilitychange', pedir)
      candado?.release().catch(() => { /* ya soltado */ })
    }
  }, [enConsola, status])

  /**
   * Cambia entre modo táctil y modo mouse, soltando lo que haya apretado.
   *
   * Soltar primero no es prolijidad: el botón apretado es estado ADENTRO del
   * huésped, y el gesto que lo iba a soltar deja de existir al cambiar de modo.
   * Sin esto, el huésped se quedaba con el botón izquierdo apretado para
   * siempre, y a partir de ahí cada movimiento del dedo seleccionaba, movía
   * iconos o dibujaba. No parecía «no anda el arrastre»: parecía que la consola
   * había enloquecido.
   */
  const alternarModoMouse = useCallback(() => {
    gestosRef.current?.soltarTodo()
    setModoMouse((v) => {
      modoMouseRef.current = !v
      localStorage.setItem('consola.modo', v ? 'tactil' : 'mouse')
      return !v
    })
  }, [])

  const ocultarAyuda = useCallback(() => {
    localStorage.setItem('consola.ayudaGestos', 'oculta')
    setMostrarAyuda(false)
  }, [])

  const alternarAyuda = useCallback(() => {
    setMostrarAyuda((v) => {
      localStorage.setItem('consola.ayudaGestos', v ? 'oculta' : 'visible')
      return !v
    })
  }, [])

  const cambiarEncuadre = useCallback(() => {
    // Con agente no se cicla: los tres encuadres dan el mismo resultado porque la
    // pantalla del huésped ya tiene la forma del marco. Ahí el botón hace una
    // sola cosa, que es la que se le pide: volver a encuadrar.
    if (!hayAgenteRef.current) {
      const proximo = siguienteEncuadre(encuadreRef.current)
      encuadreRef.current = proximo
      setEncuadre(proximo)
      localStorage.setItem('consola.encuadre', proximo)
    }
    ajustar()
  }, [ajustar])

  /** Corta la sesión actual y deja el contenedor limpio para la siguiente. */
  const teardown = useCallback(() => {
    cleanupRef.current?.()
    cleanupRef.current = null
    consolaRef.current?.stop()
    consolaRef.current = null
    targetRef.current = null
    if (mountRef.current) {
      mountRef.current.innerHTML = ''
      mountRef.current.style.height = ''
    }
    vistaRef.current = { ...VISTA_INICIAL }
    setStatus('idle')
    setSonando(false)
    setAvisoSilencio(false)
    setMensajeCliente(null)
    hayAgenteRef.current = false
    setHayAgente(false)
  }, [])

  const connect = useCallback(async () => {
    // El desmontaje va PRIMERO y para cualquier modo, incluido RDP. Antes esta
    // funcion salia por la puerta de atras al ver `rdp` y la sesion de consola
    // quedaba viva: sus canales abiertos, su audio sonando y su lienzo colgado
    // del contenedor. Cambiar de pestaña tiene que cerrar lo anterior, siempre.
    teardown()
    if (mode === 'rdp') return
    setError(null)
    setStatus('connecting')

    try {
      const { ws_url: wsUrl } = await vmsApi.consoleTicket(vmId, mode)
      const container = mountRef.current
      const viewport = viewportRef.current
      if (!container || !viewport) return

      if (mode === 'console') {
        const consola = new ConsolaRemota({
          uri: wsUrl,
          mountId,
          mensajesId,
          onConnected: () => { setStatus('connected'); ajustar() },
          onDisconnected: (limpio) => { setStatus('idle'); if (!limpio) setError(t('console.dropped')) },
          onError: () => { setStatus('error'); setError(t('console.rejected')) },
          onAgent: () => { hayAgenteRef.current = true; setHayAgente(true); pedirResolucion() },
          onSonidoBloqueado: (motivo: string) => {
            setSonando(false)
            setAvisoSilencio(false)
            // El motivo va en el cartel: «pausa» y «NotAllowedError» mandan a
            // lugares distintos, y desde un telefono no hay otra forma de saber
            // cual de los dos fue.
            setError(t('console.soundBlocked', { motivo }))
          }
        })
        consola.connect()
        consolaRef.current = consola
        targetRef.current = crearTargetDeTeclado({
          get inputs () { return (consola as unknown as { listo: boolean }).listo ? { state: 'ready' } : undefined },
          sendKeyScancode: (sc, down) => consola.sendKeyScancode(sc, down),
          sendCtrlAltDel: () => consola.sendCtrlAltDel()
        })

        // Los gestos van sobre el MARCO y no sobre el lienzo: el lienzo se mueve
        // y se escala, y un oyente sobre algo que se transforma recibe
        // coordenadas que hay que deshacer dos veces.
        const gestos = instalarGestos({
          viewport,
          lienzo: container,
          getVista: () => vistaRef.current,
          modoMouse: () => modoMouseRef.current,
          rueda: (deltaY: number) => {
            const canvas = mountRef.current?.querySelector('canvas')
            if (!canvas) return
            canvas.dispatchEvent(new WheelEvent('wheel', { deltaY, bubbles: true, cancelable: true }))
          },
          setVista,
          emitir: (tipo, x, y, boton) => {
            const canvas = container.querySelector('canvas')
            if (!canvas) return
            const ev = new MouseEvent(tipo, { bubbles: true, cancelable: true, button: boton, buttons: tipo === 'mousedown' ? (boton === 2 ? 2 : 1) : 0 })
            // `offsetX`/`offsetY` se definen a mano: son de solo lectura y es lo
            // que el cliente lee para saber dónde está el puntero. Dejar que el
            // navegador los derive de `clientX` obligaría a confiar en cómo cada
            // uno invierte la transformación CSS del lienzo.
            //
            // REDONDEADOS, y no es cosmético: la posición viaja como entero
            // (`setUint32` en `spicemsg.js`), y un entero se queda con la parte
            // baja --- 10,9 se manda como 10 ---. Cuando el lienzo va escalado,
            // ese píxel de menos se multiplica por 1/escala, y el resultado es
            // un puntero «un toque desviado» que se nota más cuanto más lejos
            // del origen se toque.
            Object.defineProperty(ev, 'offsetX', { get: () => Math.round(x) })
            Object.defineProperty(ev, 'offsetY', { get: () => Math.round(y) })
            canvas.dispatchEvent(ev)
          }
        })

        // El cambio de tamaño NO se escucha acá: lo cubren los `ResizeObserver`
        // de más abajo, que además ven lo que `window.resize` no ve -- abrir el
        // teclado en pantalla, por ejemplo.
        gestosRef.current = gestos
        cleanupRef.current = gestos.desinstalar
      } else {
        const [{ Terminal }, { FitAddon }] = await Promise.all([
          import('@xterm/xterm'),
          import('@xterm/addon-fit')
        ])
        const term = new Terminal({
          convertEol: true,
          cursorBlink: true,
          fontSize: 14,
          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
          theme: { background: theme.palette.console.terminal }
        })
        const fit = new FitAddon()
        term.loadAddon(fit)
        term.open(container)
        fit.fit()

        const socket = new WebSocket(wsUrl)
        socket.onopen = () => {
          setStatus('connected')
          term.focus()
          // Un Enter inicial fuerza al getty a redibujar el prompt: si no, la
          // consola serie queda en blanco hasta que el usuario toque una tecla
          // y parece que no conectó.
          socket.send('\r')
        }
        socket.onmessage = (ev) => term.write(typeof ev.data === 'string' ? ev.data : '')
        socket.onerror = () => { setStatus('error'); setError(t('console.textFailed')) }
        socket.onclose = () => setStatus('idle')
        term.onData((data) => { if (socket.readyState === WebSocket.OPEN) socket.send(data) })

        const onResize = () => { try { fit.fit() } catch { /* contenedor oculto */ } }
        window.addEventListener('resize', onResize)

        cleanupRef.current = () => {
          window.removeEventListener('resize', onResize)
          try { socket.close() } catch { /* ya cerrado */ }
          term.dispose()
        }
      }
    } catch (e) {
      setStatus('error')
      setError(errorMessage(e, t('console.openFailed')))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, vmId, mountId, teardown, ajustar, setVista])

  /**
   * Le pide al huésped que se ponga con la forma de la pantalla.
   *
   * EN UN TELEFONO ESTO ES LO QUE IMPORTA, mucho más que el encuadre. Encuadrar
   * mueve el escritorio dentro del marco, pero no le cambia la FORMA: uno
   * apaisado dentro de una pantalla vertical va a sobrar por los costados o a
   * faltar arriba y abajo, se lo acomode como se lo acomode.
   *
   * Así que no se acomoda un escritorio apaisado: se le pide al huésped que se
   * ponga **vertical**, que es lo que hace Escritorio Remoto de Android. Windows
   * se reordena y a partir de ahí llena la pantalla del teléfono, sin bordes,
   * sin escalar y sin nada que arrastrar. Al girar el teléfono se vuelve a pedir.
   *
   * Antes acá había una resolución fija de 1280x720 para pantallas chicas, y era
   * la causa de la franja apaisada en el medio del teléfono.
   */
  const pedirResolucion = useCallback(() => {
    const consola = consolaRef.current
    const marco = viewportRef.current
    if (!consola || !marco) return
    const r = resolucionParaLaPantalla(marco.clientWidth, marco.clientHeight)
    consola.resize(r.ancho, r.alto)
    // No hace falta encuadrar acá: cuando el huésped acepte la resolución, el
    // lienzo cambia de tamaño y el observador de abajo lo encuadra solo. Antes
    // esto era un `setTimeout` de 400 ms adivinando cuánto tarda el huésped.
  }, [])

  // Conecta al entrar y cada vez que se cambia de pestaña. El cleanup del
  // efecto es lo que garantiza que no queden dos sesiones vivas a la vez.
  useEffect(() => {
    connect()
    // `teardown` y no solo el cleanup: hay que soltar TODO -- la conexion, el
    // adaptador del teclado, los gestos y el contenido del contenedor --, o al
    // volver a la pestaña de consola quedarian dos sesiones vivas.
    return teardown
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, vmId])

  const rdpMethod = conn?.methods.find((m) => m.type === 'rdp')
  const serialMethod = conn?.methods.find((m) => m.type === 'serial')
  // Que el método EXISTA para este sistema operativo, que es lo que decide si
  // la pestaña se ve.
  const availableModes: Mode[] = ['console', ...(serialMethod ? ['serial' as Mode] : []), ...(rdpMethod ? ['rdp' as Mode] : [])]

  // Y aparte: si HAY POR DÓNDE. Un RDP contra una VM sin IP pública no tiene
  // destino —el backend ya contesta `available: false`, `host: null` y una nota
  // que lo explica— y esta pantalla lo ignoraba: mostraba la dirección como
  // `:3389` y un botón de descarga que disparaba un 400 que nadie veía.
  //
  // Se grisa en vez de esconderse, que es el criterio del resto del panel.
  const rdpAlcanzable = Boolean(rdpMethod?.available)

  // Si el SO detectado no ofrece el modo activo (ej. RDP en una VM Linux), se
  // vuelve a la consola en vez de mostrar una pestaña rota.
  useEffect(() => {
    if (conn && !availableModes.includes(mode)) setMode('console')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conn])

  /**
   * Reencuadre automático.
   *
   * Encuadrar a mano es lo que hacía incómodo abrir el teclado en pantalla: la
   * consola quedaba cortada y había que apretar «Ajustar». Y no es solo el
   * teclado — pasa igual al rotar el teléfono, al entrar a pantalla completa, y
   * cuando el huésped cambia de resolución.
   *
   * Los cuatro casos son lo mismo mirado de cerca: **algo cambió de tamaño**. Un
   * `ResizeObserver` sobre el marco los cubre a todos, incluidos los que ni
   * siquiera disparan un `resize` de ventana, que es justamente el del teclado.
   *
   * El segundo observador mira el LIENZO: cuando el huésped acepta un cambio de
   * resolución, el tamaño lo cambia el cliente por su cuenta y no hay evento del
   * navegador que lo anuncie.
   *
   * No hay bucle: `ajustar` aplica una transformación CSS, y las
   * transformaciones no cambian la caja de contenido que el observador mira.
   */
  useEffect(() => {
    if (!enConsola) return
    const marco = viewportRef.current
    const contenedor = mountRef.current
    if (!marco || !contenedor) return

    let pendiente = 0
    const reencuadrar = () => {
      // Un cuadro de gracia: el observador puede dispararse en mitad del
      // relayout, y medir ahí da el tamaño de antes.
      window.cancelAnimationFrame(pendiente)
      pendiente = window.requestAnimationFrame(ajustar)
    }

    const observadorDelMarco = new ResizeObserver(reencuadrar)
    observadorDelMarco.observe(marco)

    const observadorDelLienzo = new ResizeObserver(reencuadrar)
    observadorDelLienzo.observe(contenedor)

    return () => {
      window.cancelAnimationFrame(pendiente)
      observadorDelMarco.disconnect()
      observadorDelLienzo.disconnect()
    }
  }, [enConsola, ajustar, status])

  /**
   * Y en una pantalla ancha, además de encuadrar, se le pide al huésped la
   * resolución nueva: ahí el objetivo no es que la pantalla entre sino que ocupe
   * la ventana exacta, sin bordes ni escalado.
   *
   * Esto escucha la VENTANA y no el marco, y la diferencia importa: abrir el
   * teclado en pantalla también achica el marco, y pedirle al huésped que se
   * achique por eso le reordenaría los iconos del escritorio cada vez que se
   * abre y se cierra el teclado. Ahí lo que corresponde es **encuadrar** —que ya
   * lo hace el observador de arriba—, no cambiarle la resolución.
   *
   * Con rebote de 250 ms porque arrastrar el borde de una ventana dispara
   * decenas de eventos y cada uno es un pedido al agente del huésped.
   */
  useEffect(() => {
    if (!enConsola || status !== 'connected') return

    let temporizador = 0
    const alCambiarLaVentana = () => {
      window.clearTimeout(temporizador)
      temporizador = window.setTimeout(pedirResolucion, 250)
    }
    window.addEventListener('resize', alCambiarLaVentana)
    document.addEventListener('fullscreenchange', alCambiarLaVentana)
    return () => {
      window.clearTimeout(temporizador)
      window.removeEventListener('resize', alCambiarLaVentana)
      document.removeEventListener('fullscreenchange', alCambiarLaVentana)
    }
  }, [enConsola, status, pedirResolucion])

  // El estado de pantalla completa sale del EVENTO del navegador y nunca del
  // clic. Se entra y se sale también por fuera del botón —con ESC y con F11—,
  // así que si el icono se actualizara en el handler quedaría mintiendo apenas
  // el usuario use el teclado.
  //
  // (Decía que ESC y F11 «no se pueden interceptar». Con la captura de teclado
  // puesta sí se pueden, y de hecho se interceptan: van al huésped. Pero eso no
  // cambia el argumento, lo refuerza —con la captura, ESC deja de salir de
  // pantalla completa con un toque y pasa a hacerlo si se lo mantiene apretado,
  // que es otro camino más que no pasa por nuestro botón—.)
  useEffect(() => {
    const sync = () => {
      const completa = Boolean(document.fullscreenElement)
      setIsFullscreen(completa)
      // Entrar la esconde y salir la devuelve. Fuera de pantalla completa la
      // barra siempre se ve: ahí no molesta y esconderla obligaría a descubrir
      // un gesto para algo que no hacía falta.
      setBarraVisible(!completa)

      // Y de paso, el teclado físico. La captura sólo RIGE en pantalla completa
      // —es condición del navegador, no una decisión de acá— así que este evento
      // es exactamente el momento de pedirla y de soltarla. Ver
      // `capturaDeTeclado.ts`.
      //
      // Se cuelga del evento y no del botón por el mismo motivo que el ícono: a
      // pantalla completa se entra y se sale también con F11, y una captura
      // atada al clic quedaría puesta sobre una ventana que ya no lo está.
      if (!puedeCapturar) return
      if (completa) capturar().then(setCapturando)
      else { liberar(); setCapturando(false) }
    }
    document.addEventListener('fullscreenchange', sync)
    sync()
    return () => {
      document.removeEventListener('fullscreenchange', sync)
      // Al desmontar se suelta igual: el navegador la suelta solo al salir de
      // pantalla completa, pero cerrar la pestaña con la captura puesta no es un
      // camino del que convenga depender.
      liberar()
    }
  }, [puedeCapturar])

  /**
   * Devolverle el foco al lienzo.
   *
   * El cliente de SPICE cuelga sus oyentes de teclado DEL LIENZO
   * (`vendor/spice-html5/display.js`), no del documento. O sea que el teclado
   * físico llega al huésped solamente mientras el lienzo tenga el foco —y lo
   * pierde con cada clic en la barra: apretar «pantalla completa» o «sonido»
   * dejaba el foco en el botón, y a partir de ahí no entraba una tecla hasta que
   * el usuario volvía a hacer clic sobre la pantalla. Es la clase de falla que se
   * lee como «se colgó la consola».
   */
  const enfocarLienzo = useCallback(() => {
    const lienzo = mountRef.current?.querySelector('canvas')
    if (lienzo instanceof HTMLCanvasElement) lienzo.focus()
  }, [])

  const toggleFullscreen = useCallback(() => {
    // Las dos devuelven una Promise: sin `.catch` un rechazo del navegador
    // (gesto no válido, permiso denegado) queda como unhandled rejection.
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {})
    else document.documentElement.requestFullscreen().catch(() => {})
    // El clic dejó el foco en el botón: sin esto la consola queda sin teclado
    // justo después de agrandarla, que es cuando más se va a escribir.
    enfocarLienzo()
  }, [enfocarLienzo])

  /**
   * El botón de sonido ES el gesto que la política de autoplay exige. Por eso
   * arranca en silencio: no es una preferencia, es la única forma de que el
   * navegador deje sonar algo.
   */
  /**
   * Lo que el cliente escribe en su propio canal de errores.
   *
   * Sin esto sus diagnósticos —«no hay códec», «la fuente de audio se cerró
   * sola»— iban solo a la consola del navegador, que en un teléfono no existe.
   *
   * Se le suma lo que ni siquiera pasa por ahí: una excepción que escape de uno
   * de sus oyentes de evento no la registra nadie. Escucharla desde `window` es
   * lo que evita tener que meterle un `try/catch` a la biblioteca — que fue
   * exactamente lo que hubo que hacer para encontrar el bug del audio, y que
   * así deja de ser necesario.
   */
  useEffect(() => {
    if (!enConsola) return
    const div = document.getElementById(mensajesId)
    if (!div) return
    const obs = new MutationObserver(() => {
      // Solo los ERRORES, y ni siquiera todos. La biblioteca escribe tambien
      // advertencias -- «Unimplemented function 106 (Multi Media Time)» y
      // parecidas -- que son ruido normal de su implementacion parcial, y algun
      // error que en realidad es una advertencia mal rotulada (RUIDO_DEL_CLIENTE).
      // Mostrarlas es entrenar a ignorar el cartel, y despues no se lee el que
      // si importa.
      const errores = Array.from(div.querySelectorAll('p.spice-message-error'))
        .map((p) => p.textContent?.trim() ?? '')
        .filter((texto) => texto && !RUIDO_DEL_CLIENTE.test(texto))
      const ultimo = errores[errores.length - 1]
      if (ultimo) setMensajeCliente(ultimo)
    })
    obs.observe(div, { childList: true })

    const alError = (e: ErrorEvent) => {
      // Solo lo que viene de la biblioteca: el resto de la página no es asunto
      // de este cartel.
      if (!e.filename || !e.filename.includes('consola-cliente')) return
      setMensajeCliente(`${e.message}${e.lineno ? ` (línea ${e.lineno})` : ''}`)
    }
    window.addEventListener('error', alError)

    return () => { obs.disconnect(); window.removeEventListener('error', alError) }
  }, [enConsola, mensajesId, status])

  const alternarSonido = useCallback(() => {
    const consola = consolaRef.current
    if (!consola) return

    const r = consola.setSonido(!sonando)
    // `en-silencio` cuenta como encendido: la VM no está emitiendo nada en este
    // momento, la intención quedó anotada y se aplica en cuanto suene algo. Que
    // el botón volviera a apagarse ahí sería mentirle al usuario, que hizo bien
    // en apretarlo.
    setSonando(r === 'ok' || r === 'en-silencio')

    // Cada motivo tiene su propio texto: antes los tres decían «este navegador
    // no puede», que en dos de los tres casos era falso y mandaba a mirar donde
    // no era.
    if (r === 'sin-soporte') setError(t('console.soundUnsupported'))
    else setError(null)
    setAvisoSilencio(r === 'en-silencio')

    /*
      VOLVER A MIRAR UNOS SEGUNDOS DESPUES.

      Encender el sonido no garantiza nada: el navegador puede aceptar el
      `play()` y despues no reproducir. Y eso no tiene sintoma -- el boton queda
      encendido, no salta ningun cartel -- asi que desde el telefono el silencio
      es indistinguible de una VM callada.

      Es una sola revision y no un sondeo: alcanza para saber en cual de los tres
      lugares esta el problema, y no re-dibuja la pantalla cada segundo.
    */
    if (revisionSonidoRef.current) window.clearTimeout(revisionSonidoRef.current)
    if (r !== 'ok' && r !== 'en-silencio') return

    revisionSonidoRef.current = window.setTimeout(() => {
      const diagnostico = consolaRef.current?.diagnosticarSonido()
      if (!diagnostico || diagnostico.estado === 'sonando') return

      if (diagnostico.estado === 'silencio') { setAvisoSilencio(true); return }

      // El navegador todavia no dejo arrancar, pero el proximo toque en
      // cualquier parte lo destraba solo. No hay nada que decidir: se avisa y
      // listo, y el boton se queda encendido porque la intencion sigue en pie.
      if (diagnostico.estado === 'esperando-toque') {
        setAvisoSilencio(false)
        setError(t('console.soundNeedsTap'))
        return
      }

      // Se arregla adentro de la VM y no aca.
      if (diagnostico.estado === 'silenciado-adentro') {
        setAvisoSilencio(false)
        setError(t('console.soundGuestMuted'))
        return
      }

      if (diagnostico.estado === 'sin-volumen') {
        setAvisoSilencio(false)
        setError(t('console.soundGuestVolumeZero'))
        return
      }

      if (diagnostico.estado === 'bloqueado') {
        // Apagar el boton no es cosmetico: el proximo toque vuelve a ser un
        // gesto del usuario, que es lo unico que destraba la reproduccion.
        setSonando(false)
        setAvisoSilencio(false)
        setError(t('console.soundBlocked', { motivo: `revisión: ${diagnostico.detalle}` }))
        return
      }

      setAvisoSilencio(false)
      setError(t('console.soundNoData', { detalle: diagnostico.detalle }))
    }, 4000)
  }, [sonando, t])

  useEffect(() => () => {
    if (revisionSonidoRef.current) window.clearTimeout(revisionSonidoRef.current)
  }, [])

  const statusChip = {
    idle: { label: t('console.disconnected'), color: 'default' as const },
    connecting: { label: t('console.connecting'), color: 'info' as const },
    connected: { label: t('console.connected'), color: 'success' as const },
    error: { label: t('console.error'), color: 'error' as const }
  }[status]

  function copy (value: string) {
    navigator.clipboard.writeText(value).then(() => setCopied(true)).catch(() => {})
  }

  return (
    <Box sx={{ height: '100dvh', display: 'flex', flexDirection: 'column', bgcolor: 'console.surface', position: 'relative', overflow: 'hidden' }}>
      {/*
        Barra superior. `flexWrap` con `useFlexGap` es lo que hace que en un
        teléfono los controles bajen a una segunda fila en vez de comprimirse
        hasta ser intocables.

        En pantalla completa deja de ocupar lugar y pasa a FLOTAR sobre la
        pantalla del huésped: `position: absolute` y no `sticky`, porque lo que
        se busca es que el escritorio de adentro mida exactamente lo mismo que el
        monitor de afuera. Con la barra empujando, nunca coinciden.
      */}
      <Stack
        ref={barraRef}
        direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap
        sx={{
          px: { xs: 1, sm: 2 }, py: 1, bgcolor: 'background.paper',
          borderBottom: 1, borderColor: 'divider',
          ...(isFullscreen && {
            position: 'absolute', top: 0, left: 0, right: 0, zIndex: 10,
            // Un poco translúcida: deja ver que abajo sigue estando la pantalla
            // y que la barra está por encima, no en lugar de ella.
            bgcolor: 'rgba(0,0,0,0.72)', backdropFilter: 'blur(6px)',
            transform: barraVisible ? 'translateY(0)' : 'translateY(-110%)',
            transition: 'transform 160ms ease',
            boxShadow: 3
          })
        }}
      >
        {/* En un teléfono apaisado el ancho alcanza pero el ALTO no: si el
            nombre empuja, la barra se parte en dos renglones y se come un tercio
            de la consola. Con un dedo el nombre se recorta y listo. */}
        <Typography
          variant="subtitle1" fontWeight={600} noWrap
          sx={{ maxWidth: esTactil ? 140 : { xs: 140, sm: 'none' } }}
        >
          {vm?.name || `VM ${vmId}`}
        </Typography>
        {conn?.os_name && <Chip size="small" variant="outlined" label={conn.os_name} sx={{ display: { xs: 'none', md: 'inline-flex' } }} />}
        <Chip size="small" color={statusChip.color} label={statusChip.label} variant="outlined" />
        <Box sx={{ flexGrow: 1 }} />

        <ToggleButtonGroup size="small" exclusive value={mode} onChange={(_e, v) => v && setMode(v)}>
          <ToggleButton value="console">{t('console.local')}</ToggleButton>
          {/* La etiqueta la manda el backend: el modo `serial` del panel es la
              consola SERIE de libvirt, y cuando la VM no tiene una vía de entrada
              externa se llama «Terminal del panel». Decirle SSH ahí hace creer
              que el SSH está roto, cuando lo que no hay es por dónde. */}
          {serialMethod && <ToggleButton value="serial">{serialMethod.label}</ToggleButton>}
          {rdpMethod && (
            <ToggleButton value="rdp" disabled={!rdpAlcanzable}>{rdpMethod.label}</ToggleButton>
          )}
        </ToggleButtonGroup>

        {enConsola && (
          <>
            <Tooltip title={sonando ? t('console.soundOff') : t('console.soundOn')}>
              <span>
                <IconButton
                  size="small"
                  color={sonando ? 'primary' : 'default'}
                  disabled={status !== 'connected'}
                  onClick={alternarSonido}
                  aria-label={sonando ? t('console.soundOff') : t('console.soundOn')}
                >
                  {sonando ? <VolumeUpIcon /> : <VolumeOffIcon />}
                </IconButton>
              </span>
            </Tooltip>
            {/* LOS DOS MODOS A LA VISTA, no un icono que hay que adivinar.

                Con un solo botón que cambia de icono no hay forma de saber si lo
                que se ve es el modo en el que estás o el modo al que vas a ir:
                las dos lecturas son razonables y son opuestas. Con los dos
                dibujados y uno marcado, no hay nada que interpretar. */}
            {esTactil && (
              <ToggleButtonGroup
                size="small"
                exclusive
                value={modoMouse ? 'mouse' : 'tactil'}
                onChange={(_e, v) => { if (v && (v === 'mouse') !== modoMouse) alternarModoMouse() }}
              >
                <ToggleButton value="tactil" aria-label={t('console.touchMode')}>
                  <TouchAppIcon fontSize="small" />
                </ToggleButton>
                <ToggleButton value="mouse" aria-label={t('console.mouseMode')}>
                  <MouseIcon fontSize="small" />
                </ToggleButton>
              </ToggleButtonGroup>
            )}
            {esTactil && (
              <Tooltip title={t('console.touchHelp')}>
                <span>
                  <IconButton
                    size="small"
                    color={mostrarAyuda ? 'primary' : 'default'}
                    onClick={alternarAyuda}
                    aria-label={t('console.touchHelp')}
                  >
                    <HelpIcon />
                  </IconButton>
                </span>
              </Tooltip>
            )}
            {/*
              SIEMPRE EL MISMO ICONO Y EL MISMO SIGNIFICADO: ajustar a la
              pantalla. Recentra y deshace el zoom, que es la salida de cualquier
              pellizco que dejó la consola en un lugar raro.

              Antes el icono cambiaba con el encuadre, y eso lo volvía imposible
              de encontrar justo cuando hacía falta: el botón que uno busca
              después de perderse no puede ser un botón distinto cada vez.

              El encuadre solo se cicla cuando el huésped NO tiene agente. Con
              agente la pantalla ya viene con la forma del marco, así que los tres
              encuadres dan lo mismo y ciclarlos sería mover algo sin efecto.
            */}
            <Tooltip title={hayAgente ? t('console.fitScreen') : t(`console.frame.${encuadre}`)}>
              <span>
                <IconButton
                  size="small"
                  disabled={status !== 'connected'}
                  onClick={cambiarEncuadre}
                  aria-label={t('console.fitScreen')}
                >
                  <FitScreenIcon />
                </IconButton>
              </span>
            </Tooltip>
            <Tooltip title={t('console.keyboardTooltip')}>
              <IconButton
                size="small"
                color={showKeyboard ? 'primary' : 'default'}
                onClick={() => setShowKeyboard((v) => !v)}
                aria-label={t('console.onScreenKeyboard')}
              >
                <KeyboardIcon />
              </IconButton>
            </Tooltip>
          </>
        )}
        {mode !== 'rdp' && (
          <Tooltip title={t('console.reconnect')}>
            <IconButton size="small" onClick={connect} aria-label={t('console.reconnect')}><RefreshIcon /></IconButton>
          </Tooltip>
        )}
        {/*
          El estado de la captura, y sólo cuando hay algo que decir.

          No es un interruptor: no hay nada que elegir —la captura la habilita
          pantalla completa y nada más—. Es un cartel, y existe porque sin él el
          usuario no tiene forma de saber por qué `Ctrl+W` a veces cierra su
          pestaña y a veces no. El texto del tooltip es el que además avisa que
          `Escape` pasa a necesitar que lo mantenga apretado.
        */}
        {puedeCapturar && (
          <Tooltip title={capturando ? t('console.keyboardCaptured') : t('console.keyboardCaptureHint')}>
            {/*
              Un cartel, no un botón: no lleva `onClick`. La captura no se elige
              —la habilita pantalla completa y nada más—, así que un botón acá
              sólo podría hacer lo mismo que el de pantalla completa, que está
              pegado al lado. Dos botones vecinos con el mismo efecto es peor que
              no tener el segundo.

              El `<Box>` existe porque `Tooltip` necesita un hijo que acepte ref
              y eventos, y un ícono suelto no le sirve.
            */}
            <Box
              role="status"
              aria-label={capturando ? t('console.keyboardCaptured') : t('console.keyboardCaptureHint')}
              sx={{
                display: 'flex', alignItems: 'center', px: 0.75,
                color: capturando ? 'primary.main' : 'text.disabled',
                cursor: 'help'
              }}
            >
              {capturando ? <KeyboardCaptureOnIcon fontSize="small" /> : <KeyboardCaptureOffIcon fontSize="small" />}
            </Box>
          </Tooltip>
        )}

        <Tooltip title={isFullscreen ? t('console.exitFullscreen') : t('console.fullscreen')}>
          <IconButton
            size="small"
            color={isFullscreen ? 'primary' : 'default'}
            onClick={toggleFullscreen}
            aria-label={isFullscreen ? t('console.exitFullscreen') : t('console.fullscreen')}
          >
            {isFullscreen ? <FullscreenExitIcon /> : <FullscreenIcon />}
          </IconButton>
        </Tooltip>
      </Stack>

      {/*
        La lengüeta que trae la barra de vuelta. Es lo único que queda a la vista
        en pantalla completa, y es chica y semitransparente a propósito: tiene
        que estar cuando se la busca y desaparecer cuando no.

        Va centrada arriba porque es donde la mano va a buscarla —es de donde se
        fue la barra— y porque en un escritorio el borde superior central casi
        nunca tiene nada con lo que competir.
      */}
      {isFullscreen && (
        <Tooltip title={barraVisible ? t('console.hideBar') : t('console.showBar')} placement="bottom">
          <IconButton
            size="small"
            onClick={() => setBarraVisible((v) => !v)}
            aria-label={barraVisible ? t('console.hideBar') : t('console.showBar')}
            sx={{
              position: 'absolute', zIndex: 11,
              // Pegada DEBAJO de la barra, a la altura que la barra mida ahora
              // mismo. Medida y no calculada: con `flexWrap`, en un teléfono la
              // barra se parte en varios renglones y cualquier número fijo la
              // deja tapando los botones.
              top: barraVisible ? altoDeLaBarra : 0,
              transition: 'top 160ms ease',
              left: '50%', transform: 'translateX(-50%)',
              width: 56, height: 22, borderRadius: '0 0 10px 10px',
              bgcolor: 'rgba(0,0,0,0.55)', color: 'common.white',
              '&:hover': { bgcolor: 'rgba(0,0,0,0.8)' },
              // Sin esto, en un teléfono el área táctil de 22 px de alto es casi
              // imposible de acertar.
              py: 1.4
            }}
          >
            {barraVisible ? <ExpandLessIcon fontSize="small" /> : <ExpandMoreIcon fontSize="small" />}
          </IconButton>
        </Tooltip>
      )}

      {/*
        Los avisos FLOTAN sobre la consola, no la empujan.

        Empujándola, cada aviso que aparece o desaparece cambia el alto del
        marco: la pantalla del huésped se reencuadra y queda una franja, y si el
        aviso se va, el huésped se quedó con la resolución de antes. Un cartel
        informativo no tiene por qué mover el escritorio de nadie.

        Van abajo y no arriba porque arriba está la barra —y en pantalla completa
        la lengüeta—, y porque abajo tapan menos: en un escritorio la parte de
        abajo suele ser la barra de tareas.
      */}
      <Stack
        spacing={0.5}
        sx={{
          position: 'absolute', left: 0, right: 0, bottom: 0, zIndex: 9,
          px: { xs: 1, sm: 2 }, pb: 1, pointerEvents: 'none',
          '& .MuiAlert-root': { pointerEvents: 'auto', boxShadow: 3 }
        }}
      >
        {error && <Alert severity="warning" onClose={() => setError(null)}>{error}</Alert>}
        {avisoSilencio && (
          <Alert severity="info" onClose={() => setAvisoSilencio(false)}>{t('console.soundArmed')}</Alert>
        )}
        {enConsola && status === 'connected' && !hayAgente && avisoAgenteVisible && (
          <Alert
            severity="info"
            onClose={() => {
              localStorage.setItem('consola.avisoAgente', 'oculto')
              setAvisoAgenteVisible(false)
            }}
          >
            {t('console.agentMissing')}
          </Alert>
        )}
        {mensajeCliente && (
          <Alert severity="warning" onClose={() => setMensajeCliente(null)}>
            <code style={{ fontSize: 12 }}>{mensajeCliente}</code>
          </Alert>
        )}
      </Stack>

      {/* Donde la biblioteca escribe sus errores. Oculto: lo que se muestra es
          el último, arriba, con el resto de los avisos. */}
      <Box id={mensajesId} sx={{ display: 'none' }} />

      {/* Cuerpo */}
      {/*
        EL MARCO NO SE COMPORTA COMO UNA PÁGINA WEB.

        Adentro hay un escritorio, y todo lo que el navegador hace por su cuenta
        con un dedo —tirar para recargar, rebotar al llegar al borde, acercar con
        doble toque, seleccionar texto, abrir su propio menú al mantener
        apretado— compite con los gestos de la consola y rompe la ilusión.

        `touch-action: none` es el que más pesa: sin él, el navegador se queda
        con el arrastre vertical antes de que llegue acá, y el scroll adentro de
        la VM funciona a veces.
      */}
      <Box
        ref={viewportRef}
        onContextMenu={(e) => e.preventDefault()}
        // Cualquier toque sobre la consola devuelve el teclado al huésped. Es la
        // red de seguridad de `enfocarLienzo`: cubre los caminos por los que el
        // foco se puede haber ido sin pasar por un botón nuestro —el tabulador,
        // un diálogo del navegador, volver a la pestaña—.
        onPointerDown={enfocarLienzo}
        sx={{
          flexGrow: 1, position: 'relative', minHeight: 0, overflow: 'hidden',
          ...(enConsola && {
            touchAction: 'none',
            overscrollBehavior: 'none',
            userSelect: 'none',
            WebkitUserSelect: 'none',
            WebkitTouchCallout: 'none',
            WebkitTapHighlightColor: 'transparent'
          })
        }}
      >
        {mode === 'rdp' ? (
          <Box sx={{
            p: { xs: 2, sm: 3 }, overflow: 'auto', height: '100%',
            // Centrada: es una tarjeta suelta en una ventana vacía, y pegada a
            // la esquina parece que algo quedó a medio cargar.
            display: 'flex', alignItems: { xs: 'flex-start', sm: 'center' }, justifyContent: 'center'
          }}>
            <Card variant="outlined" sx={{ maxWidth: 640, width: '100%' }}>
              <CardContent>
                <Typography variant="h6" gutterBottom>{t('console.rdp')}</Typography>
                <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
                  <Trans k="console.rdpHelp" c={{ c: <code /> }} />
                </Typography>
                {/* Sin destino no hay tarjeta de datos: la nota del backend dice
                    por qué y a dónde ir. Va como TEXTO y no como tooltip de la
                    pestaña gris —en un teléfono no hay hover, y un tooltip es una
                    explicación que nadie lee. */}
                {!rdpAlcanzable && (
                  <Alert severity="info">{rdpMethod?.note || t('console.rdpUnreachable')}</Alert>
                )}
                {rdpAlcanzable && <Box sx={{ overflowX: 'auto' }}><Table size="small">
                  <TableBody>
                    <TableRow>
                      <TableCell>{t('console.address')}</TableCell>
                      <TableCell>
                        <code>{rdpMethod?.host}:{rdpMethod?.port}</code>
                        <IconButton size="small" onClick={() => copy(`${rdpMethod?.host}:${rdpMethod?.port}`)}>
                          <ContentCopyIcon sx={{ fontSize: 14 }} />
                        </IconButton>
                      </TableCell>
                    </TableRow>
                    <TableRow>
                      <TableCell>{t('console.user')}</TableCell>
                      <TableCell>
                        <code>{rdpMethod?.username}</code>
                        <IconButton size="small" onClick={() => copy(rdpMethod?.username || '')}>
                          <ContentCopyIcon sx={{ fontSize: 14 }} />
                        </IconButton>
                      </TableCell>
                    </TableRow>
                    <TableRow>
                      <TableCell>{t('console.password')}</TableCell>
                      <TableCell>{t('console.passwordHint')}</TableCell>
                    </TableRow>
                  </TableBody>
                </Table></Box>}
                <Button
                  sx={{ mt: 2 }} variant="contained" startIcon={<DownloadIcon />}
                  disabled={!rdpAlcanzable}
                  onClick={() => vmsApi.downloadRdp(vmId, vm?.name || `vm-${vmId}`).catch((e) => setError(errorMessage(e, t('console.rdpDownloadFailed'))))}
                >
                  {t('common.actions.download', { what: '.rdp' })}
                </Button>
              </CardContent>
            </Card>
          </Box>
        ) : (
          <>
            {/* Contenedor de montaje: SIEMPRE sin hijos JSX (ver comentario del
                encabezado). El cliente y xterm escriben acá directamente.
                `touchAction: none` es lo que evita que el navegador se quede con
                el gesto para hacer scroll de la página antes de que llegue acá. */}
            <Box
              ref={mountRef}
              id={mountId}
              sx={{
                position: 'absolute', top: 0, left: 0,
                width: enConsola ? 'max-content' : '100%',
                height: enConsola ? 'auto' : '100%',
                touchAction: 'none',
                bgcolor: enConsola ? theme.palette.console.canvas : theme.palette.console.terminal,
                '& canvas': { display: 'block', outline: 'none' },
                // El <audio> que crea el cliente no tiene por qué verse.
                '& audio': { display: 'none' }
              }}
            />
            {status !== 'connected' && (
              <Box sx={{
                position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column',
                alignItems: 'center', justifyContent: 'center', gap: 2, pointerEvents: 'none', color: 'console.muted'
              }}>
                {status === 'connecting' && <CircularProgress size={28} />}
                <Typography variant="body2">
                  {status === 'connecting' ? t('console.connecting') : t('console.noConnection')}
                </Typography>
                {status !== 'connecting' && (
                  <Button variant="contained" size="small" sx={{ pointerEvents: 'auto' }} onClick={connect}>
                    {t('console.connect')}
                  </Button>
                )}
              </Box>
            )}
          </>
        )}
      </Box>

      {mode === 'serial' && serialMethod?.host && (
        <Box sx={{ px: 2, py: 0.75, bgcolor: 'background.paper', borderTop: 1, borderColor: 'divider', overflowX: 'auto' }}>
          <Typography variant="caption" color="text.secondary" noWrap>
            {t('console.serialHelp')} <code>ssh {serialMethod.username}@{serialMethod.host} -p {serialMethod.port}</code>
            <IconButton size="small" onClick={() => copy(`ssh ${serialMethod.username}@${serialMethod.host} -p ${serialMethod.port}`)}>
              <ContentCopyIcon sx={{ fontSize: 13 }} />
            </IconButton>
          </Typography>
        </Box>
      )}

      {/* La ayuda de gestos solo donde hay dedos, mientras el teclado no esté
          ocupando la parte de abajo, y SOLO HASTA QUE SE LA CIERRE.

          Es una ayuda para la primera vez: a partir de la segunda es una franja
          que le come alto a la consola en el aparato donde el alto es lo que
          falta. Cerrarla se recuerda para siempre; para volver a verla está el
          botón de la barra. */}
      {enConsola && esTactil && status === 'connected' && !showKeyboard && mostrarAyuda && (
        <Box sx={{
          px: 1.5, py: 0.5, bgcolor: 'background.paper', borderTop: 1, borderColor: 'divider',
          display: 'flex', alignItems: 'center', gap: 1
        }}>
          <Typography variant="caption" color="text.secondary" sx={{ flexGrow: 1 }}>
            {t('console.touchHint')}
          </Typography>
          <IconButton size="small" onClick={ocultarAyuda} aria-label={t('common.actions.close')}>
            <CloseIcon sx={{ fontSize: 16 }} />
          </IconButton>
        </Box>
      )}

      {enConsola && showKeyboard && (
        <OnScreenKeyboard target={targetRef.current} disabled={status !== 'connected'} />
      )}

      <Snackbar open={copied} autoHideDuration={1800} onClose={() => setCopied(false)} message={t('common.actions.copied')} />
    </Box>
  )
}
