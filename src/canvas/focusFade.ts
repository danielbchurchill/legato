/* How the map's WebGL layers end a change on screen (#671): the colour of a
 * lit line through the focus crossfade, and one more draw after each burst
 * of drawing.
 *
 * WebKit on Linux (WebKitGTK, and WPE) shows a WebGL canvas one draw
 * behind: after the last draw of a burst, the screen keeps the draw before
 * it until something draws again. Chrome and WebKit on macOS show the last
 * draw. So on Linux the end of every change, a hover's fade-out, a theme
 * change, a map switch, the end of a settle, showed one step short, and
 * stayed that way while the map was still. Neither half below depends on
 * which browser it is. */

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

/** What the trailing draw waits on: the next animation frame, and then the
 * end of it. Each returns a cancel. */
export type FrameClock = {
  frame(run: () => void): () => void
  later(run: () => void): () => void
}

const browserClock: FrameClock = {
  frame(run) {
    const id = requestAnimationFrame(() => run())
    return () => cancelAnimationFrame(id)
  },
  later(run) {
    const id = setTimeout(run, 0)
    return () => clearTimeout(id)
  },
}

export type TrailingRedraw = {
  /** Called after every draw. */
  rendered(): void
  kill(): void
}

/** One more draw once a burst of drawing ends, so a browser that shows a
 * canvas one draw behind ends on the last draw. `rendered` is told about
 * every draw; once a whole animation frame has gone by with no draw after
 * it, `draw` runs, once. The draw it makes is ignored, so it never arms
 * another and never chains.
 *
 * It waits for the frame to end rather than drawing in the frame's own
 * callback: an animation that asks for its next frame after it draws (the
 * focus crossfade does) would have its next frame's callback run after
 * this one, and every frame of it would draw twice. Drawn after the frame,
 * the extra draw reaches the screen on the frame after that. */
export function createTrailingRedraw(draw: () => void, clock: FrameClock = browserClock): TrailingRedraw {
  let renders = 0
  let armed = false
  let drawing = false
  let cancel: (() => void) | null = null

  const arm = () => {
    const seen = renders
    cancel = clock.frame(() => {
      cancel = clock.later(() => {
        cancel = null
        // Drawn again during that frame: wait for the end of the next one.
        if (renders !== seen) {
          arm()
          return
        }
        armed = false
        drawing = true
        try {
          draw()
        } finally {
          drawing = false
        }
      })
    })
  }

  return {
    rendered() {
      if (drawing) return
      renders++
      if (armed) return
      armed = true
      arm()
    },
    kill() {
      cancel?.()
      cancel = null
      armed = false
    },
  }
}
