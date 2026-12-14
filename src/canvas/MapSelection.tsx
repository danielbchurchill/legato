import { useLayoutEffect, useRef, useState, type Ref } from 'react'
import { PlaylistPicker } from '../panels/AddToPlaylistButton'
import type { usePlayback } from '../playback/usePlayback'
import { useShellLayout } from '../shell/layout'
import { Button } from '../ui/Button'
import { IconButton } from '../ui/IconButton'
import { Popover } from '../ui/Popover'
import { plural } from '../ui/format'
import { useToast } from '../ui/toastContext'
import { usePrefersReducedMotion } from '../ui/usePrefersReducedMotion'
import { selectionTracks, summarise, summaryLine } from './lasso'
import { useGraphIndex } from './outward'
import { selectionBarRoom, type ChromeGroup } from './mapChromeGeometry'

/* Selecting several (Legato v4, #640): the bar and the lasso's outline.
 * DESIGN.md, "Legato v4" › Selecting several. lasso.ts holds the selection
 * and its arithmetic; the map draws the rings (Canvas.tsx).
 *
 * The bar is a glass pill centred in the free space at the player's row's
 * top, 96px from the bottom at 1440, and never under the map's toolbar or
 * mini-map (#675): it slides left of them, or steps up over them where it
 * can't fit beside them (selectionBarRoom). "21 selected" in 13/500, a mono line
 * of what that adds up to ("2 albums · 19 tracks · 1:32:40", an album
 * counting as its tracks and each track once), a hairline, then play, add
 * to queue and add to playlist, and a 28px close that Escape also is. The
 * board's "edit tags" isn't here: no editor takes a set of tracks (DESIGN.md
 * says so under what v4 asked for that isn't built). */

type Playback = Pick<ReturnType<typeof usePlayback>, 'playTracks' | 'queueTracks' | 'status' | 'queueBusy'>

export function SelectionBar({
  ids,
  playback,
  onClear,
  group,
}: {
  ids: readonly number[]
  playback: Playback
  onClear: () => void
  /** The map's toolbar and mini-map, which it keeps clear of. */
  group: ChromeGroup | null
}) {
  const layout = useShellLayout()
  const reduced = usePrefersReducedMotion()
  const index = useGraphIndex()
  const summary = summarise(index, ids)
  const line = summaryLine(summary)
  const barRef = useRef<HTMLDivElement>(null)
  const summaryRef = useRef<HTMLSpanElement>(null)
  // How wide it is with the mono line whole, and with it gone, which is the
  // narrowest it gets: the rest never shrinks.
  const [size, setSize] = useState<{ least: number; natural: number; height: number } | null>(null)
  useLayoutEffect(() => {
    const bar = barRef.current
    const summary = summaryRef.current
    if (!bar || !summary) return
    const next = barSize(bar, summary)
    setSize((last) => (last && last.least === next.least && last.natural === next.natural && last.height === next.height ? last : next))
  }, [ids.length, line])
  const toast = useToast()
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

  const room = selectionBarRoom(layout, group, { height: size?.height ?? 44, least: size?.least ?? 0 })
  const roomWidth = Math.max(0, room.right - room.left)
  const width = Math.min(size?.natural ?? roomWidth, roomWidth)
  // Centred in the free space as nearly as the room beside the group lets it.
  const left = Math.max(room.left, Math.min(layout.cx - width / 2, room.right - width))

  return (
    <div
      ref={barRef}
      role="toolbar"
      aria-label="Selection"
      className="glass pointer-events-auto absolute z-10 flex min-h-[44px] items-center gap-[10px] rounded-full py-[6px] pr-[8px] pl-[14px] whitespace-nowrap"
      style={{
        left,
        bottom: room.bottom,
        maxWidth: roomWidth,
        // Measured before it's first painted.
        visibility: size ? undefined : 'hidden',
        transition: reduced ? 'none' : 'bottom var(--motion-slow) var(--ease-out)',
      }}
    >
      <span className="shrink-0 text-[length:var(--text-secondary)] leading-[18px] font-medium text-[var(--color-ink)]">
        {ids.length} selected
      </span>
      <span ref={summaryRef} className="mono min-w-0 truncate text-[length:var(--text-mono)] text-[var(--color-ink-2)]">
        {line}
      </span>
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

/** The bar's narrowest, its width with the mono line whole, and its height:
 * its padding and border, every part in its row but the mono line, which
 * truncates to nothing, and the gaps between them. A popover it opens is
 * drawn outside its row. */
function barSize(bar: HTMLElement, summary: HTMLElement): { least: number; natural: number; height: number } {
  const style = getComputedStyle(bar)
  const px = (value: string) => Number.parseFloat(value) || 0
  const inRow = [...bar.children].filter((child) => !['fixed', 'absolute'].includes(getComputedStyle(child).position)) as HTMLElement[]
  const frame = px(style.paddingLeft) + px(style.paddingRight) + px(style.borderLeftWidth) + px(style.borderRightWidth)
  const parts = inRow.filter((child) => child !== summary).reduce((sum, child) => sum + child.offsetWidth, 0)
  const least = Math.ceil(frame + parts + px(style.columnGap) * Math.max(0, inRow.length - 1))
  return { least, natural: least + Math.ceil(summary.scrollWidth), height: bar.offsetHeight }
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
