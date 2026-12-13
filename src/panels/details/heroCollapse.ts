import { useLayoutEffect, useRef, type RefObject } from 'react'

/* The playing track's cover at full width (#674; DESIGN.md, "One details
 * panel"). On the playing track the details panel's cover starts at the
 * panel's full content width with the words under it, and collapses into
 * the header every other node has, a 96px cover (120 in the wide panel)
 * with the words beside it, as the tab scrolls. Scrolling back to the top
 * opens it again. Nothing here animates: every frame is where the scroll
 * is, so reduced motion changes nothing.
 *
 * The header doesn't scroll. It lies over the top of the tab's scroller,
 * whose content starts with empty room as tall as the collapse, so a scroll
 * of s moves the tab up s and the header's bottom with it: the tab never
 * slides under the header while it collapses, and nothing moves faster than
 * the scroll. Past the collapse the header holds still, as every other
 * node's does, and the tab scrolls under it. The scroller keeps its size
 * throughout, so the lyrics' reading position doesn't move.
 *
 * The collapse comes in two parts, so the words never cross the cover:
 *
 *   1. the cover shrinks from the full width to 96 (120), its bottom rising
 *      one for one with the scroll, the words riding under it and drifting
 *      right to the column they end in;
 *   2. the words rise beside the cover to where the header centres them.
 *
 * The title keeps the width it has beside the small cover all the way, so
 * it never rewraps partway; the kind line and the byline, a line each,
 * reach the right edge at every size, which keeps the stepper there.
 *
 * The open cover fills most of the panel, so a wheel over the header, or a
 * finger dragged up or down it (a touch-screen laptop), scrolls the tab as
 * if it had been over the tab. A tap and a sideways drag are left alone. */

/** The space between the cover and the words, either way. */
export const HERO_GAP = 12

/** How far a finger moves on the header before it's a drag rather than a
 * tap, and which way it's going is known. */
export const TOUCH_SLOP = 8

/** How long after a drag a click on the header is taken as the drag's own,
 * and not let through to a button under the finger. */
const DRAG_CLICK_MS = 400

/** The cover every other node's header has. */
export function heroCoverSize(wide: boolean): number {
  return wide ? 120 : 96
}

export type HeroSizes = {
  /** The panel's content width: the full cover's side. */
  width: number
  /** The collapsed cover's side. */
  cover: number
  /** The words' height, the same at every size. */
  words: number
}

export type HeroFrame = {
  /** The cover's side. */
  cover: number
  /** Where the words' box starts, from the hero's top left. */
  wordsX: number
  wordsY: number
  /** The hero's height: the cover and the words. */
  height: number
}

/** How far the tab scrolls before the hero is collapsed. */
export function heroRange({ width, cover, words }: HeroSizes): number {
  return Math.max(0, width + HERO_GAP + words - Math.max(cover, words))
}

/** Where everything is, `scrolled` pixels into the collapse. */
export function heroFrame(sizes: HeroSizes, scrolled: number): HeroFrame {
  const { width, cover, words } = sizes
  const range = heroRange(sizes)
  const s = Math.min(Math.max(scrolled, 0), range)
  const column = cover + HERO_GAP
  const shrink = Math.max(0, width - cover)
  if (s < shrink) {
    // The cover's bottom rises with the scroll; the words ride under it.
    const side = width - s
    return { cover: side, wordsX: column * (s / shrink), wordsY: side + HERO_GAP, height: side + HERO_GAP + words }
  }
  // Beside the cover: from just under its bottom up to centred on it, or
  // level with its top when the words are taller.
  const row = Math.max(cover, words)
  const rise = range - shrink
  const t = rise > 0 ? (s - shrink) / rise : 1
  const from = cover + HERO_GAP
  const to = (row - words) / 2
  return { cover, wordsX: column, wordsY: from + (to - from) * t, height: cover + HERO_GAP + words - (s - shrink) }
}

