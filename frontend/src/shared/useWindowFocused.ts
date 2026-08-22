import { useEffect, useRef, useState } from 'react'

/**
 * Si la ventana tiene el foco ahora mismo.
 *
 * react-query ya pausa sus intervalos cuando la **pestaña** se oculta, pero eso
 * mide `visibilityState`: dos ventanas del panel una encima de la otra están
 * las dos «visibles», y las dos siguen sondeando. El caso concreto es la
 * consola, que se abre con `window.open` sobre el detalle de la VM: mirando una
 * sola pantalla, el host recibía el doble de trabajo.
 *
 * Hay que escuchar `focus`/`blur` a mano y guardarlo en estado. Consultar
 * `document.hasFocus()` dentro del `refetchInterval` no alcanza: devolver
 * `false` corta el intervalo, y como recuperar el foco no cambia ningún estado,
 * el sondeo no se reanudaría nunca. El re-render que provoca este estado es
 * justamente lo que lo despierta.
 */
export function useWindowFocused (): boolean {
  const [focused, setFocused] = useState(() => document.hasFocus())

  useEffect(() => {
    const alFocar = () => setFocused(true)
    const alPerder = () => setFocused(false)
    window.addEventListener('focus', alFocar)
    window.addEventListener('blur', alPerder)
    return () => {
      window.removeEventListener('focus', alFocar)
      window.removeEventListener('blur', alPerder)
    }
  }, [])

  return focused
}

/**
 * Corre `alVolver` cada vez que la ventana RECUPERA el foco.
 *
 * Existe por el agujero que deja `useWindowFocused` en quien lo usa para frenar
 * un `refetchInterval`. Frenarlo mientras la ventana no se mira es correcto ---
 * es la mitad del trabajo del host cuando la consola está abierta encima del
 * panel ---, pero al volver el intervalo arranca de cero: la pantalla se queda
 * con lo último que vio hasta diez segundos después.
 *
 * Diez segundos mirando un estado viejo es exactamente lo que se lee como «el
 * panel no se actualiza», y encima en el peor momento: cuando el usuario vuelve
 * del otro lado JUSTAMENTE para ver si algo cambió.
 *
 * No alcanza con `refetchOnWindowFocus` de react-query: eso cuelga de
 * `visibilitychange`, y dos ventanas del panel una encima de la otra están las
 * dos «visibles». La que se necesita es la señal de foco, que es la que este
 * archivo ya escucha.
 */
export function useAlRecuperarFoco (alVolver: () => void): void {
  const enfocado = useWindowFocused()
  const previo = useRef(enfocado)

  useEffect(() => {
    if (enfocado && !previo.current) alVolver()
    previo.current = enfocado
    // `alVolver` queda fuera a propósito: los llamadores pasan una flecha nueva
    // en cada render, y con ella adentro esto correría siempre.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enfocado])
}
