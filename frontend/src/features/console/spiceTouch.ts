/**
 * Gestos táctiles sobre la consola.
 *
 * ---------------------------------------------------------------------------
 * POR QUÉ HACE FALTA
 * ---------------------------------------------------------------------------
 *
 * La consola escucha eventos de **mouse**. Un teléfono manda eventos de
 * **toque**, y el navegador los traduce a mouse solo en parte: sintetiza un clic
 * donde tocaste, pero no hay clic derecho, no hay rueda, y arrastrar mueve la
 * página en vez de mover el puntero.
 *
 * El resultado sin esto es una consola que en un teléfono deja hacer clics y
 * nada más. Y este panel se administra desde el teléfono.
 *
 * ---------------------------------------------------------------------------
 * QUÉ SE ELIGIÓ, Y QUÉ SE DESCARTÓ
 * ---------------------------------------------------------------------------
 *
 * EL OBJETIVO ES QUE SE SIENTA COMO UNA PANTALLA TÁCTIL, no como un escritorio
 * manejado desde lejos. Así que cada gesto hace lo que ese mismo gesto hace en
 * cualquier aplicación del teléfono:
 *
 * | Gesto | Qué hace |
 * |---|---|
 * | Tocar | Clic ahí |
 * | Tocar dos veces | **Doble clic**: abrir un icono, un archivo, una carpeta |
 * | Mantener | Clic derecho |
 * | Arrastrar un dedo | Scroll adentro del huésped, o correr la vista si el escritorio no entra |
 * | Dos toques y arrastrar | Arrastrar con el botón apretado: iconos, selección, Paint |
 * | Pellizcar | Acercar y alejar |
 *
 * ---------------------------------------------------------------------------
 * EL DOBLE TOQUE ES UN DOBLE CLIC, Y ANTES NO LO ERA
 * ---------------------------------------------------------------------------
 *
 * Durante un tiempo el doble toque REENCUADRABA la vista, y el segundo toque no
 * mandaba ningún clic. Se reportó como «cuesta darle clic», y el diagnóstico es
 * peor que eso: en Windows un icono, un archivo y una carpeta se abren con doble
 * clic, así que desde un teléfono NO SE PODÍA ABRIR NADA. Lo único que quedaba
 * era la ventana angosta entre 300 ms —donde empezaba a contar como toque
 * suelto— y los 500 ms del doble clic de Windows.
 *
 * Ahora el doble toque son dos clics de verdad, y reencuadrar es el botón de la
 * barra, que además está siempre a la vista y siempre significa lo mismo.
 *
 * Y hay una segunda mitad, que es la que hace que Windows los junte: los dos
 * clics salen EN EL MISMO PUNTO. Windows sólo toma dos clics como doble si caen
 * a menos de `SM_CXDOUBLECLK` píxeles uno del otro —cuatro, de fábrica—, y dos
 * toques con el dedo nunca caen tan cerca. El segundo clic se manda en las
 * coordenadas del primero; el dedo puede moverse los milímetros que se mueva
 * siempre.
 *
 * La primera versión usaba un dedo para mover el PUNTERO, con el argumento de
 * que adentro hay un escritorio y lo que uno quiere hacer es apuntar. Estaba
 * mal: en un teléfono, arrastrar un dedo significa scroll en todos lados, y una
 * consola que hace otra cosa se siente rota antes de que uno entienda por qué.
 * El puntero se sigue llevando al dedo al tocar, que es cuando hace falta.
 *
 * El clic derecho es **mantener apretado** y no un botón en la barra: un botón
 * obliga a apuntar primero, ir a la barra, y volver — y para cuando volviste el
 * puntero se movió.
 */

export interface Vista {
  /** Escala aplicada al lienzo (1 = tamaño real). */
  escala: number
  /** Desplazamiento en píxeles de pantalla. */
  x: number
  y: number
}

export interface OpcionesTactiles {
  /** El elemento que recibe los toques (el marco, no el lienzo). */
  viewport: HTMLElement
  /** El lienzo que se transforma. */
  lienzo: HTMLElement
  /** Estado actual de la vista; se lee y se escribe. */
  getVista: () => Vista
  setVista: (v: Vista) => void
  /** Manda un evento de mouse sintético al lienzo, en coordenadas del lienzo. */
  emitir: (tipo: 'mousemove' | 'mousedown' | 'mouseup' | 'contextmenu', x: number, y: number, boton: number) => void
  /** Manda una muesca de rueda al huésped. Positivo baja, negativo sube. */
  rueda?: (deltaY: number) => void
  /**
   * Si está puesto el modo mouse: el dedo APRIETA el botón izquierdo.
   *
   * Es para dibujar. Con el modo táctil, cada trazo en Paint son dos toques y un
   * arrastre, y dibujar así es imposible. En modo mouse el dedo es el botón:
   * apoyar es apretar, mover es trazar, levantar es soltar. A cambio se pierden
   * el scroll de un dedo y el clic derecho, que vuelven al apagarlo.
   */
  modoMouse?: () => boolean
}

