import { useMemo, useRef, type RefObject } from 'react'
import { Icon } from '../../ui/Icon'
import { currentLyricIndex, parseSyncedLyrics } from '../lyrics'
import { useLyrics } from '../useLyrics'
import { useLyricsFollow } from '../useLyricsFollow'
import { Empty } from './Empty'

/** Lines fade in over the top 28px of whatever scrolls the lyrics and out
 * over the bottom 56px, here and on the phone (Legato v4, #633). */
export const LYRICS_FADE = '[mask-image:linear-gradient(transparent,black_28px,black_calc(100%-56px),transparent)]'

type LyricsProps = {
  nodeId: number
  positionMs: number
  scroller: RefObject<HTMLElement | null>
  /** The details panel's lines (Legato v4, #635): sung lines in ink-2 and
   * those still to come in ink-3, 10px apart, 20/30 in the wide panel. The
   * phone's Now playing keeps v2's until its own pass (W11): sung lines in
   * ink-3, the rest in ink-2, 6px apart. */
  panel?: boolean
  wide?: boolean
  /** Synced lyrics follow the song only for the track that's playing. Any
   * other track's are text to read, every line in ink. */
  follow?: boolean
}

/** The track's lyrics. Synced ones follow the song in `scroller`, the
 * element they scroll in, the sung line held a third of the way down it
 * (useLyricsFollow.ts). The phone's Now playing shows them in place of the
 * cover. */
export function Lyrics({ nodeId, positionMs, scroller, panel = false, wide = false, follow = true }: LyricsProps) {
  const { lyrics, lyricsWaitVisible } = useLyrics(nodeId, true)
  const parsed = useMemo(
    () => (lyrics && lyrics !== 'loading' && lyrics.syncedLyrics ? parseSyncedLyrics(lyrics.syncedLyrics) : null),
    [lyrics],
  )
  const synced = follow ? parsed : null
  const current = synced ? currentLyricIndex(synced, positionMs) : -1
  const currentRef = useRef<HTMLSpanElement>(null)
  const { tail } = useLyricsFollow({ scroller, line: currentRef, current, lines: synced && synced.length > 0 ? synced : null })

  if (lyrics === 'loading') {
    return lyricsWaitVisible ? (
      <p className={`${panel ? 'px-[8px] pt-[18px]' : 'mt-[16px]'} text-[length:var(--text-secondary)] text-[var(--color-ink-3)]`}>
        Looking up lyrics…
      </p>
    ) : null
  }
  if (lyrics === null || !lyrics.found) {
    return (
      <Empty
        icon={<Icon name="info" size={24} />}
        title="No lyrics found"
        body="Nothing matched this track. Instrumentals show as instrumental instead."
      />
    )
  }
  if (lyrics.instrumental) return <Empty title="Instrumental" body="This track has no words to show." />

  const lineClass = `${wide ? 'text-[20px] leading-[30px]' : 'text-[17px] leading-[26px]'} [text-wrap:pretty]`
  const list = panel ? 'flex flex-col gap-[10px] px-[8px] pt-[18px] pb-[40px]' : 'mt-[16px] flex flex-col gap-[6px]'
  const pause = panel ? 'h-[8px] shrink-0' : 'h-[10px]'
  if (synced && synced.length > 0) {
    const sung = panel ? 'text-[var(--color-ink-2)]' : 'text-[var(--color-ink-3)]'
    const toCome = panel ? 'text-[var(--color-ink-3)]' : 'text-[var(--color-ink-2)]'
    return (
      <div className={list}>
        {synced.map((line, i) =>
          line.text === '' ? (
            // A pause is followed like a line, so the lyrics hold still
            // through it rather than jumping back to the top.
            <span key={i} ref={i === current ? currentRef : undefined} aria-hidden="true" className={pause} />
          ) : (
            <span
              key={i}
              ref={i === current ? currentRef : undefined}
              aria-current={i === current ? 'true' : undefined}
              className={`${lineClass} transition-colors duration-[var(--motion-base)] ${
                i === current ? 'font-medium text-[var(--color-ink)]' : i < current ? sung : toCome
              }`}
            >
              {line.text}
            </span>
          ),
        )}
        {/* Room for the last lines to reach the reading position. */}
        <span aria-hidden="true" className="shrink-0" style={{ height: tail }} />
      </div>
    )
  }
  // Unsynced lyrics have no "now", so every line is simply text to read; so
  // are synced ones away from the track that's playing.
  const plain = lyrics.plainLyrics ?? (parsed ? parsed.map((line) => line.text).join('\n') : '')
  return (
    <div data-selectable className={list}>
      {plain.split(/\n/).map((line, i) =>
        line.trim() === '' ? (
          <span key={i} aria-hidden="true" className={pause} />
        ) : (
          <span key={i} className={`${lineClass} text-[var(--color-ink)]`}>
            {line}
          </span>
        ),
      )}
    </div>
  )
}
