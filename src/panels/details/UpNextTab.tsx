import { Fragment, useEffect, useState, type DragEvent } from 'react'
import { Button } from '../../ui/Button'
import { CoverArt } from '../../ui/CoverArt'
import { Icon } from '../../ui/Icon'
import { Kbd } from '../../ui/Kbd'
import { MOD_KEY_LABEL } from '../../shell/keys'
import { formatClock, formatDuration, NO_VALUE } from '../../ui/format'
import { useGraph } from '../../canvas/graphContext'
import { getRouteHover, playUpNext, routeNumbered, rowLit, setRouteHover, useRouteHover, useRouteShown } from '../../canvas/MapRoute'
import { useOutward, type OutwardStep } from '../../canvas/outward'
import type { QueueEntry, usePlayback } from '../../playback/usePlayback'
import { sourceLine, usePlaylistName } from '../queueSource'
import { Empty } from './Empty'

/* The playing track's first tab (Legato v4, #635): what plays after it. A
 * 36px line says where the queue came from ("playing from …", or
 * "replaying tonight" for a session from History), with how many tracks and how
 * long at the right, then 44px rows: the position in a wash-2 badge, a 32px
 * cover, the title over the artist, and the length, which hover and focus
 * swap for the drag handle. The position sits at the end of a column as
 * wide as three digits' badge (NUMBER_COLUMN), so the covers line up at 9,
 * 10 and 100 (#669). The handle is also the keyboard's way to
 * reorder: arrow keys move the track, Delete takes it out. A click on a row
 * plays it. With nothing queued, Shuffle library.
 *
 * While the queue shows as a route on the map (#639), a row whose stop the
 * map numbers carries its number in an accent badge, as the map's badge
 * does: the first nine at most, since the route ends there. Pointing at a
 * row rings its stop on the map; pointing at a badge on the map washes its
 * row.
 *
 * While play outward fills the queue (#640), the line reads "outward from
 * …" with "N so far" at the right, and a 30px header starts each step: an
 * accent badge with the step's number, in the rows' number column, and what
 * it is ("this album", "more from Bob Dylan"). Its rows' numbers stay
 * plain, route or no route, so the steps' are the only accent numbers
 * (#669). */

/** The number column: as wide as a three-digit badge in mono 11 with its
 * 5px sides. */
export const NUMBER_COLUMN = 30

type Playback = ReturnType<typeof usePlayback>

