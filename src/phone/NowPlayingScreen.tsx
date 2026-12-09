import { useRef, type PointerEvent as ReactPointerEvent } from 'react'
import { CoverArt } from '../ui/CoverArt'
import { Equaliser } from '../ui/Equaliser'
import { usePrefersReducedMotion } from '../ui/usePrefersReducedMotion'
import { FavouriteButton } from '../panels/details/FavouriteButton'
import type { NodeDetailsData, TracklistEntry } from '../panels/nodeDetailsData'
import type { RepeatMode, usePlayback } from '../playback/usePlayback'
import { useStreamQuality } from '../playback/useStreamQuality'
import { dismissesOnRelease } from './nowPlayingGesture'
import { Byline } from './PhoneNode'
import { Scrubber } from './Scrubber'
import { DRAG_SLOP, VELOCITY_WINDOW_MS, releaseVelocity, type Sample } from './sheetGeometry'
import { Transport } from './Transport'

/* Now playing on the phone (Legato v4, #644): not a screen of its own any
 * more, but the playing track's details page (PhoneNode.tsx) with a
 * transport in its header. This is that header, as PhonePlaying draws it:
 *
 *   - a 232px cover, centred, 10px corners, with --shadow-sm, which shrinks
 *     on a screen too short for it before anything under it is pushed off;
 *   - 14px under it, the equaliser and "playing · track 2 of 9" (12px,
 *     ink-2), the title (22/28 500) and "Artist · Album" (15px, ink-2, each
 *     a link that moves the page in place), the heart at the right;
 *   - the scrubber (Scrubber.tsx) with the stream's quality between elapsed
 *     and remaining, named as #118's connection indicator names it;
 *   - the transport at 44 / 52 / 64 / 52 / 44, the play circle in ink.
 *
 * A swipe down from the cover closes the page, as Now playing's did: the
 * page follows the finger, the page under it showing as it goes, and on
 * release it either goes back or springs back up. Under reduced motion it
 * doesn't slide away; it's simply gone. */

type Playback = ReturnType<typeof usePlayback>

/* Everything in the scrolling area under the cover that the first screen
 * keeps in view above the dock: the title block, the scrubber and its
 * readouts, the transport and the tabs, with their gaps, and the dock. */
const UNDER_COVER = 8 + 14 + 68 + 14 + 4 + 12 + 16 + 2 + 64 + 6 + 41 + 58 + 8

/* As long as the sheet's spring, so a dismissal ends as the slide does. */
const CLOSE_MS = 280

type PlayingHeaderProps = {
  data: NodeDetailsData
  albumTracks: TracklistEntry[] | null
  /** The album's node, whose cover the track's is. */
  coverId: number
  playback: Playback
  repeatMode: RepeatMode
  onCycleRepeat: () => void
  /** The byline's names: the page in place. */
  onVisit: (id: number) => void
  /** The swipe down went far enough: close the page. */
  onDismiss: () => void
  /** The page is being dragged, and what's under it should show. */
  onPeek?: (peeking: boolean) => void
}

type Drag = { id: number; startX: number; startY: number; samples: Sample[]; active: boolean; offset: number; page: HTMLElement | null }