/**
 * Cuánto puede moverse un dedo y seguir contando como toque y no como arrastre.
 *
 * Eran 10 px, y 10 px es menos de lo que se mueve un dedo al apoyarlo y
 * levantarlo. El toque se convertía en scroll, o sea que NO SALÍA NINGÚN CLIC ---
 * y desde afuera eso se ve como que la consola a veces no responde ---. Con 14 el
 * scroll arranca cuatro píxeles más tarde, que no se nota, y los toques salen.
 */
const TOLERANCIA_PX = 14

/**
 * Cuánto hay que sostener para que sea clic derecho.
 *
 * Medio segundo es lo que usa Android para sostener sobre una lista, donde uno
 * toca y saca el dedo. Acá se apunta a algo chico de un escritorio remoto, y
 * apuntar lleva tiempo: con 500 ms, un toque cuidadoso terminaba abriendo el
 * menú contextual en vez de hacer clic. El menú de Windows 11 tapa lo que uno
 * quería tocar y hay que cerrarlo con otro toque, que es exactamente la
 * sensación de que «cuesta darle clic».
 */
const SOSTENIDO_MS = 650

/** Dos toques dentro de esta ventana son un doble toque. */
const DOBLE_TOQUE_MS = 300

/**
 * Y a menos de esta distancia. Dos toques separados en la pantalla son dos
 * cosas distintas por más rápido que salgan, y tratarlos como un doble toque
 * mandaría el segundo clic al lugar del primero --- o sea a otro lado ---.
 */
const RADIO_DE_DOBLE_TOQUE_PX = 44

const LIMITE_ESCALA = { min: 0.25, max: 4 }

/** Cuánto tiene que cambiar la distancia entre los dedos para que sea un zoom. */
const UMBRAL_DE_ZOOM_PX = 24

/** Cuánto se tienen que correr los dos dedos juntos para que sea un arrastre. */
const UMBRAL_DE_ARRASTRE_PX = 16

/** Cuánto puede sobrar sin que cuente como que el escritorio se sale del marco. */
const TOLERANCIA_DE_DESBORDE_PX = 8

/** Cuántos píxeles de dedo valen una muesca de rueda. */
const PASO_DE_RUEDA_PX = 28

/** Lo que manda una muesca. Es el valor que usa un mouse común en un navegador. */
const MUESCA = 100

/**
 * Recorta un punto al escritorio.
 *
 * El puntero viaja como entero SIN SIGNO, así que un punto negativo --- un toque
 * en la franja negra que queda al costado cuando el escritorio no llena el
 * marco --- no se manda «un poco a la izquierda»: se manda como cuatro mil
 * millones y el puntero se va a la otra punta. Recortar es mandar el borde, que
 * es lo que la persona quiso tocar.
 */
export function dentroDelLienzo (
  p: { x: number, y: number },
  medida: { ancho: number, alto: number } | null
): { x: number, y: number } {
  if (!medida || !(medida.ancho > 0) || !(medida.alto > 0)) {
    // Sin medida no se puede recortar contra el borde de arriba, pero el piso
    // en cero se puede igual --- y es el que evita el salto a la otra punta ---.
    return { x: Math.max(0, p.x), y: Math.max(0, p.y) }
  }
  return {
    x: Math.min(Math.max(0, p.x), medida.ancho - 1),
    y: Math.min(Math.max(0, p.y), medida.alto - 1)
  }
}

/** Si el toque nuevo está lo bastante cerca del anterior como para encadenarlos. */
export function esDobleToque (
  anterior: { x: number, y: number } | null,
  nuevo: { x: number, y: number }
): boolean {
  if (!anterior) return false
  return Math.hypot(nuevo.x - anterior.x, nuevo.y - anterior.y) <= RADIO_DE_DOBLE_TOQUE_PX
}

const distancia = (a: Touch, b: Touch) =>
  Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)

const centro = (a: Touch, b: Touch) => ({
  x: (a.clientX + b.clientX) / 2,
  y: (a.clientY + b.clientY) / 2
})

/**
 * Instala los gestos. Devuelve con qué desinstalarlos y con qué soltar el botón.
 */
