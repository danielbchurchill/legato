import type Sigma from 'sigma'
import { Icon } from '../ui/Icon'
import { useNodeAnchor, type NodeAnchor } from './useNodeAnchor'

/* Legato v4 (#638): the pin beside a node you placed, while it's hovered or
 * selected. The `pin` glyph at 14px in the accent, 6px outside the dot at
 * its lower left: the glyph's top-right corner, where its head is, sits 6px
 * out from the dot's edge on the diagonal down and to the left, so the
 * needle points away from the dot.
 *
 * DOM over the map like the playing halo (useNodeAnchor), not part of the
 * dot, so it follows the node through pans, zooms and the layout settling. */

const PIN_PX = 14
const OUTSIDE_PX = 6

function place(element: HTMLDivElement, { x, y, radiusPx }: NodeAnchor): void {
  const out = (radiusPx + OUTSIDE_PX) * Math.SQRT1_2
  element.style.transform = `translate(${x - out - PIN_PX}px, ${y + out}px)`
}

export function PlacedPin({ renderer, nodeKey }: { renderer: Sigma | null; nodeKey: string }) {
  const ref = useNodeAnchor(renderer, nodeKey, place)
  return (
    <div ref={ref} aria-hidden="true" className="pointer-events-none absolute top-0 left-0 flex text-[var(--color-accent)]">
      <Icon name="pin" size={PIN_PX} />
    </div>
  )
}
