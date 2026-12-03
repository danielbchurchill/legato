/* About how long adding music's copy has left (#586), for the line under
 * the copying bar. The rate is the bytes sent over the last WINDOW_MS, not
 * the whole run's or the first file's: a first file read from a sleeping
 * drive, or a stretch of small files, says little about the rest. Nothing
 * is said until the copy has run WARM_UP_MS, and a line once shown holds
 * for HOLD_MS, so it doesn't flick between "4 min" and "5 min" with every
 * progress event (src-tauri/src/import.rs sends about five a second). */

export const WINDOW_MS = 10_000
export const WARM_UP_MS = 6_000
export const HOLD_MS = 5_000

type Sample = { t: number; done: number }

export class TimeLeft {
  #samples: Sample[] = []
  #startedAt: number | null = null
  #shown: string | null = null
  #shownAt = 0

  /** Takes one progress event's bytes sent and total, at `now` in ms, and
   * answers the line to show, or null while there's too little to go on. */
  sample(done: number, total: number, now: number): string | null {
    if (this.#startedAt === null) this.#startedAt = now
    this.#samples.push({ t: now, done })
    // The oldest sample kept is the last one at or before the window's
    // start, so the rate always spans the whole window once there is one.
    while (this.#samples.length > 2 && this.#samples[1]!.t <= now - WINDOW_MS) this.#samples.shift()
    if (done >= total) {
      this.#shown = null
      return null
    }
    if (now - this.#startedAt < WARM_UP_MS) return null
    if (this.#shown !== null && now - this.#shownAt < HOLD_MS) return this.#shown
    const first = this.#samples[0]!
    const elapsed = now - first.t
    const rate = elapsed > 0 ? (done - first.done) / elapsed : 0
    // No bytes moved in the whole window: keep what was said rather than
    // guess at forever.
    if (rate <= 0) return this.#shown
    this.#shown = aboutLeft((total - done) / rate / 1000)
    this.#shownAt = now
    return this.#shown
  }
}

/** "about 4 min left", "about 1 hr 20 min left", "less than a minute left".
 * Past an hour, minutes go to the nearest five: more would be false precision. */
export function aboutLeft(seconds: number): string {
  if (seconds < 60) return 'less than a minute left'
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `about ${minutes} min left`
  const rounded = Math.round(minutes / 5) * 5
  const hours = Math.floor(rounded / 60)
  const rest = rounded % 60
  return rest === 0 ? `about ${hours} hr left` : `about ${hours} hr ${rest} min left`
}
