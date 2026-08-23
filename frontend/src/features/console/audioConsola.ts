/**
 * Las cuentas del audio de la consola, aparte para poder probarlas.
 *
 * Son dos problemas distintos, los dos del mismo origen: la biblioteca del
 * cliente reproduce el sonido pero no lo ADMINISTRA.
 */

/* -------------------------------------------------------------------------
 * 1. Mantener el audio en el presente
 *
 * El `<audio>` que arma la biblioteca se alimenta de un `MediaSource`, y un
 * `MediaSource` guarda TODO lo que se le fue metiendo desde el principio. Nada
 * lo empuja hacia el final: si el elemento estuvo en pausa un rato -- el
 * navegador bloqueó el autoplay, o el sonido se encendió después de que la VM ya
 * estaba sonando -- al arrancar lo hace desde el segundo cero y queda atrasado
 * justo lo que duró esa pausa. Y no se recupera nunca: reproduce a la misma
 * velocidad a la que llega, así que la distancia queda congelada.
 *
 * La biblioteca trae un ajuste parecido (`playback.js:102`), pero solo actúa
 * cuando lo almacenado tiene un HUECO. Con el buffer continuo, que es el caso
 * normal, no se dispara jamás.
 * ---------------------------------------------------------------------- */

/* -------------------------------------------------------------------------
 * LOS TRES NÚMEROS, Y POR QUÉ ESTOS Y NO OTROS
 *
 * Lo que se está eligiendo acá es CUÁNTO SONIDO SE GUARDA POR ADELANTADO, y es
 * un canje directo entre dos defectos opuestos:
 *
 *   colchón chico  → el sonido llega enseguida, pero cualquier tropezón de la
 *                    red vacía el buffer y se hace silencio hasta que vuelva a
 *                    llenarse.
 *   colchón grande → nunca se corta, pero el sonido llega tarde.
 *
 * La primera versión eligió el extremo chico: aceleraba apenas había más de
 * 0,2 s guardados y después de un salto dejaba 0,12 s. O sea que trabajaba
 * activamente para mantener el buffer casi vacío.
 *
 * Eso es correcto en una LAN. Este enlace no es una LAN: es
 * host → túnel WireGuard → proveedor → Cloudflare → navegador, con 170 ms de ida
 * y vuelta medidos (la misma medición que está en
 * `deploy/network/sysctl.d-consola`). Un solo paquete perdido cuesta como mínimo
 * esos 170 ms de espera hasta la retransmisión, y una ráfaga de pérdidas cuesta
 * medio segundo largo. Con 0,12 s de colchón, cualquiera de las dos cosas es un
 * corte: se deja de escuchar, y se vuelve a escuchar cuando el buffer se
 * rellena. Que es, palabra por palabra, el síntoma reportado.
 *
 * Los números de abajo dimensionan el colchón contra ESE enlace: medio segundo
 * guardado, que tapa tres retransmisiones seguidas. El precio es medio segundo
 * de retraso, y no se nota, porque la IMAGEN de esta misma consola ya llega con
 * un retraso del mismo orden: el sonido queda sincronizado con lo que se ve, no
 * adelantado.
 * ---------------------------------------------------------------------- */

/**
 * El colchón que se busca sostener, en segundos. También es adónde se salta.
 *
 * Tiene que ser MENOR que `ACELERAR_DESDE`, y no es un detalle de gusto: si
 * fueran iguales, el salto dejaría la reproducción justo en el umbral y el
 * control siguiente volvería a corregir. Un bucle de correcciones es audio
 * picado.
 */
export const MARGEN_AL_VIVO = 0.5

/** A partir de cuánto atraso se acelera un poquito para alcanzar, en segundos. */
export const ACELERAR_DESDE = 1

/** A partir de cuánto atraso ya no se alcanza acelerando y hay que saltar. */
export const SALTAR_DESDE = 2.5

/**
 * Cuánto más rápido se reproduce mientras se alcanza.
 *
 * Un 5% es del orden de la afinación de un piano viejo: se recupera medio
 * segundo en diez y nadie lo nota. Al 10% ya se escucha como una voz apurada.
 */
export const VELOCIDAD_DE_ALCANCE = 1.05