export function instalarGestos (o: OpcionesTactiles): {
  desinstalar: () => void
  soltarTodo: () => void
} {
  let inicio: { x: number, y: number, t: number } | null = null
  let movido = false
  let temporizadorSostenido: number | null = null
  let ultimoToqueFin = 0
  /**
   * Dónde cayó el último toque, en pantalla y en el lienzo.
   *
   * Las dos medidas hacen falta y por motivos distintos: la de PANTALLA decide
   * si el toque siguiente está lo bastante cerca como para ser un doble toque,
   * y la del LIENZO es la que se le manda al huésped, para que el segundo clic
   * salga exactamente donde salió el primero. Ver el porqué en el encabezado.
   */
  let ultimoToque: { pantalla: { x: number, y: number }, lienzo: { x: number, y: number } } | null = null
  /**
   * El gesto de dos dedos, y CUAL de los dos gestos de dos dedos resulto ser.
   *
   * Zoom y arrastre chocan: separar los dedos para acercar tambien mueve el
   * centro, y arrastrar dos dedos juntos tambien cambia un poco la distancia
   * entre ellos. Si los dos se aplican a la vez, acercar corre la pantalla y
   * arrastrar la agranda -- que es exactamente lo que se sentia.
   *
   * Por eso se decide UNA vez, con el primer movimiento que pase de la
   * tolerancia, y queda fijo hasta que se levantan los dedos.
   */
  let pellizco: {
    distancia: number
    escala: number
    centro: { x: number, y: number }
    distanciaInicial: number
    centroInicial: { x: number, y: number }
    modo: 'indeciso' | 'zoom' | 'arrastre'
  } | null = null
  /** Píxeles de dedo todavía no convertidos en muescas de rueda. */
  let acumuladoDeRueda = 0
  /**
   * El segundo toque de un doble toque, que todavía no se levantó.
   *
   * Es la antesala del arrastre: si ese dedo se queda y se mueve, lo que empieza
   * es un arrastre con el botón apretado.
   */
  let segundoToque = false
  /** Un arrastre en curso: el botón izquierdo está apretado adentro del huésped. */
  let arrastrando = false
  /** La última posición del dedo, para sacar el desplazamiento de cada movimiento. */
  let ultimoUnDedo = { x: 0, y: 0 }

  /** El tamaño REAL del escritorio, deshaciendo la escala de la vista. */
  function medidaDelLienzo (): { ancho: number, alto: number } | null {
    const v = o.getVista()
    const caja = o.lienzo.getBoundingClientRect()
    if (!caja.width || !caja.height || !v.escala) return null
    return { ancho: caja.width / v.escala, alto: caja.height / v.escala }
  }

  /**
   * Pantalla → coordenadas del lienzo, deshaciendo la transformación.
   *
   * Y RECORTADO AL ESCRITORIO, que no es un detalle. Con el encuadre «ajustar»
   * —el que viene puesto en una computadora— el escritorio queda centrado y
   * sobran franjas negras a los costados o arriba y abajo. Un toque ahí da
   * coordenadas NEGATIVAS, y la posición del puntero viaja como entero sin
   * signo (`setUint32` en `spicemsg.js`): -3 se manda como 4.294.967.293. El
   * puntero pega un salto a la otra punta y el clic sale allá, que es de los
   * bugs que uno jura que son «lag».
   */
  function aLienzo (clientX: number, clientY: number) {
    const marco = o.viewport.getBoundingClientRect()
    const v = o.getVista()
    return dentroDelLienzo({
      x: (clientX - marco.left - v.x) / v.escala,
      y: (clientY - marco.top - v.y) / v.escala
    }, medidaDelLienzo())
  }

  /**
   * Mover: correr la vista, o hacer scroll adentro del huésped.
   *
   * CADA EJE HACE LO QUE SIRVE EN ESE EJE, y lo que sirve depende de si el
   * escritorio se sale del marco:
   *
   * - Si se sale, arrastrar corre la VISTA. Es lo que hace falta cuando el
   *   escritorio no entra entero.
   * - Si NO se sale, no hay nada que correr, y ahí arrastrar manda RUEDA al
   *   huésped: es el gesto con el que uno hace scroll en cualquier lado.
   */
  function moverLaVistaOScrollear (dx: number, dy: number) {
    const marco = o.viewport.getBoundingClientRect()
    const caja = o.lienzo.getBoundingClientRect()
    /*
      LA TOLERANCIA NO ES DE UN PIXEL, y ahi estaba el gesto que se confundia.

      El lienzo va escalado, y entre el redondeo de la escala y el del navegador
      la caja mide un par de pixeles de mas sin que sobre nada. Con un pixel de
      margen, ese ruido alcanzaba para encender el desplazamiento: arrastrar un
      dedo a veces hacia scroll y a veces movia la pantalla, segun el redondeo.

      Con el escritorio a la medida del marco -- que es lo que pasa cuando el
      huesped tiene el agente -- nunca desborda, asi que arrastrar es siempre
      scroll. Y si uno se acerca con los dedos, ahi si desborda de verdad y
      arrastrar corre la vista, que es lo unico que tiene sentido cuando estas
      mirando un pedazo. El doble toque devuelve al encuadre.
    */
    const desbordaX = caja.width > marco.width + TOLERANCIA_DE_DESBORDE_PX
    const desbordaY = caja.height > marco.height + TOLERANCIA_DE_DESBORDE_PX

    if (desbordaX || desbordaY) {
      const v = o.getVista()
      o.setVista({ escala: v.escala, x: v.x + (desbordaX ? dx : 0), y: v.y + (desbordaY ? dy : 0) })
    }

    if (!desbordaY && o.rueda) {
      acumuladoDeRueda += dy
      while (Math.abs(acumuladoDeRueda) >= PASO_DE_RUEDA_PX) {
        const signo = Math.sign(acumuladoDeRueda)
        // Los dedos bajan, el contenido sube: es el sentido natural, el mismo
        // que tiene correr una hoja de papel con la mano.
        o.rueda(-signo * MUESCA)
        acumuladoDeRueda -= signo * PASO_DE_RUEDA_PX
      }
    }
  }

  function cancelarSostenido () {
    if (temporizadorSostenido != null) {
      window.clearTimeout(temporizadorSostenido)
      temporizadorSostenido = null
    }
  }

  function onTouchStart (e: TouchEvent) {
    if (e.touches.length === 2) {
      cancelarSostenido()
      /*
        SOLTAR EL BOTON ANTES DE PELLIZCAR.

        En modo mouse el dedo apoyado tiene el boton izquierdo APRETADO adentro
        del huesped. Apoyar el segundo dedo entraba por aca sin soltarlo, asi
        que todo el pellizco ocurria con el boton apretado: acercarse a mirar
        algo dejaba media pantalla seleccionada, arrastraba el icono que estaba
        debajo, o pintaba una raya en Paint. Se soltaba recien al levantar los
        dos dedos, y para entonces el destrozo ya estaba hecho.
      */
      soltarBoton()
      inicio = null
      const v = o.getVista()
      const d0 = distancia(e.touches[0], e.touches[1])
      const c0 = centro(e.touches[0], e.touches[1])
      pellizco = {
        distancia: d0,
        escala: v.escala,
        centro: c0,
        distanciaInicial: d0,
        centroInicial: c0,
        modo: 'indeciso'
      }
      e.preventDefault()
      return
    }

    if (e.touches.length !== 1) return
    const t = e.touches[0]
    inicio = { x: t.clientX, y: t.clientY, t: Date.now() }
    ultimoUnDedo = { x: t.clientX, y: t.clientY }
    movido = false
    arrastrando = false
    // Cerca EN EL TIEMPO y cerca EN LA PANTALLA: ver `RADIO_DE_DOBLE_TOQUE_PX`.
    segundoToque = Date.now() - ultimoToqueFin < DOBLE_TOQUE_MS &&
      esDobleToque(ultimoToque?.pantalla ?? null, { x: t.clientX, y: t.clientY })

    // El puntero se lleva al dedo ANTES de cualquier clic: si no, el clic cae
    // donde estaba el puntero de antes, que en un escritorio remoto es en
    // cualquier lado.
    //
    // Salvo en el segundo toque de un doble toque: ahí se lo lleva al punto del
    // PRIMERO, para que Windows vea los dos clics en el mismo pixel y los junte.
    // Sin esto el doble clic sale sólo si el dedo cayó a menos de cuatro
    // píxeles, que es no salir nunca.
    const p = (segundoToque && ultimoToque) ? ultimoToque.lienzo : aLienzo(t.clientX, t.clientY)
    o.emitir('mousemove', p.x, p.y, 0)

    // EN MODO MOUSE EL DEDO ES EL BOTON: apoyar ya es apretar.
    if (o.modoMouse?.()) {
      o.emitir('mousedown', p.x, p.y, 0)
      arrastrando = true

      /*
        Y SOSTENER SIGUE SIENDO CLIC DERECHO, tambien aca.

        La primera version del modo mouse se lo saltaba, con el argumento de que
        el dedo ya estaba ocupado apretando el izquierdo. El resultado fue que al
        pasar el modo mouse a ser el que viene puesto, la consola se quedo SIN
        clic derecho, que en Windows es la mitad de las cosas que uno hace.

        Como el izquierdo ya esta apretado, primero se lo cierra. Queda un clic
        izquierdo y despues el derecho, que es exactamente lo que hace cualquiera
        con un mouse: apunta, y abre el menu de lo que apunto.
      */
      temporizadorSostenido = window.setTimeout(() => {
        if (movido || !inicio) return
        soltarBoton()
        const q = aLienzo(inicio.x, inicio.y)
        o.emitir('mousedown', q.x, q.y, 2)
        o.emitir('mouseup', q.x, q.y, 2)
        inicio = null
        // Una vibracion corta es la unica forma de avisar que salio: en una
        // pantalla tactil no hay cursor que cambie de forma.
        navigator.vibrate?.(15)
      }, SOSTENIDO_MS)

      e.preventDefault()
      return
    }

    /*
      SOBRE EL SEGUNDO TOQUE NO CORRE EL CLIC DERECHO.

      Sostener el primer toque es clic derecho; sostener el SEGUNDO es la
      antesala del arrastre. Si el temporizador siguiera vivo, todo arrastre
      empezaria con un clic derecho encima -- o sea con un menu contextual
      abierto tapando justo lo que se queria arrastrar.
    */
    if (segundoToque) { e.preventDefault(); return }

    temporizadorSostenido = window.setTimeout(() => {
      if (movido || !inicio) return
      const q = aLienzo(inicio.x, inicio.y)
      o.emitir('mousedown', q.x, q.y, 2)
      o.emitir('mouseup', q.x, q.y, 2)
      // Se marca como consumido para que al levantar el dedo no salga además un
      // clic izquierdo.
      inicio = null
      // Una vibración corta es la única forma de avisar que el clic derecho ya
      // salió: en una pantalla táctil no hay cursor que cambie de forma.
      navigator.vibrate?.(15)
    }, SOSTENIDO_MS)

    e.preventDefault()
  }

  function onTouchMove (e: TouchEvent) {
    if (pellizco && e.touches.length === 2) {
      const d = distancia(e.touches[0], e.touches[1])
      const c = centro(e.touches[0], e.touches[1])

      // Quien de los dos es. Se decide una sola vez por gesto.
      if (pellizco.modo === 'indeciso') {
        const cambioDeDistancia = Math.abs(d - pellizco.distanciaInicial)
        const corrimiento = Math.hypot(c.x - pellizco.centroInicial.x, c.y - pellizco.centroInicial.y)
        if (cambioDeDistancia > UMBRAL_DE_ZOOM_PX) pellizco.modo = 'zoom'
        else if (corrimiento > UMBRAL_DE_ARRASTRE_PX) pellizco.modo = 'arrastre'
        else { e.preventDefault(); return }
      }

      const v = o.getVista()
      const marco = o.viewport.getBoundingClientRect()
      const dx = c.x - pellizco.centro.x
      const dy = c.y - pellizco.centro.y

      if (pellizco.modo === 'zoom') {
        const escala = Math.min(
          LIMITE_ESCALA.max,
          Math.max(LIMITE_ESCALA.min, pellizco.escala * (d / pellizco.distancia))
        )
        // El punto entre los dedos tiene que quedarse quieto mientras se acerca:
        // sin esto el zoom "se va" hacia una esquina y hay que reencuadrar a mano.
        const anclaX = pellizco.centro.x - marco.left
        const anclaY = pellizco.centro.y - marco.top
        const k = escala / v.escala
        o.setVista({
          escala,
          x: anclaX - (anclaX - v.x) * k + dx,
          y: anclaY - (anclaY - v.y) * k + dy
        })
        pellizco = { ...pellizco, distancia: d, escala, centro: c }
        e.preventDefault()
        return
      }

      moverLaVistaOScrollear(dx, dy)

      pellizco = { ...pellizco, distancia: d, centro: c }
      e.preventDefault()
      return
    }

    if (!inicio || e.touches.length !== 1) return
    const t = e.touches[0]

    if (arrastrando && o.modoMouse?.()) {
      // Sin tolerancia: en un trazo a mano alzada, los primeros diez pixeles son
      // parte del dibujo.
      const p = aLienzo(t.clientX, t.clientY)
      o.emitir('mousemove', p.x, p.y, 0)

      // EL TRAZO SALE DESDE EL PRIMER PIXEL, pero el clic derecho no se cancela
      // hasta pasada la tolerancia. Un dedo apoyado nunca esta del todo quieto:
      // con cancelar al primer pixel de temblor, sostener no llegaba nunca a los
      // medio segundos y el clic derecho era imposible de sacar.
      if (Math.hypot(t.clientX - inicio.x, t.clientY - inicio.y) > TOLERANCIA_PX) {
        movido = true
        cancelarSostenido()
      }

      // ANOTAR DONDE QUEDO EL DEDO, y no es contabilidad: el boton se suelta en
      // esta posicion. Sin esta linea el trazo entero se dibujaba y al levantar
      // el dedo el `mouseup` salia en el punto de PARTIDA, asi que el arrastre
      // terminaba donde habia empezado: el icono volvia a su lugar y la seleccion
      // se deshacia.
      ultimoUnDedo = { x: t.clientX, y: t.clientY }
      e.preventDefault()
      return
    }

    if (!movido && Math.hypot(t.clientX - inicio.x, t.clientY - inicio.y) > TOLERANCIA_PX) {
      movido = true
      cancelarSostenido()

      /*
        DOS TOQUES Y ARRASTRAR: ARRASTRE CON EL BOTON APRETADO.

        Un dedo solo mueve el puntero, y con eso no se puede seleccionar texto,
        correr una ventana ni llevar un archivo a una carpeta: todo eso necesita
        que el boton este APRETADO mientras se mueve, y un dedo no tiene boton.

        El gesto es el mismo que usan las aplicaciones de escritorio remoto del
        telefono: se toca dos veces y en la segunda no se levanta el dedo, se
        arrastra. El boton se suelta al levantarlo.
      */
      if (segundoToque) {
        // En el punto del primer toque y no en el de este: es el mismo motivo
        // que en el doble clic --- el arrastre tiene que empezar agarrando lo que
        // se tocó, no lo que haya tres píxeles más allá ---.
        const q = ultimoToque ? ultimoToque.lienzo : aLienzo(inicio.x, inicio.y)
        o.emitir('mousedown', q.x, q.y, 0)
        arrastrando = true
        navigator.vibrate?.(10)
      }
    }
    if (movido) {
      if (arrastrando) {
        const p = aLienzo(t.clientX, t.clientY)
        // El movimiento va igual con el boton apretado o sin el: el estado del
        // boton lo lleva la biblioteca, que lo anota al recibir el `mousedown` y
        // lo limpia con el `mouseup`.
        o.emitir('mousemove', p.x, p.y, 0)
      } else {
        // UN DEDO ARRASTRANDO ES SCROLL, como en cualquier pantalla tactil.
        moverLaVistaOScrollear(t.clientX - ultimoUnDedo.x, t.clientY - ultimoUnDedo.y)
      }
      ultimoUnDedo = { x: t.clientX, y: t.clientY }
    }
    e.preventDefault()
  }

  /**
   * Suelta el botón y olvida el gesto en curso.
   *
   * EL BOTON APRETADO ES ESTADO ADENTRO DEL HUESPED, no acá: si el gesto que lo
   * iba a soltar desaparece, el huésped se queda con el botón izquierdo apretado
   * para siempre. Y eso no se ve como «no anda el arrastre»: se ve como que la
   * consola enloquecio, porque a partir de ahi cada movimiento del dedo
   * selecciona, mueve iconos o dibuja.
   *
   * Hay dos formas de que ese gesto desaparezca, y las dos pasaban:
   *
   * - Apoyar un segundo dedo en mitad de un arrastre. El `touchend` salia por la
   *   rama del pellizco y nunca llegaba a soltar.
   * - Cambiar de modo con el dedo apoyado. El gesto que iba a soltar el botón ya
   *   no existe cuando el dedo se levanta.
   */
  function soltarBoton () {
    if (!arrastrando) return
    // Se suelta DONDE QUEDO EL DEDO, no donde empezo. Soltar en el punto de
    // partida devolveria el icono a su lugar y borraria el trazo: el arrastre se
    // define por donde termina.
    const p = aLienzo(ultimoUnDedo.x, ultimoUnDedo.y)
    o.emitir('mouseup', p.x, p.y, 0)
    arrastrando = false
  }

  /**
   * Soltar el botón Y olvidar el gesto.
   *
   * OJO CON LA DIFERENCIA, que ya costó un bug: al terminar un toque hay que
   * soltar el botón pero NO olvidar el gesto, porque lo que sigue -- decidir si
   * fue un clic o un doble toque -- necesita saber dónde empezó. Olvidarlo ahí
   * hacía que `touchend` saliera por «no hay gesto en curso» y no llegara nunca
   * a mandar el clic: en modo táctil dejaban de funcionar el clic y el arrastre
   * de dos toques, mientras que el modo mouse seguía andando porque no pasa por
   * ahí.
   *
   * Esta versión es para cuando el gesto DESAPARECE de verdad: al cambiar de
   * modo con el dedo apoyado, o al cerrar la consola.
   */
  function soltarTodo () {
    soltarBoton()
    cancelarSostenido()
    inicio = null
    movido = false
    segundoToque = false
    pellizco = null
    acumuladoDeRueda = 0
    ultimoToqueFin = 0
    ultimoToque = null
  }

  function onTouchEnd (e: TouchEvent) {
    cancelarSostenido()
    acumuladoDeRueda = 0

    // Primero se suelta el boton, y despues se decide que gesto fue. Al reves
    // -- que era como estaba -- cualquier salida temprana se llevaba puesta la
    // unica linea que soltaba el boton. Se suelta el BOTON y nada mas: el resto
    // del gesto todavia hace falta para decidir si fue un clic.
    const estabaArrastrando = arrastrando
    if (e.touches.length === 0) soltarBoton()

    if (pellizco && e.touches.length < 2) {
      pellizco = null
      acumuladoDeRueda = 0
      return
    }

    if (!inicio) return
    const ahora = Date.now()

    if (estabaArrastrando) {
      inicio = null
      movido = false
      segundoToque = false
      // No se anota como fin de toque: encadenar otro doble toque justo despues
      // de soltar un arrastre no es algo que nadie quiera.
      ultimoToqueFin = 0
      return
    }

    if (!movido) {
      /*
        UN TOQUE ES UN CLIC. SIEMPRE, Y TAMBIEN EL SEGUNDO.

        `segundoToque` no cambia QUE se manda --- un clic ---, sino DONDE: en el
        punto del toque anterior, para que Windows junte los dos y los tome como
        doble clic. El puntero ya se llevó ahí en el `touchstart`.

        Acá estaba el reencuadre del doble toque, y era el que se comía el
        segundo clic. Reencuadrar es el botón de la barra.
      */
      const p = (segundoToque && ultimoToque) ? ultimoToque.lienzo : aLienzo(inicio.x, inicio.y)
      o.emitir('mousedown', p.x, p.y, 0)
      o.emitir('mouseup', p.x, p.y, 0)
      ultimoToqueFin = ahora
      // El punto queda anotado para el toque siguiente: es lo que encadena el
      // doble --- y el triple, que en un editor de texto selecciona el párrafo ---.
      ultimoToque = { pantalla: { x: inicio.x, y: inicio.y }, lienzo: p }
    }

    inicio = null
    movido = false
  }

  const opts = { passive: false } as const
  o.viewport.addEventListener('touchstart', onTouchStart, opts)
  o.viewport.addEventListener('touchmove', onTouchMove, opts)
  o.viewport.addEventListener('touchend', onTouchEnd, opts)
  o.viewport.addEventListener('touchcancel', onTouchEnd, opts)

  return {
    desinstalar: () => {
      soltarTodo()
      o.viewport.removeEventListener('touchstart', onTouchStart)
      o.viewport.removeEventListener('touchmove', onTouchMove)
      o.viewport.removeEventListener('touchend', onTouchEnd)
      o.viewport.removeEventListener('touchcancel', onTouchEnd)
    },
    soltarTodo
  }
}

