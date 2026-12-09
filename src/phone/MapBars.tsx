import { useLayoutEffect, useRef, useState } from 'react'
import { useGraph } from '../canvas/graphContext'
import { selectionTracks, summarise, summaryLine } from '../canvas/lasso'
import { useGraphIndex } from '../canvas/outward'
import { clearPath, hiddenStops, hiddenWords, playPath, type PathShown } from '../canvas/pathBetween'
import type { Settings } from '../hooks/useSettings'
import { PlaylistPicker } from '../panels/AddToPlaylistButton'
import { useMapDraws } from '../panels/mapShow'
import type { usePlayback } from '../playback/usePlayback'
import { Button } from '../ui/Button'
import { Icon } from '../ui/Icon'
import { IconButton } from '../ui/IconButton'
import { Menu } from '../ui/Menu'
import { Popover } from '../ui/Popover'
import { TouchLayoutContext } from '../ui/touchLayout'
import { plural } from '../ui/format'
import { useMenu } from '../ui/useMenu'
import { useToast } from '../ui/toastContext'

/* The bars the phone's map shows where a node's card sits (Legato v4,
 * #644): the path between two's (PhoneMapTools' "Path from here to…"), and
 * the selection's ("Select several"). The desktop draws the path as a pill
 * under the capsule and the selection as a bar above the player
 * (MapPath.tsx, MapSelection.tsx); a phone has the dock there, so they sit
 * where the card does, 8px in from the sides and 8px above the dock, glass
 * with 22px corners and 12px in, and the map keeps what it frames clear of
 * them (PhoneShell).
 *
 * Each is two rows, the same height however far it's got, so the map that
 * frames a path once it comes never frames it under a bar that grew:
 *
 *   - the path: `branch` in the accent, its two ends' names over "N links"
 *     in mono (or how the search went), close; then "play the path", one
 *     track per stop, as the desktop's pill plays it.
 *   - the selection: "21 selected" over what it adds up to in mono ("2
 *     albums · 19 tracks · 1:32:40", an album counting as its tracks), close;
 *     then play, add to queue, add to playlist and more, whose one item is
 *     play next. While "Select several" is on with nothing picked yet, it
 *     says how to pick. The board's "edit tags" isn't here, as it isn't on
 *     the desktop: no editor takes a set of tracks. */

type Playback = ReturnType<typeof usePlayback>

const FRAME = 'glass pointer-events-auto rounded-[22px] p-[12px]'
const NAME = 'min-w-0 truncate text-[16px] leading-[22px] font-medium text-[var(--color-ink)]'
const MONO = 'mono truncate text-[length:var(--text-mono)] text-[var(--color-ink-2)]'

type MapBarsProps = {
  /** Their bottom edge, from the bottom of the screen. */
  bottom: string
  onHeight: (height: number) => void
  path: PathShown | null
  /** The selection while there's one, or "Select several" is on; else null. */
  selection: readonly number[] | null
  settings: Settings
  playback: Playback
  /** The selection's close: it clears, and "Select several" goes off. */
  onLeaveSelection: () => void
}

/** The bars, stacked 8px apart, reporting their height together. */
export function MapBars({ bottom, onHeight, path, selection, settings, playback, onLeaveSelection }: MapBarsProps) {
  const graph = useGraph()
  const drawsNode = useMapDraws(settings)
  const ref = useRef<HTMLDivElement>(null)
  const onHeightRef = useRef(onHeight)
  onHeightRef.current = onHeight
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    onHeightRef.current(el.offsetHeight)
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => onHeightRef.current(el.offsetHeight))
    observer.observe(el)
    return () => {
      observer.disconnect()
      onHeightRef.current(0)
    }
  }, [])
  return (
    <TouchLayoutContext.Provider value={true}>
      <div ref={ref} data-map-bars className="pointer-events-none absolute inset-x-[8px] z-[25] flex flex-col gap-[8px]" style={{ bottom }}>
        {selection != null && <SelectionBar ids={selection} playback={playback} onClose={onLeaveSelection} />}
        {path != null && <PathBar shown={path} titleOf={(id) => graph.byId.get(id)?.title ?? ''} drawn={drawsNode} playback={playback} />}
      </div>
    </TouchLayoutContext.Provider>
  )
}

