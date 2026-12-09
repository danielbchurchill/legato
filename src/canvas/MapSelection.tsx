import { useRef, useState, type Ref } from 'react'
import { PlaylistPicker } from '../panels/AddToPlaylistButton'
import type { usePlayback } from '../playback/usePlayback'
import { useShellLayout } from '../shell/layout'
import { Button } from '../ui/Button'
import { IconButton } from '../ui/IconButton'
import { Popover } from '../ui/Popover'
import { plural } from '../ui/format'
import { useToast } from '../ui/toastContext'
import { selectionTracks, summarise, summaryLine } from './lasso'
import { useGraphIndex } from './outward'

/* Selecting several (Legato v4, #640): the bar and the lasso's outline.
 * DESIGN.md, "Legato v4" › Selecting several. lasso.ts holds the selection
 * and its arithmetic; the map draws the rings (Canvas.tsx).
 *
 * The bar is a glass pill centred in the free space at the player's row's
 * top, 96px from the bottom at 1440: "21 selected" in 13/500, a mono line
 * of what that adds up to ("2 albums · 19 tracks · 1:32:40", an album
 * counting as its tracks and each track once), a hairline, then play, add
 * to queue and add to playlist, and a 28px close that Escape also is. The
 * board's "edit tags" isn't here: no editor takes a set of tracks (DESIGN.md
 * says so under what v4 asked for that isn't built). */

type Playback = Pick<ReturnType<typeof usePlayback>, 'playTracks' | 'queueTracks' | 'status' | 'queueBusy'>

export function SelectionBar({ ids, playback, onClear }: { ids: readonly number[]; playback: Playback; onClear: () => void }) {
  const layout = useShellLayout()
  const index = useGraphIndex()
  const toast = useToast()
  const summary = summarise(index, ids)
  const addRef = useRef<HTMLButtonElement>(null)
  const [picking, setPicking] = useState(false)
  // The playlist picker takes the tracks in their order; it's asked for
  // once the picker opens.
  const [ordered, setOrdered] = useState<number[] | null>(null)
  const source = { kind: 'selection', count: ids.length } as const
  const titled = (tracks: number[]) => tracks.map((id) => ({ id, title: index.titleOf(id) }))

  const play = async () => {
    const tracks = await selectionTracks(index, ids)
    if (tracks.length > 0) void playback.playTracks(titled(tracks), 0, source)
  }
  const addToQueue = async () => {
    const tracks = await selectionTracks(index, ids)
    if (tracks.length === 0) return
    // With nothing playing it starts, as adding to the queue always has,
    // and the queue is the selection's.
    if (playback.status.currentRecordingNodeId == null) {
      void playback.playTracks(titled(tracks), 0, source)
      toast.show({ title: 'now playing', description: `${ids.length} selected · ${plural(tracks.length, 'track')}` })
      return
    }
    const outcome = await playback.queueTracks(titled(tracks), 'end').catch(() => null)
    toast.show(
      outcome == null || outcome.count === 0
        ? { title: "couldn't queue", description: "The selection's files couldn't be found." }
        : { title: 'added to the queue', description: `${ids.length} selected · ${plural(outcome.count, 'track')}` },
    )
  }
  const openPicker = () => {
    if (picking) return setPicking(false)
    setOrdered(null)
    setPicking(true)
    void selectionTracks(index, ids).then(setOrdered)
  }

  return (
    <div
      role="toolbar"
      aria-label="Selection"
      className="glass pointer-events-auto absolute z-10 flex min-h-[44px] -translate-x-1/2 items-center gap-[10px] rounded-full py-[6px] pr-[8px] pl-[14px] whitespace-nowrap"
      style={{ left: layout.cx, bottom: layout.floatingBottom, maxWidth: Math.max(0, layout.free - 48) }}
    >
      <span className="shrink-0 text-[length:var(--text-secondary)] leading-[18px] font-medium text-[var(--color-ink)]">
        {ids.length} selected
      </span>
      <span className="mono min-w-0 truncate text-[length:var(--text-mono)] text-[var(--color-ink-2)]">{summaryLine(summary)}</span>
      <span aria-hidden="true" className="h-[22px] w-px shrink-0 bg-[var(--color-line)]" />
      <Button
        variant="primary"
        size="sm"
        icon="play"
        onClick={() => void play()}
        disabled={playback.queueBusy || summary.tracks.length === 0}
      >
        play
      </Button>
      <Button variant="secondary" size="sm" onClick={() => void addToQueue()} disabled={summary.tracks.length === 0}>
        add to queue
      </Button>
      <Button ref={addRef} variant="secondary" size="sm" onClick={openPicker} disabled={summary.tracks.length === 0}>
        add to playlist
      </Button>
      <Popover
        label="Add to playlist"
        anchorRef={addRef}
        open={picking}
        onOpenChange={setPicking}
        placement="top"
        align="center"
        className="w-[240px] p-[8px]"
      >
        {(close) =>
          ordered == null ? (
            <p className="text-[length:var(--text-secondary)] text-[var(--color-ink-3)]">loading…</p>
          ) : (
            <div onKeyDown={(e) => e.stopPropagation()}>
              <PlaylistPicker nodeIds={ordered} onDone={close} />
            </div>
          )
        }
      </Popover>
      <IconButton icon="cancel" label="Clear the selection" shortcut="esc" size={28} onClick={onClear} />
    </div>
  )
}

/** The lasso as it's drawn: a closed dashed outline that follows the
 * pointer, 1.25px ink-2, 4 on 4 off, filled with the wash. The map writes
 * its path straight to the element as the pointer moves (lasso.ts's
 * lassoPath), so a drag re-renders nothing. */
export function LassoOutline({ pathRef }: { pathRef: Ref<SVGPathElement> }) {
  return (
    <svg aria-hidden="true" className="absolute inset-0 h-full w-full overflow-visible">
      <path
        ref={pathRef}
        d=""
        fill="var(--color-wash)"
        stroke="var(--color-ink-2)"
        strokeWidth={1.25}
        strokeDasharray="4 4"
        strokeLinejoin="round"
        fillRule="evenodd"
      />
    </svg>
  )
}