/** Aplica la vista al lienzo. Se separa para poder probarla y para no repetirla. */
export function aplicarVista (lienzo: HTMLElement, v: Vista) {
  lienzo.style.transformOrigin = '0 0'
  lienzo.style.transform = `translate(${v.x}px, ${v.y}px) scale(${v.escala})`
}

/**
 * La escala que hace entrar `contenido` dentro de `marco`, sin agrandar de más.
 *
 * Nunca pasa de 1: agrandar el lienzo por encima de su tamaño real no muestra
 * más información, solo lo deja borroso.
 */
export function escalaParaEntrar (
  marco: { ancho: number, alto: number },
  contenido: { ancho: number, alto: number }
): number {
  if (!contenido.ancho || !contenido.alto) return 1
  return Math.min(1, marco.ancho / contenido.ancho, marco.alto / contenido.alto)
}

/**
 * Cómo se encuadra el escritorio dentro del marco.
 *
 * En una computadora alcanza con `ajustar`: la ventana es grande y al huésped se
 * le pide la resolución de la ventana, así que entra entero y ocupa todo.
 *
 * En un teléfono no. Un escritorio de 16:9 dentro de una pantalla vertical entra
 * entero ocupando una FRANJA en el medio, con dos zonas negras enormes arriba y
 * abajo: se ve todo y no se lee nada. Por eso hay dos encuadres más, que es lo
 * que hacen las aplicaciones de escritorio remoto del teléfono:
 *
 * - `alto`: el escritorio ocupa todo el alto y se sale por los costados. Se
 *   arrastra con dos dedos para ver el resto. Es el modo cómodo en vertical.
 * - `ancho`: ocupa todo el ancho, alineado arriba. En horizontal suele ser el
 *   que deja el escritorio a tamaño casi natural.
 *
 * Los tres se recalculan solos cuando cambia algo de tamaño -- el teclado en
 * pantalla, el giro del teléfono, la resolución del huésped -- así que elegir uno
 * es una preferencia, no un ajuste que haya que rehacer a cada rato.
 */
