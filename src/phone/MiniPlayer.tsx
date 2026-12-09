import { useRef, type PointerEvent as ReactPointerEvent } from 'react'
import { Button } from '../ui/Button'
import { CoverArt } from '../ui/CoverArt'
import { IconButton } from '../ui/IconButton'
import { PlayCircle } from '../ui/PlayCircle'
import { formatDuration } from '../ui/format'
import type { usePlayback } from '../playback/usePlayback'
import { DRAG_SLOP } from './sheetGeometry'
import { usePlayingTrack } from './usePlayingTrack'

/* The mini player (Legato v4, #643): the dock's top row while the playing
 * track's page isn't open. 56px: a 40px cover, the title (14/500) over the
 * artist (12, ink-2), a 36px ink play circle and next in a 44px target, then
 * a 2px progress line under the row, the accent gradient filling what's
 * been played over wash-2. It steps, never eases.
 *
 * The cover opens Now playing. The words open up next, and so does a swipe
 * up on the row, as dragging v2's mini player up did; both go to the
 * playing track's page once it holds up next.
 *
 * It reads the same playback state the desktop's player does, so it drives
 * the native player in the desktop app and the stream in a browser alike.
 * With nothing loaded it says what the desktop's idle pill says, "Nothing
 * playing" and Shuffle library, in the same row: the phone's one way to
 * start the music from nothing. */

type Playback = ReturnType<typeof usePlayback>

export const MINI_PLAYER_HEIGHT = 56
export const PROGRESS_HEIGHT = 2

/* A swipe up this far opens up next. */
const SWIPE = 24

type MiniPlayerProps = {
  playback: Playback
  /** The artist the map's graph names, until the track's details arrive. */
  artist: string | null
  /** Whether there's anything to shuffle: hidden on the desktop while the
   * map is empty or the server can't be reached. */
  canShuffle: boolean
  onShuffleLibrary: () => void
  onOpenNowPlaying: () => void
  onOpenUpNext: () => void
}

export function MiniPlayer({ playback, artist, canShuffle, onShuffleLibrary, onOpenNowPlaying, onOpenUpNext }: MiniPlayerProps) {
  const { status, currentTitle, problem, queueBusy } = playback
  const { nodeId, artist: artistName } = usePlayingTrack(playback, artist)
  const swipe = useSwipeUp(currentTitle != null ? onOpenUpNext : null)

  if (currentTitle == null) {
    return (
      <div role="region" aria-label="Player">
        <div className="flex items-center gap-[10px] pr-[10px] pl-[10px]" style={{ height: MINI_PLAYER_HEIGHT }}>
          <span aria-hidden="true" className="size-[40px] shrink-0 rounded-[var(--radius-art-sm)] bg-[var(--color-wash-2)]" />
          <span className="min-w-0 flex-1 truncate text-body font-medium text-[var(--color-ink-2)]">Nothing playing</span>
          {/* 36px, as the idle pill's own button, inside a 44px target. */}
          <Button
            variant="primary"
            icon="arrow-swap"
            size="lg"
            onClick={onShuffleLibrary}
            disabled={queueBusy || !canShuffle}
            className="touch-target"
          >
            Shuffle library
          </Button>
        </div>
        <Progress positionMs={0} durationMs={null} />
      </div>
    )
  }

  const playing = status.playing
  return (
    <div role="region" aria-label="Player">
      <div className="flex touch-none items-center gap-[10px] pr-[6px] pl-[10px]" style={{ height: MINI_PLAYER_HEIGHT }} {...swipe}>
        {/* The 40px cover takes taps across 44px. */}
        <button
          type="button"
          aria-label="Open now playing"
          onClick={onOpenNowPlaying}
          className="touch-target flex shrink-0 rounded-[var(--radius-art-sm)]"
        >
          <CoverArt
            nodeId={nodeId}
            size="thumb"
            alt=""
            radius="none"
            className="rounded-[var(--radius-art-sm)]"
            style={{ width: 40, height: 40 }}
          />
        </button>
        <button
          type="button"
          aria-label={`Open up next: ${currentTitle}`}
          onClick={onOpenUpNext}
          className="flex h-full min-w-0 flex-1 flex-col justify-center text-left"
        >
          <span title={currentTitle} className="truncate text-body font-medium text-[var(--color-ink)]">
            {currentTitle}
          </span>
          {problem ? (
            // Why the last start didn't play (#184), where the artist was:
            // the play button beside it is the one action that fixes it.
            <span role="alert" title={`${problem.headline}. ${problem.detail}`} className="truncate text-small text-[var(--color-ink-2)]">
              {problem.headline}
            </span>
          ) : (
            <span title={artistName ?? undefined} className="truncate text-small text-[var(--color-ink-2)]">
              {artistName}
            </span>
          )}
        </button>
        <PlayCircle
          size={36}
          variant="ink"
          playing={playing}
          label={problem ? (problem.action === 'retry' ? 'Try again' : 'Skip track') : playing ? 'Pause' : 'Play'}
          disabled={queueBusy}
          onClick={problem ? () => void playback.resolveProblem() : playing ? playback.pause : playback.resume}
          className="touch-target"
        />
        <IconButton
          icon="fast-forward"
          filled
          label="Next track"
          size={44}
          iconSize={22}
          tone="ink"
          tooltip={false}
          disabled={queueBusy}
          onClick={playback.next}
        />
      </div>
      <Progress positionMs={status.positionMs} durationMs={status.currentDurationMs} />
    </div>
  )
}

/* Where the track is, 2px tall across the dock. Live data, so it steps
 * rather than eases (DESIGN.md Motion), which is why it isn't the ui
 * Progress bar. Seeking is up next's transport, not this. */
function Progress({ positionMs, durationMs }: { positionMs: number; durationMs: number | null }) {
  const fraction = durationMs != null && durationMs > 0 ? Math.min(1, positionMs / durationMs) : 0
  return (
    <div
      role="progressbar"
      aria-label="Playback position"
      aria-valuemin={0}
      aria-valuemax={durationMs ?? 0}
      aria-valuenow={positionMs}
      aria-valuetext={`${formatDuration(positionMs)} of ${formatDuration(durationMs)}`}
      className="overflow-hidden bg-[var(--color-wash-2)]"
      style={{ height: PROGRESS_HEIGHT }}
    >
      <div className="h-full bg-[image:var(--accent-fill)]" style={{ width: `${fraction * 100}%` }} />
    </div>
  )
}

/* A finger or a pen dragged up the row. Mouse drags are left alone: a
 * mouse has the words to click. */
function useSwipeUp(onSwipe: (() => void) | null) {
  const start = useRef<{ id: number; x: number; y: number } | null>(null)
  if (onSwipe == null) return {}
  return {
    onPointerDown: (e: ReactPointerEvent) => {
      if (e.pointerType !== 'mouse') start.current = { id: e.pointerId, x: e.clientX, y: e.clientY }
    },
    onPointerMove: (e: ReactPointerEvent) => {
      const from = start.current
      if (!from || from.id !== e.pointerId) return
      const dx = e.clientX - from.x
      const dy = from.y - e.clientY
      if (Math.abs(dx) > DRAG_SLOP && Math.abs(dx) > Math.abs(dy)) start.current = null
      else if (dy >= SWIPE) {
        start.current = null
        onSwipe()
      }
    },
    onPointerUp: () => (start.current = null),
    onPointerCancel: () => (start.current = null),
  }
}