export function UpNextTab({
  playback,
  albumTitle,
  onShuffleLibrary,
}: {
  playback: Playback
  /** The playing track's album, which an album's queue is named for. */
  albumTitle: string | null
  onShuffleLibrary: () => void
}) {
  const graph = useGraph()
  const playlistNames = usePlaylistName(playback.queueSource)
  // "playing from Highway 61 Revisited", or "replaying tonight" (#642).
  const line = sourceLine(playback.queueSource, albumTitle, playlistNames)
  const [dragFrom, setDragFrom] = useState<number | null>(null)
  const [dropAt, setDropAt] = useState<number | null>(null)
  const routeShown = useRouteShown()
  const routeHover = useRouteHover()
  // Play outward's queue has the steps' numbers; the route numbers none.
  const numbered = routeNumbered(playback.queueSource)
  // #640: the station filling this queue, while it's the queue's source.
  const station = useOutward()
  const source = playback.queueSource
  const outward = source?.kind === 'outward' && station?.origin === source.nodeId ? station : null
  // A row hovered as the tab goes doesn't leave its stop ringed.
  useEffect(
    () => () => {
      if (getRouteHover()?.from === 'list') setRouteHover(null)
    },
    [],
  )

  if (playback.upNext.length === 0) {
    return (
      <Empty
        title="Nothing after this track"
        body={
          <>
            Add tracks from anywhere with <Kbd>{MOD_KEY_LABEL}↵</Kbd>, or keep going.
          </>
        }
      >
        <Button variant="secondary" icon="arrow-swap" onClick={onShuffleLibrary}>
          Shuffle library
        </Button>
      </Empty>
    )
  }

  // There's no "jump to index" in the player, so a row click steps forward
  // that many times; each step is serialized behind the last. A badge on
  // the map does the same (MapRoute.tsx).
  const jumpTo = (index: number) => playUpNext(playback.next, index)

  const onDrop = (e: DragEvent, index: number) => {
    e.preventDefault()
    if (dragFrom != null && dragFrom !== index) void playback.moveUpNext(dragFrom, index)
    setDragFrom(null)
    setDropAt(null)
  }

  const total = playback.upNext.reduce((n, entry) => n + (entry.durationMs ?? 0), 0)
  // Which rows start a step: the first of each, in the order they'll
  // play. A track queued by hand among them has no step, and the step
  // around it goes on without a second header.
  const stepHeads: (OutwardStep | null)[] = []
  let lastStep = 0
  for (const entry of playback.upNext) {
    const step = outward?.stepOf.get(entry.recordingNodeId)
    stepHeads.push(step && step.step !== lastStep ? step : null)
    if (step) lastStep = step.step
  }

  return (
    <>
      <div className="flex h-[36px] items-center justify-between gap-[8px] px-[8px]">
        <span className="min-w-0 truncate text-[12px] leading-[16px] font-medium tracking-[0.02em] text-[var(--color-ink-2)]">
          {line ?? 'up next'}
        </span>
        <span className="flex shrink-0 items-center gap-[10px]">
          <span className="mono text-[length:var(--text-mono)] text-[var(--color-ink-2)]">
            {outward ? `${playback.upNext.length} so far` : `${playback.upNext.length} · ${formatClock(total)}`}
          </span>
          <Button onClick={() => void playback.clearUpNext()} disabled={playback.queueBusy}>
            clear
          </Button>
        </span>
      </div>
      <ol className="flex flex-col">
        {playback.upNext.map((entry, i) => (
          <Fragment key={`${entry.recordingNodeId}-${i}`}>
            {outward && stepHeads[i] && <StepHeader step={stepHeads[i]} />}
            <UpNextRow
              entry={entry}
              index={i}
              count={playback.upNext.length}
              artist={graph.byId.get(entry.recordingNodeId)?.subtitle ?? null}
              busy={playback.queueBusy}
              lit={rowLit(i, routeShown, numbered)}
              pointed={routeHover?.from === 'map' && routeHover.index === i}
              dropTarget={dropAt === i && dragFrom !== i}
              onPlay={() => void jumpTo(i)}
              onMove={(to) => void playback.moveUpNext(i, to)}
              onRemove={() => void playback.removeUpNext(i)}
              onDragStart={() => setDragFrom(i)}
              onDragOver={(e) => {
                e.preventDefault()
                setDropAt(i)
              }}
              onDrop={(e) => onDrop(e, i)}
              onDragEnd={() => {
                setDragFrom(null)
                setDropAt(null)
              }}
            />
          </Fragment>
        ))}
      </ol>
    </>
  )
}

/** Play outward's step: its number in the accent badge, in the rows'
 * number column, then what it is, where the rows' covers start. */
function StepHeader({ step }: { step: OutwardStep }) {
  return (
    <li
      aria-label={`Step ${step.step}: ${step.words}`}
      className="flex h-[30px] items-center gap-[10px] px-[8px] text-[12px] leading-[16px] font-medium tracking-[0.02em] text-[var(--color-ink-2)]"
    >
      <span aria-hidden="true" className="flex shrink-0 justify-end" style={{ width: NUMBER_COLUMN }}>
        <span className="mono inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-[image:var(--accent-fill)] px-[5px] text-[11px] leading-none text-[var(--color-on-accent)]">
          {step.step}
        </span>
      </span>
      <span aria-hidden="true" className="truncate">
        {step.words}
      </span>
    </li>
  )
}

/** A row the pointer or the focus left stops ringing its stop, unless
 * another has taken over. */