export type Encuadre = 'ajustar' | 'alto' | 'ancho'

/** El orden en el que los cicla el botón. */
export const ENCUADRES: Encuadre[] = ['ajustar', 'alto', 'ancho']

export function siguienteEncuadre (actual: Encuadre): Encuadre {
  const i = ENCUADRES.indexOf(actual)
  return ENCUADRES[(i + 1) % ENCUADRES.length]
}

/**
 * La vista que corresponde a un encuadre.
 *
 * `ajustar` nunca agranda -- pasar de 1 no muestra más información, solo deja el
 * escritorio borroso --, pero `alto` y `ancho` SÍ: ahí el objetivo es justamente
 * llenar la pantalla del teléfono, y sin agrandar no la llenarían nunca.
 *
 * El sobrante se reparte distinto en cada eje y no es un capricho: de costado se
 * centra, porque lo que importa del escritorio está en el medio; a lo alto se
 * alinea arriba, porque bajar la vista es un gesto y volver a encontrar la barra
 * de título es un problema.
 */
export function vistaPara (
  encuadre: Encuadre,
  marco: { ancho: number, alto: number },
  contenido: { ancho: number, alto: number }
): Vista {
  if (!contenido.ancho || !contenido.alto) return { escala: 1, x: 0, y: 0 }

  const escala = encuadre === 'ajustar'
    ? escalaParaEntrar(marco, contenido)
    : Math.min(
      LIMITE_ESCALA.max,
      encuadre === 'alto' ? marco.alto / contenido.alto : marco.ancho / contenido.ancho
    )

  const sobraX = marco.ancho - contenido.ancho * escala
  const sobraY = marco.alto - contenido.alto * escala

  return {
    escala,
    x: sobraX / 2,
    y: sobraY > 0 ? sobraY / 2 : 0
  }
}

