import { useLayoutEffect, useRef } from 'react'

/* Words that change in place fade in over --motion-fast, rather than
 * sliding or snapping (Legato v4, #635): the header's lines and the tab's
 * body when the panel moves to another node, and the body when the tab
 * changes. The first draw doesn't fade. Under reduced motion, from the
 * system or the app's own setting, everything swaps at once.
 *
 * It's the Web Animations API rather than a class, so it needs no keyframes
 * of its own in the stylesheet, and an element that's gone by the time it
 * would run simply has nothing to animate. */

function reducedMotion(): boolean {
  if (document.documentElement.dataset.reducedMotion === 'true') return true
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function token(name: string, fallback: string): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return value || fallback
}

export function useFadeIn<T extends HTMLElement>(key: unknown) {
  const ref = useRef<T>(null)
  const first = useRef(true)
  useLayoutEffect(() => {
    if (first.current) {
      first.current = false
      return
    }
    const el = ref.current
    if (!el || typeof el.animate !== 'function' || reducedMotion()) return
    const duration = Number.parseFloat(token('--motion-fast', '120ms'))
    el.animate([{ opacity: 0 }, { opacity: 1 }], {
      duration: Number.isFinite(duration) ? duration : 120,
      easing: token('--ease-out', 'ease-out'),
    })
  }, [key])
  return ref
}
