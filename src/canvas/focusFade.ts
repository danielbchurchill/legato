/* The colour of a lit line through the map's focus crossfade (#671).
 *
 * WebKit on Linux (WebKitGTK, and WPE) shows a WebGL canvas one draw
 * behind: after the last draw of a burst, the screen keeps the draw before
 * it until something draws again. Chrome and WebKit on macOS show the last
 * draw. A hover's fade-out ends with a burst like that, so whatever its
 * second-to-last frame drew is what Linux kept. */

type Channels = [number, number, number, number]

/* An rgba() or rgb() colour as numbers; sigma's colours are always one of
 * them by the time the edge reducer hands them on. */
function channels(color: string): Channels {
  const m = color.match(/[\d.]+/g)
  if (!m || m.length < 3) return [0, 0, 0, 0]
  return [Number(m[0]), Number(m[1]), Number(m[2]), m.length >= 4 ? Number(m[3]) : 1]
}

/** A lit line's colour partway through the focus crossfade: its resting
 * colour at 0, its lit colour at 1. Both come premultiplied, as sigma is
 * handed them, and mixing premultiplied colours is a crossfade between the
 * two lines as drawn, so no step of it is fainter than the fainter end.
 * A lit line used to fade its own alpha toward nothing and turn back to its
 * resting colour only on the last frame, so the frame before it drew the
 * line almost invisible, and that is the frame WebKitGTK kept. */
export function crossfadeColor(rest: string, lit: string, progress: number): string {
  const t = Math.min(1, Math.max(0, progress))
  if (t === 0) return rest
  if (t === 1) return lit
  const a = channels(rest)
  const b = channels(lit)
  const mix = (i: number) => a[i] + (b[i] - a[i]) * t
  return `rgba(${Math.round(mix(0))},${Math.round(mix(1))},${Math.round(mix(2))},${mix(3)})`
}

/** A lit line's width partway through the crossfade, the same way. */
export function crossfadeWidth(rest: number, lit: number, progress: number): number {
  const t = Math.min(1, Math.max(0, progress))
  return rest + (lit - rest) * t
}