function leaveRow(index: number) {
  const hover = getRouteHover()
  if (hover?.from === 'list' && hover.index === index) setRouteHover(null)
}

type UpNextRowProps = {
  entry: QueueEntry
  index: number
  count: number
  artist: string | null
  busy: boolean
  /** The map numbers this row's stop: its badge is the accent's. */
  lit: boolean
  /** Its badge on the map is under the pointer. */
  pointed: boolean
  dropTarget: boolean
  onPlay: () => void
  onMove: (to: number) => void
  onRemove: () => void
  onDragStart: () => void
  onDragOver: (e: DragEvent) => void
  onDrop: (e: DragEvent) => void
  onDragEnd: () => void
}

function UpNextRow({
  entry,
  index,
  count,
  artist,
  busy,
  lit,
  pointed,
  dropTarget,
  onPlay,
  onMove,
  onRemove,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
}: UpNextRowProps) {
  return (
    <li
      draggable={!busy}
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = 'move'
        onDragStart()
      }}
      onDragOver={onDragOver}
      onDrop={onDrop}
      onDragEnd={onDragEnd}
      // The row under the pointer or the focus rings its stop on the map.
      onMouseEnter={() => setRouteHover({ index, from: 'list' })}
      onMouseLeave={() => leaveRow(index)}
      onFocus={() => setRouteHover({ index, from: 'list' })}
      onBlur={() => leaveRow(index)}
      className={`group relative flex min-h-[44px] items-center gap-[10px] rounded-[var(--radius-control)] px-[8px] transition-colors duration-[var(--motion-fast)] hover:bg-[var(--color-wash)] ${
        pointed ? 'bg-[var(--color-wash)]' : ''
      } ${dropTarget ? 'shadow-[inset_0_2px_0_var(--color-accent)]' : ''}`}
    >
      <span aria-hidden="true" className="flex shrink-0 justify-end" style={{ width: NUMBER_COLUMN }}>
        <span
          data-position
          data-lit={lit || undefined}
          className={`mono inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-[5px] text-[11px] leading-none ${
            lit ? 'bg-[image:var(--accent-fill)] text-[var(--color-on-accent)]' : 'bg-[var(--color-wash-2)] text-[var(--color-ink-2)]'
          }`}
        >
          {index + 1}
        </span>
      </span>
      <CoverArt nodeId={entry.recordingNodeId} size="thumb" radius="sm" className="size-[32px]" />
      <button
        type="button"
        onClick={onPlay}
        disabled={busy}
        aria-label={`Play ${entry.title}, ${index + 1} of ${count} up next`}
        className="flex min-w-0 flex-1 flex-col text-left disabled:pointer-events-none"
      >
        <span title={entry.title} className="truncate text-[length:var(--text-body)] leading-[20px] text-[var(--color-ink)]">
          {entry.title}
        </span>
        <span className="truncate text-small text-[var(--color-ink-2)]">{artist ?? NO_VALUE}</span>
      </button>
      <span className="mono shrink-0 text-[length:var(--text-mono)] text-[var(--color-ink-2)] group-focus-within:hidden group-hover:hidden">
        {formatDuration(entry.durationMs)}
      </span>
      <button
        type="button"
        aria-label={`Reorder ${entry.title}`}
        aria-description="Arrow keys move it, Delete removes it from the queue"
        disabled={busy}
        onKeyDown={(e) => {
          if (e.key === 'ArrowUp' && index > 0) {
            e.preventDefault()
            onMove(index - 1)
          } else if (e.key === 'ArrowDown' && index < count - 1) {
            e.preventDefault()
            onMove(index + 1)
          } else if (e.key === 'Delete' || e.key === 'Backspace') {
            e.preventDefault()
            onRemove()
          }
        }}
        className="hidden shrink-0 cursor-grab text-[var(--color-ink-2)] group-focus-within:inline-flex group-hover:inline-flex active:cursor-grabbing"
      >
        <Icon name="list" size={18} />
      </button>
    </li>
  )
}
