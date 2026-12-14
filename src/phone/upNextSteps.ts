/* Where a held row lands in the phone's up next (Legato v4, #644).
 *
 * A lift reads where each row is when it starts (`tops`, each row's offset
 * in the list) rather than multiplying by the row's height. Play outward's
 * step headers (#640) made the rows uneven; since #677 its queue is one
 * list and they're gone, but rows read from the page stay right whatever
 * sits between them. */

/** Where a row held at `from` lands, moved `dy` px: the row whose top its
 * own top is now nearest. */
export function targetAt(tops: readonly number[], from: number, dy: number): number {
  const at = (tops[from] ?? 0) + dy
  let best = from
  for (let i = 0; i < tops.length; i++) if (Math.abs(tops[i]! - at) < Math.abs(tops[best]! - at)) best = i
  return best
}

/** How far a row moves to make room while the row at `from` is held over
 * `to`: each row between steps into the place of its neighbour towards
 * `from`. */
export function slotShift(tops: readonly number[], index: number, from: number, to: number): number {
  if (from < to && index > from && index <= to) return tops[index - 1]! - tops[index]!
  if (to < from && index >= to && index < from) return tops[index + 1]! - tops[index]!
  return 0
}