/**
 * La resolución que hay que pedirle al huésped para llenar el marco.
 *
 * ---------------------------------------------------------------------------
 * ESTO ES LO QUE HACE QUE EN UN TELÉFONO SE VEA COMO CORRESPONDE
 * ---------------------------------------------------------------------------
 *
 * Encuadrar mueve el escritorio dentro del marco, pero no cambia su FORMA: un
 * escritorio apaisado en una pantalla vertical va a sobrar por los costados o a
 * faltar por arriba y abajo, se lo acomode como se lo acomode.
 *
 * La solución es la misma que usa Escritorio Remoto de Android: no acomodar un
 * escritorio apaisado, sino **pedirle al huésped que se ponga vertical**. Windows
 * se reordena y a partir de ahí llena la pantalla del teléfono sin bordes, sin
 * escalar y sin nada que arrastrar.
 *
 * El único límite es el mínimo que aceptan los huéspedes (640x480), y por eso no
 * se pide el tamaño exacto en píxeles del teléfono sino ese tamaño AGRANDADO
 * hasta cumplirlo. Agrandar de forma proporcional es lo que importa: agrandar
 * cada lado por su cuenta hasta el mínimo devolvería una forma distinta a la de
 * la pantalla, que es justo lo que se estaba tratando de arreglar.
 */