/* ---- The path between two ------------------------------------------------------- */

type PathBarProps = {
  shown: PathShown
  /** A node's name, from the graph, for the ends while the path loads. */
  titleOf: (id: number) => string
  /** Whether the map draws a node: a path through one it doesn't is no
   * path on the map, as the desktop's pill says. */
  drawn: (node: { id: number; type: string }) => boolean
  playback: Pick<Playback, 'playTracks' | 'queueBusy'>
}

function PathBar({ shown, titleOf, drawn, playback }: PathBarProps) {
  const [playing, setPlaying] = useState(false)
  const ready = shown.status === 'ready' ? shown.path : null
  const from = ready ? ready.nodes[0]!.title : titleOf(shown.from)
  const to = ready ? ready.nodes[ready.nodes.length - 1]!.title : titleOf(shown.to)
  const hidden = ready ? hiddenStops(ready, (id) => drawn(ready.nodes.find((n) => n.id === id) ?? { id, type: '' })) : []
  const onMap = ready != null && hidden.length === 0
  const status =
    shown.status === 'loading'
      ? 'finding the way…'
      : shown.status === 'failed'
        ? "couldn't find the way"
        : shown.status === 'none' || !onMap
          ? 'no path on the map'
          : plural(ready!.links.length, 'link')
  return (
    <div role="group" aria-label="Path between two" className={FRAME}>
      <div className="flex items-center gap-[12px]">
        <Icon name="branch" size={22} className="shrink-0 text-[var(--color-accent)]" />
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="flex min-w-0 items-center gap-[4px]" aria-label={`From ${from} to ${to}`}>
            <span className={`${NAME} max-w-[60%] shrink-0`}>{from}</span>
            <Icon name="chevron-right" size={12} className="shrink-0 text-[var(--color-ink-3)]" />
            <span className={NAME}>{to}</span>
          </span>
          <span role="status" className={MONO}>
            {status}
          </span>
        </div>
        <IconButton icon="cancel" label="Clear the path" size={44} iconSize={22} tone="ink-2" tooltip={false} onClick={clearPath} />
      </div>
      <div className="mt-[12px] flex min-h-[44px] items-center gap-[8px]">
        {hidden.length > 0 ? (
          <p className="text-secondary [text-wrap:pretty] text-[var(--color-ink-2)]">{hiddenWords(hidden)}</p>
        ) : shown.status === 'none' ? (
          <p className="truncate text-secondary text-[var(--color-ink-2)]">
            No path between {from} and {to}
          </p>
        ) : (
          <Button
            variant="primary"
            size="sheet"
            icon="play"
            disabled={!onMap || playback.queueBusy || playing}
            onClick={() => {
              if (!ready) return
              setPlaying(true)
              void playPath(ready, playback).finally(() => setPlaying(false))
            }}
          >
            play the path
          </Button>
        )}
      </div>
    </div>
  )
}

/* ---- Selecting several ---------------------------------------------------------- */

type SelectionBarProps = {
  ids: readonly number[]
  playback: Pick<Playback, 'playTracks' | 'queueTracks' | 'status' | 'queueBusy'>
  /** The close: the selection goes, and so does "Select several". */
  onClose: () => void
}