/**
 * Qué hacer para ponerse al día: acelerar, saltar, o nada.
 *
 * SON DOS REMEDIOS Y NO UNO PORQUE HAY DOS ENFERMEDADES.
 *
 * Un atraso grande viene de una pausa -- el elemento estuvo parado mientras la VM
 * seguía sonando -- y ahí lo único que sirve es saltar: acelerar un 5% tardaría
 * minutos en recuperar medio minuto.
 *
 * Un atraso chico viene de la deriva: el teléfono decodifica un poco más lento de
 * lo que llega y se va quedando. Saltar por eso se oye como un chasquido cada
 * pocos segundos; acelerar un poquito lo recupera sin que se note. Es lo que hace
 * cualquier reproductor de transmisión en vivo.
 *
 * Y hay un tercer caso, que es NO HACER NADA: mientras el atraso esté por debajo
 * de `ACELERAR_DESDE`, eso no es atraso, es el colchón haciendo su trabajo.
 * Corregirlo sería vaciarlo a propósito.
 */
export function ajusteAlVivo (finDelBuffer: number, actual: number): { saltarA: number | null, velocidad: number } {
  const quieto = { saltarA: null, velocidad: 1 }
  if (!Number.isFinite(finDelBuffer) || !Number.isFinite(actual)) return quieto

  const atraso = finDelBuffer - actual
  if (atraso >= SALTAR_DESDE) return { saltarA: Math.max(0, finDelBuffer - MARGEN_AL_VIVO), velocidad: 1 }
  if (atraso > ACELERAR_DESDE) return { saltarA: null, velocidad: VELOCIDAD_DE_ALCANCE }
  return quieto
}

/* -------------------------------------------------------------------------
 * 1 bis. Destrabar la reproducción cuando se queda clavada
 *
 * `ajusteAlVivo` corrige el atraso, y para eso necesita que la reproducción
 * ESTÉ AVANZANDO: se lo llama desde `timeupdate`, que el navegador emite unas
 * cuatro veces por segundo **mientras suena**.
 *
 * El caso que no cubre es justamente el contrario. Cuando el buffer se vacía, el
 * elemento se para; si los datos que llegan después no son contiguos con donde
 * quedó --- y no lo son, porque el servidor siguió mandando durante el corte ---
 * el `MediaSource` termina con DOS tramos y la reproducción clavada al final del
 * primero. Ahí no hay nada que la mueva: `timeupdate` no llega, porque
 * `currentTime` no cambia. Silencio permanente, con el sonido encendido, sin
 * error y sin cartel.
 *
 * La biblioteca intenta cubrirlo (`playback.js:100`) pero la condición que usa
 * es `currentTime == buffered.end(0)`, una igualdad exacta entre dos números de
 * punto flotante que el navegador calculó por caminos distintos. Prácticamente
 * nunca da verdadera.
 *
 * Por eso hace falta un latido: un temporizador que no dependa de que la
 * reproducción avance, justamente porque lo que se quiere detectar es que NO
 * avanza.
 * ---------------------------------------------------------------------- */

/** Cada cuánto late el vigilante, en milisegundos. */
export const LATIDO_MS = 250

/**
 * Cuánto sonido tiene que haber POR DELANTE para llamarlo traba y no falta de
 * datos.
 *
 * Es la diferencia entre las dos cosas que se ven igual desde afuera:
 *
 *   no hay nada adelante  la VM dejó de emitir, o la red se atrasó. No hay nada
 *                         que hacer: cuando lleguen datos, sigue solo.
 *   hay datos adelante    están ahí, decodificados, y no se reproducen. Eso es
 *                         una traba, y hay que saltarla.
 *
 * Saltar en el primer caso sería saltar a donde ya se está: ruido por nada.
 */
export const TRABA_DESDE = 0.25

/**
 * Adónde saltar para destrabar, o `null` si no hay traba.
 *
 * @param anterior   dónde estaba la reproducción en el latido anterior
 * @param actual     dónde está ahora
 * @param finDelBuffer  el final de lo que hay decodificado
 */
