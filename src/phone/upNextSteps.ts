import type { OutwardStep } from '../canvas/outward'

/* Play outward's steps in the phone's up next (Legato v4, #640, #644), and
 * how a held row moves among rows that a step's header can sit between.
 *
 * A header starts each step, at the first of its tracks in the order they'll
 * play, as the desktop's up next heads them (UpNextTab.tsx). A track queued
 * by hand among them has no step, and the step around it goes on without a
 * second header.
 *
 * Rows aren't evenly spaced once headers sit between them, so a lift reads
 * where each row is when it starts (`tops`, each row's offset in the list)
 * rather than multiplying by the row's height. With no headers the two give
 * the same answers. */

/** Which rows start a step: the step, or null for a row that doesn't. */
export function stepHeads(entries: readonly { recordingNodeId: number }[], stepOf: ReadonlyMap<number, OutwardStep> | null): (OutwardStep | null)[] {
  const heads: (OutwardStep | null)[] = []
  let last = 0
  for (const entry of entries) {
    const step = stepOf?.get(entry.recordingNodeId)
    heads.push(step && step.step !== last ? step : null)
    if (step) last = step.step
  }
  return heads
}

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