function SelectionBar({ ids, playback, onClose }: SelectionBarProps) {
  const index = useGraphIndex()
  const toast = useToast()
  const summary = summarise(index, ids)
  const none = summary.tracks.length === 0
  const source = { kind: 'selection', count: ids.length } as const
  const titled = (tracks: number[]) => tracks.map((id) => ({ id, title: index.titleOf(id) }))
  const [picking, setPicking] = useState(false)
  const [ordered, setOrdered] = useState<number[] | null>(null)
  const addRef = useRef<HTMLButtonElement>(null)
  const more = useMenu()
  const { ref: moreRef, ...moreTrigger } = more.triggerProps

  const play = async () => {
    const tracks = await selectionTracks(index, ids)
    if (tracks.length > 0) void playback.playTracks(titled(tracks), 0, source)
  }
  // With nothing playing, adding starts it, as adding to the queue always
  // has, and the queue is the selection's.
  const queue = async (where: 'next' | 'end') => {
    const tracks = await selectionTracks(index, ids)
    if (tracks.length === 0) return
    if (playback.status.currentRecordingNodeId == null) {
      void playback.playTracks(titled(tracks), 0, source)
      toast.show({ title: 'now playing', description: `${ids.length} selected · ${plural(tracks.length, 'track')}` })
      return
    }
    const outcome = await playback.queueTracks(titled(tracks), where).catch(() => null)
    toast.show(
      outcome == null || outcome.count === 0
        ? { title: "couldn't queue", description: "The selection's files couldn't be found." }
        : {
            title: where === 'next' ? 'playing next' : 'added to the queue',
            description: `${ids.length} selected · ${plural(outcome.count, 'track')}`,
          },
    )
  }
  const openPicker = () => {
    if (picking) return setPicking(false)
    setOrdered(null)
    setPicking(true)
    void selectionTracks(index, ids).then(setOrdered)
  }

  return (
    <div role="group" aria-label="Selection" className={FRAME}>
      <div className="flex items-center gap-[12px]">
        <Icon name="square-drag" size={22} className="shrink-0 text-[var(--color-accent)]" />
        <div className="flex min-w-0 flex-1 flex-col">
          {ids.length === 0 ? (
            <>
              <span className={NAME}>Select several</span>
              <span className="truncate text-secondary text-[var(--color-ink-2)]">Tap dots, or draw around them</span>
            </>
          ) : (
            <>
              <span className={NAME}>{ids.length} selected</span>
              <span className={MONO}>{summaryLine(summary)}</span>
            </>
          )}
        </div>
        <IconButton icon="cancel" label="Clear the selection" size={44} iconSize={22} tone="ink-2" tooltip={false} onClick={onClose} />
      </div>
      <div className="mt-[12px] flex min-h-[44px] items-center gap-[8px]">
        <Button variant="primary" size="sheet" icon="play" onClick={() => void play()} disabled={playback.queueBusy || none}>
          play
        </Button>
        <Button variant="secondary" size="sheet" onClick={() => void queue('end')} disabled={none}>
          add to queue
        </Button>
        <span className="ml-auto flex">
          <IconButton
            ref={addRef}
            icon="add"
            label="Add the selection to a playlist"
            size={44}
            iconSize={22}
            tone="ink-2"
            tooltip={false}
            active={picking}
            disabled={none}
            onClick={openPicker}
          />
          <button
            type="button"
            ref={moreRef}
            {...moreTrigger}
            aria-label="More"
            disabled={none}
            className={`grid size-[44px] shrink-0 place-items-center rounded-[14px] disabled:opacity-40 ${
              more.open ? 'bg-[var(--color-wash-2)] text-[var(--color-ink)]' : 'text-[var(--color-ink-2)]'
            }`}
          >
            <Icon name="more" size={22} />
          </button>
        </span>
        <Popover
          label="Add to playlist"
          anchorRef={addRef}
          open={picking}
          onOpenChange={setPicking}
          placement="top"
          align="end"
          className="w-[min(280px,calc(100vw-32px))] p-[8px]"
        >
          {(close) =>
            ordered == null ? (
              <p className="text-[length:var(--text-secondary)] text-[var(--color-ink-3)]">loading…</p>
            ) : (
              <PlaylistPicker nodeIds={ordered} onDone={close} sheet />
            )
          }
        </Popover>
        {more.open && (
          <Menu
            menu={more}
            label="Selection"
            items={[{ label: 'play next', onSelect: () => void queue('next') }]}
            size="sheet"
            placement="top"
            align="end"
          />
        )}
      </div>
    </div>
  )
}