type HeroRefs = {
  /** The header under the breadcrumb: the hero, the actions and the tabs. */
  header: RefObject<HTMLElement | null>
  /** The element the tab scrolls in. */
  scroller: RefObject<HTMLElement | null>
  /** The room at the top of the tab's content, as tall as the collapse. */
  room: RefObject<HTMLElement | null>
  /** The tab's body, kept tall enough that the hero can always collapse. */
  body: RefObject<HTMLElement | null>
}

const px = (n: number) => `${n}px`

/** How much taller the open hero makes the header, on the panel's frame,
 * where App.tsx's wash reads it. Registered as a length that isn't
 * inherited, so writing it on every scroll restyles the frame alone rather
 * than everything in the panel (about 0.03ms a frame instead of 0.5 in
 * Chrome). An engine without registerProperty inherits it, which only costs
 * that time; one that has registered it already (a hot reload) keeps it. */
const HERO_GROW = '--details-hero-grow'
try {
  if (typeof CSS !== 'undefined' && typeof CSS.registerProperty === 'function') {
    CSS.registerProperty({ name: HERO_GROW, syntax: '<length>', inherits: false, initialValue: '0px' })
  }
} catch {
  // Registered already.
}

/** Lays the hero out from the tab's scroll while `on`, and returns how far
 * it's collapsed, so another tab can open as collapsed as this one was.
 * `scrollerKey` changes when the tab scrolls in another element (the lyrics
 * have their own); `contentKey` when the words do. Written to the DOM, so a
 * scroll doesn't render. */