const MINIMO_DEL_HUESPED = { ancho: 640, alto: 480 }

/** Ningún lado pasa de esto: mas pixeles es mas ancho de banda y mas CPU, para nada. */
const LADO_MAXIMO = 1920

export function resolucionParaLaPantalla (
  ancho: number,
  alto: number
): { ancho: number, alto: number } {
  if (ancho <= 0 || alto <= 0) return { ...MINIMO_DEL_HUESPED }

  let k = Math.max(1, MINIMO_DEL_HUESPED.ancho / ancho, MINIMO_DEL_HUESPED.alto / alto)
  // Si agrandar para llegar al mínimo se pasa del máximo, se agranda menos --
  // pero nunca se ACHICA lo que ya entraba, que es el caso de una computadora.
  const ladoMayor = Math.max(ancho, alto) * k
  if (ladoMayor > LADO_MAXIMO) k = Math.max(1, k * (LADO_MAXIMO / ladoMayor))

  // Múltiplos de 8: varios drivers de video rechazan otras medidas y se quedan
  // con la resolución anterior sin decir nada. Hacia ABAJO, para no pedir un
  // escritorio unos píxeles más grande que el lugar donde va a entrar.
  return {
    ancho: Math.max(MINIMO_DEL_HUESPED.ancho, Math.floor(ancho * k / 8) * 8),
    alto: Math.max(MINIMO_DEL_HUESPED.alto, Math.floor(alto * k / 8) * 8)
  }
}
