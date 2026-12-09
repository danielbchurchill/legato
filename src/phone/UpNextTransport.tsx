import { CoverArt } from '../ui/CoverArt'
import { IconButton } from '../ui/IconButton'
import { PlayCircle } from '../ui/PlayCircle'
import { formatDuration } from '../ui/format'
import type { usePlayback } from '../playback/usePlayback'

/* The playing track's page collapsed (Legato v4, #644; PhoneLyrics): once
 * the page has scrolled the cover, the title block, the scrubber and the
 * transport away, this strip holds the transport's place under the top bar,
 * with the tabs stuck under it. 56px: a 44px cover, the title (16/500) over
 * the artist (13, ink-2), a 40px ink play circle and next in a 44px target;
 * then a 2px ink line of how far the track has played, which steps rather
 * than eases, as live data does (DESIGN.md Motion). PhoneNode.tsx fades it
 * in as the page scrolls. */

type Playback = ReturnType<typeof usePlayback>

/** The strip, its progress line and the 6px over the tabs: where the
 * tabs stick on the playing track's page. */
export const PLAYING_STRIP_HEIGHT = 70

export function PlayingStrip({ playback, nodeId, artist }: { playback: Playback; nodeId: number; artist: string | null }) {
  const { status, currentTitle, problem, queueBusy } = playback
  const playing = status.playing
  const length = status.currentDurationMs
  const fraction = length != null && length > 0 ? Math.min(1, status.positionMs / length) : 0
  return (
    <div role="region" aria-label="Player" style={{ height: PLAYING_STRIP_HEIGHT }}>
      <div className="flex h-[56px] items-center gap-[12px]">
        <CoverArt nodeId={nodeId} size="thumb" alt="" radius="sm" className="size-[44px] shrink-0" />
        <div className="flex min-w-0 flex-1 flex-col">
          <span title={currentTitle ?? undefined} className="truncate text-[16px] leading-[22px] font-medium text-[var(--color-ink)]">
            {currentTitle}
          </span>
          <span className="truncate text-secondary text-[var(--color-ink-2)]">{problem ? problem.headline : artist}</span>
        </div>
        <PlayCircle
          size={40}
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
          onClick={() => void playback.next()}
        />
      </div>
      <div
        role="progressbar"
        aria-label="Playback position"
        aria-valuemin={0}
        aria-valuemax={length ?? 0}
        aria-valuenow={status.positionMs}
        aria-valuetext={`${formatDuration(status.positionMs)} of ${formatDuration(length)}`}
        className="mt-[4px] h-[2px] overflow-hidden bg-[var(--color-wash-2)]"
      >
        <div className="h-full bg-[var(--color-ink)]" style={{ width: `${fraction * 100}%` }} />
      </div>
    </div>
  )
}