export function useHeroCollapse(refs: HeroRefs, on: boolean, cover: number, scrollerKey: string, contentKey: unknown): RefObject<number> {
  const collapsed = useRef(0)
  const { header, scroller, room, body } = refs

  useLayoutEffect(() => {
    const head = header.current
    const el = scroller.current
    const roomEl = room.current
    const bodyEl = body.current
    if (!on) collapsed.current = 0
    if (!on || !head || !el || !roomEl || !bodyEl) return
    const hero = head.querySelector<HTMLElement>('[data-hero]')
    const art = head.querySelector<HTMLElement>('[data-hero-cover]')
    const words = head.querySelector<HTMLElement>('[data-hero-words]')
    const title = words?.querySelector<HTMLElement>('h2')
    if (!hero || !art || !words || !title) return
    // The scroller's frame holds its thumb, which mustn't show beside the
    // open hero. The panel itself takes the cover colour's wash (App.tsx),
    // which reaches as far down as the hero does.
    const frame = el.parentElement
    const surface = head.closest<HTMLElement>('[role="complementary"]')

    // Everything written, to take back off.
    const written = new Map<HTMLElement, Set<string>>()
    const set = (node: HTMLElement, prop: string, value: string) => {
      node.style.setProperty(prop, value)
      let props = written.get(node)
      if (!props) written.set(node, (props = new Set()))
      props.add(prop)
    }
    const clear = () => {
      for (const [node, props] of written) for (const prop of props) node.style.removeProperty(prop)
      written.clear()
    }

    let sizes: HeroSizes | null = null

    const place = () => {
      if (!sizes) return
      const range = heroRange(sizes)
      const s = Math.min(Math.max(el.scrollTop, 0), range)
      collapsed.current = s
      const f = heroFrame(sizes, s)
      const open = range - s
      set(hero, 'height', px(f.height))
      set(art, 'width', px(f.cover))
      set(art, 'height', px(f.cover))
      set(words, 'transform', `translate(${f.wordsX}px, ${f.wordsY}px)`)
      set(words, 'width', px(sizes.width - f.wordsX))
      // The header keeps the collapsed header's place in the column; the
      // rest of it lies over the room at the top of the tab.
      set(head, 'margin-bottom', px(-open))
      if (frame) set(frame, 'clip-path', open > 0 ? `inset(${open}px 0 0 0)` : 'none')
      if (surface) set(surface, HERO_GROW, px(open))
    }

    const measure = () => {
      const width = head.clientWidth
      if (width <= cover + HERO_GAP) {
        // Not laid out (a hidden panel, a test's DOM): the plain header.
        sizes = null
        clear()
        return
      }
      set(hero, 'position', 'relative')
      // A vertical drag is the header's own (onPointerMove, below); a
      // sideways one is still the browser's.
      set(head, 'touch-action', 'pan-x')
      set(title, 'max-width', px(width - cover - HERO_GAP))
      set(words, 'position', 'absolute')
      set(words, 'left', '0')
      set(words, 'top', '0')
      set(words, 'width', px(width - cover - HERO_GAP))
      sizes = { width, cover, words: words.offsetHeight }
      set(roomEl, 'height', px(heroRange(sizes)))
      const content = el.firstElementChild
      const pad = content ? Number.parseFloat(getComputedStyle(content).paddingBottom) || 0 : 0
      set(bodyEl, 'min-height', px(Math.max(0, el.clientHeight - pad)))
      place()
    }

    // A wheel over the hero scrolls the tab, since that's what collapses it.
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey) return
      const line = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientHeight : 1
      el.scrollTop += e.deltaY * line
    }

    // So does a finger dragged up or down it, following the finger with no
    // momentum. It's a drag once it has gone TOUCH_SLOP either way; mostly
    // sideways, it's left to the browser, and a tap is a tap. A drag that
    // ends over a button doesn't press it.
    let drag: { id: number; x: number; y: number; top: number; moving: boolean } | null = null
    let dragEnded = -Infinity
    const onPointerDown = (e: PointerEvent) => {
      if (e.pointerType !== 'touch' || !e.isPrimary) return
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, top: el.scrollTop, moving: false }
    }
    const onPointerMove = (e: PointerEvent) => {
      if (!drag || e.pointerId !== drag.id) return
      if (!drag.moving) {
        const dx = Math.abs(e.clientX - drag.x)
        const dy = Math.abs(e.clientY - drag.y)
        if (dx < TOUCH_SLOP && dy < TOUCH_SLOP) return
        if (dx >= dy) {
          drag = null
          return
        }
        // From here, so the tab doesn't jump by the slop.
        drag = { ...drag, y: e.clientY, top: el.scrollTop, moving: true }
        try {
          head.setPointerCapture(e.pointerId)
        } catch {
          // A pointer that's already gone.
        }
      }
      el.scrollTop = drag.top - (e.clientY - drag.y)
    }
    const onPointerEnd = (e: PointerEvent) => {
      if (!drag || e.pointerId !== drag.id) return
      if (drag.moving && e.type === 'pointerup') dragEnded = performance.now()
      drag = null
    }
    const onClick = (e: MouseEvent) => {
      if (performance.now() - dragEnded > DRAG_CLICK_MS) return
      dragEnded = -Infinity
      e.preventDefault()
      e.stopPropagation()
    }

    // The panel's width, the words' height (a new title, a font arriving)
    // and the scroller's height. The header's height and the words' width
    // change with every scroll, which needs nothing measured again.
    let seen = ''
    const resized = () => {
      const now = `${head.clientWidth} ${words.offsetHeight} ${el.clientHeight}`
      if (now === seen) return
      seen = now
      measure()
    }

    resized()
    el.addEventListener('scroll', place, { passive: true })
    head.addEventListener('wheel', onWheel, { passive: true })
    head.addEventListener('pointerdown', onPointerDown)
    head.addEventListener('pointermove', onPointerMove)
    head.addEventListener('pointerup', onPointerEnd)
    head.addEventListener('pointercancel', onPointerEnd)
    head.addEventListener('click', onClick, true)
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(resized)
    observer?.observe(head)
    observer?.observe(words)
    observer?.observe(el)
    return () => {
      el.removeEventListener('scroll', place)
      head.removeEventListener('wheel', onWheel)
      head.removeEventListener('pointerdown', onPointerDown)
      head.removeEventListener('pointermove', onPointerMove)
      head.removeEventListener('pointerup', onPointerEnd)
      head.removeEventListener('pointercancel', onPointerEnd)
      head.removeEventListener('click', onClick, true)
      observer?.disconnect()
      clear()
    }
  }, [header, scroller, room, body, on, cover, scrollerKey, contentKey])

  return collapsed
}