export function saltoParaDestrabar (anterior: number, actual: number, finDelBuffer: number): number | null {
  if (!Number.isFinite(anterior) || !Number.isFinite(actual) || !Number.isFinite(finDelBuffer)) return null

  // Avanzó: no hay traba. La comparación lleva margen porque `currentTime` es de
  // punto flotante y un `===` sobre dos lecturas del reloj de audio es una
  // moneda al aire.
  if (actual > anterior + 0.01) return null

  // Está clavada, pero no hay nada adelante que reproducir. Eso no es una traba:
  // es que no llegaron los datos. Se arregla solo cuando lleguen.
  if (finDelBuffer - actual < TRABA_DESDE) return null

  return Math.max(0, finDelBuffer - MARGEN_AL_VIVO)
}

/* -------------------------------------------------------------------------
 * 2. Respetar el volumen del huésped
 *
 * Con `<audio type='spice'/>` QEMU **no aplica el volumen a las muestras**: se
 * lo delega al cliente y le manda los cambios por el canal de reproducción. Por
 * eso el volumen de una aplicación de adentro sí se nota (esa atenúa el sonido
 * antes de entregarlo) y el volumen o el silencio del SISTEMA no: esos viajan
 * como mensaje, y la biblioteca los tiene anotados como «sin implementar»
 * (`playback.js:186` y `:192`), o sea que los lee y los tira.
 *
 * Resultado: silenciar los parlantes adentro de la VM no callaba nada.
 * ---------------------------------------------------------------------- */

/** La escala de SPICE para el volumen: 0 es silencio, 65535 es al máximo. */
const VOLUMEN_MAXIMO = 65535

/**
 * Lee `SpiceMsgPlaybackVolume`: `uint8 canales` y un `uint16` por canal.
 *
 * Se queda con el canal más alto y no con el promedio: el mensaje trae el
 * balance, y en una VM con el balance todo a la izquierda promediar bajaría el
 * volumen a la mitad sin que nadie lo haya pedido.
 */
export function volumenDeMensaje (datos: ArrayBuffer | null | undefined): number | null {
  if (!datos || datos.byteLength < 3) return null
  const dv = new DataView(datos)
  const canales = dv.getUint8(0)
  if (canales < 1 || datos.byteLength < 1 + canales * 2) return null

  let maximo = 0
  for (let i = 0; i < canales; i++) maximo = Math.max(maximo, dv.getUint16(1 + i * 2, true))
  return Math.min(1, maximo / VOLUMEN_MAXIMO)
}

/** Lee `SpiceMsgPlaybackMute`: un `uint8` que vale 0 o 1. */
export function silencioDeMensaje (datos: ArrayBuffer | null | undefined): boolean | null {
  if (!datos || datos.byteLength < 1) return null
  return new DataView(datos).getUint8(0) !== 0
}

/* -------------------------------------------------------------------------
 * 3. Pedir que el huésped nos cuente su volumen
 *
 * El servidor de SPICE **no manda los cambios de volumen a quien no los pide**:
 * `snd_playback_send_volume` y `snd_playback_send_mute` estan condicionados a
 * que el cliente haya anunciado la capacidad SPICE_PLAYBACK_CAP_VOLUME al
 * conectarse. La biblioteca anuncia una sola capacidad en ese canal, OPUS
 * (`spiceconn.js:171`), asi que los mensajes de volumen NUNCA salian del host.
 *
 * O sea que manejarlos no alcanzaba: primero hay que pedirlos.
 * ---------------------------------------------------------------------- */

/** El bit de SPICE_PLAYBACK_CAP_VOLUME dentro de las capacidades del canal. */
const BIT_VOLUMEN = 1 << 1

/**
 * Agrega la capacidad de volumen a las que ya anuncia el canal de reproducción.
 *
 * **No cambia la cantidad de elementos, y eso no es opcional.** El tamaño del
 * mensaje se calcula ANTES de escribirlo y el búfer se reserva con esa medida
 * (`spiceconn.js:193`); un elemento de más lo desborda y la conexión no llega ni
 * a abrirse. Por eso con la lista vacía no se agrega nada: vacía significa que
 * el navegador no puede reproducir audio, y entonces no hay volumen que respetar.
 */
export function conCapacidadDeVolumen (capacidades: number[]): number[] {
  if (!capacidades.length) return capacidades
  const copia = capacidades.slice()
  copia[0] |= BIT_VOLUMEN
  return copia
}