export function PlayingHeader({ data, albumTracks, coverId, playback, repeatMode, onCycleRepeat, onVisit, onDismiss, onPeek }: PlayingHeaderProps) {
  const { status, problem } = playback
  const { node } = data
  const reduced = usePrefersReducedMotion()
  const quality = useStreamQuality({ embedded: false, currentFileId: status.currentFileId, streaming: status.streaming })
  const at = albumTracks?.findIndex((t) => t.id === node.id) ?? -1
  const position = at >= 0 && albumTracks ? `track ${at + 1} of ${albumTracks.length}` : 'track'

  const drag = useRef<Drag | null>(null)
  const place = (page: HTMLElement | null, y: number | null, animate: boolean) => {
    if (!page) return
    page.style.transition = animate && !reduced ? 'transform var(--motion-spring) var(--ease-spring)' : 'none'
    page.style.transform = y == null ? 'translate3d(0, 100%, 0)' : y > 0 ? `translate3d(0, ${y}px, 0)` : ''
  }
  const onPointerDown = (e: ReactPointerEvent<HTMLElement>) => {
    if (drag.current || (e.pointerType === 'mouse' && e.button !== 0)) return
    drag.current = {
      id: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      samples: [],
      active: false,
      offset: 0,
      page: e.currentTarget.closest('section'),
    }
  }
  const onPointerMove = (e: ReactPointerEvent<HTMLElement>) => {
    const d = drag.current
    if (!d || d.id !== e.pointerId) return
    if (!d.active) {
      const dx = e.clientX - d.startX
      const dy = e.clientY - d.startY
      if (Math.max(Math.abs(dx), Math.abs(dy)) < DRAG_SLOP) return
      // Sideways, or up: the page's own scroll, not a close.
      if (Math.abs(dx) > Math.abs(dy) || dy < 0) {
        drag.current = null
        return
      }
      d.active = true
      d.startY = e.clientY
      e.currentTarget.setPointerCapture(e.pointerId)
      onPeek?.(true)
    }
    d.offset = Math.max(0, e.clientY - d.startY)
    place(d.page, d.offset, false)
    d.samples.push({ y: e.clientY, t: e.timeStamp })
    while (d.samples.length > 2 && e.timeStamp - d.samples[1]!.t > VELOCITY_WINDOW_MS) d.samples.shift()
  }
  const onPointerEnd = (e: ReactPointerEvent<HTMLElement>) => {
    const d = drag.current
    if (!d || d.id !== e.pointerId) return
    drag.current = null
    if (!d.active) return
    // releaseVelocity counts upwards as positive; a dismissal goes down.
    const velocity = e.type === 'pointercancel' ? 0 : -releaseVelocity(d.samples, e.timeStamp)
    const height = d.page?.clientHeight ?? window.innerHeight
    if (dismissesOnRelease({ offset: d.offset, velocity, height })) {
      const page = d.page
      const close = () => {
        if (page) {
          page.style.transition = ''
          page.style.transform = ''
        }
        onPeek?.(false)
        onDismiss()
      }
      if (reduced) close()
      else {
        place(page, null, true)
        window.setTimeout(close, CLOSE_MS)
      }
    } else {
      place(d.page, 0, true)
      window.setTimeout(() => onPeek?.(false), CLOSE_MS)
    }
  }

  return (
    <div className="flex flex-col">
      <div
        // The swipe down starts here; the rest of the page scrolls.
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
        className="mt-[8px] shrink-0 touch-pan-x self-center"
        style={{
          width: `min(232px, max(96px, calc(100cqh - ${UNDER_COVER}px - env(safe-area-inset-bottom))))`,
          aspectRatio: '1 / 1',
        }}
      >
        <CoverArt
          nodeId={coverId}
          size="full"
          radius="hero"
          alt={`Cover art for ${node.title}`}
          className="size-full shadow-[var(--shadow-art-edge),var(--shadow-sm)]"
        />
      </div>

      <div className="mt-[14px] flex items-center gap-[8px]">
        <div className="flex min-w-0 flex-1 flex-col gap-[2px]">
          <span className="flex items-center gap-[6px] text-small text-[var(--color-ink-2)]">
            <Equaliser playing={status.playing} />
            <span className="min-w-0 truncate">playing · {position}</span>
          </span>
          <h1 title={node.title} className="truncate text-[22px] leading-[28px] font-medium text-[var(--color-ink)]">
            {node.title}
          </h1>
          {problem ? (
            // Why the last start didn't play (#184), where the byline was,
            // as the mini player says it.
            <span role="alert" title={`${problem.headline}. ${problem.detail}`} className="truncate text-[15px] leading-[20px] text-[var(--color-ink-2)]">
              {problem.headline}
            </span>
          ) : (
            <Byline data={data} onVisit={onVisit} />
          )}
        </div>
        <FavouriteButton node={node} sheet />
      </div>

      <Scrubber
        className="mt-[14px]"
        positionMs={status.positionMs}
        durationMs={status.currentDurationMs}
        onSeek={playback.seek}
        middle={quality.label}
      />
      <Transport className="mt-[2px]" size="sheet" variant="ink" playback={playback} repeatMode={repeatMode} onCycleRepeat={onCycleRepeat} />
    </div>
  )
}
