import { useEffect, type ReactNode } from 'react'
import { CoverArt } from '../ui/CoverArt'
import { Icon, type IconName } from '../ui/Icon'
import { IconButton } from '../ui/IconButton'
import { Skeleton } from '../ui/Skeleton'
import { plural } from '../ui/format'
import { useToast } from '../ui/toastContext'
import { useGraph } from '../canvas/graphContext'
import { addToSelection, clearSelection } from '../canvas/lasso'
import { useMapModes } from '../canvas/mapModes'
import { canPlayOutward, outwardFailure, startOutward } from '../canvas/outward'
import { cancelPathPick, clearPath, getPathPick, startPathPick, usePathPick } from '../canvas/pathBetween'
import { queueAndSay, queuedWords } from '../panels/musicActions'
import { useNodeDetails, type NodeDetailsData } from '../panels/nodeDetailsData'
import type { usePlayback } from '../playback/usePlayback'
import { CardFrame } from './NodeCardSheet'

/* A node held on the phone's map (Legato v4, #644; PhoneMapTools): its map
 * actions, where its card goes. A 44px cover with the title over "album ·
 * Bob Dylan · 1975", then 52px rows, each a 22px glyph, the action, and a
 * hint at the right:
 *
 *   - Play outward from here (#640, outward.ts's startOutward): a station
 *     from this node, replacing the queue.
 *   - Path from here to… ("tap another"): the rows give way to the hint
 *     "Tap another node", and the next tap on the map draws the path
 *     (pathBetween.ts's pick, which the map's tap answers); the path's bar
 *     then sits where this was (MapBars.tsx).
 *   - Select several: this node is selected, and taps toggle nodes and a
 *     one-finger drag lassos until the selection's bar is closed (lasso.ts,
 *     the map's "selecting" mode).
 *   - Play next ("10 tracks" for anything that's more than one).
 *   - Details: the node's page.
 *
 * Only one of the path and the selection shows at a time on a phone, so
 * each clears the other. Like the card, this is an entry on the map tab's
 * stack, so back closes it (and gives up a path's pick) and a tap on
 * another node opens that one's card instead. */

type Playback = ReturnType<typeof usePlayback>

type MapToolsProps = {
  nodeId: number
  /** Its bottom edge, from the bottom of the screen. */
  bottom: string
  playback: Playback
  onHeight: (height: number) => void
  onClose: () => void
  onDetails: () => void
}

/** "album · Bob Dylan · 1975": the kind, who it's by, and when. A
 * credit's is its roles, "producer · player", or "credit" (#668). */
function subtitle(data: NodeDetailsData): string {
  if (data.node.type === 'credit') return data.kindLine
  const [kind, ...rest] = data.kindLine.split(' · ')
  return [kind, data.artistName, ...rest].filter(Boolean).join(' · ')
}

/** The tracks "Play next" queues: a track's one, an album's list, an
 * artist's or a person's credited tracks. */
function tracksOf(data: NodeDetailsData, graph: ReturnType<typeof useGraph>): { id: number; title: string }[] {
  const { node } = data
  if (node.type === 'recording') return [{ id: node.id, title: node.title }]
  if (node.type === 'release' || node.type === 'credit') return (data.tracklist ?? []).map((t) => ({ id: t.id, title: t.title }))
  return data.credits.tracks.map((id) => ({ id, title: graph.byId.get(id)?.title ?? '' }))
}

export function MapTools({ nodeId, bottom, playback, onHeight, onClose, onDetails }: MapToolsProps) {
  const data = useNodeDetails(nodeId, playback)
  const graph = useGraph()
  const toast = useToast()
  const node = data?.node ?? null
  const tracks = data ? tracksOf(data, graph) : []
  const modes = useMapModes()
  const picking = usePathPick() === nodeId
  // Back, or a tap on the empty map, closes this while it waits for the
  // path's other end: the pick goes with it. A tap that picks clears the
  // pick first (showPath), so it isn't given up.
  useEffect(
    () => () => {
      if (getPathPick() === nodeId) cancelPathPick()
    },
    [nodeId],
  )
  const outward = () => {
    onClose()
    void startOutward(nodeId).then((started) => {
      if (!started && node) toast.show(outwardFailure(node.title))
    })
  }
  const pathFrom = () => {
    // A phone shows the path or the selection, not both.
    clearSelection()
    if (modes.mode.selecting) modes.setMode({ ...modes.mode, selecting: false })
    startPathPick(nodeId)
  }
  const selectSeveral = () => {
    clearPath()
    if (!modes.mode.selecting) modes.setMode({ ...modes.mode, selecting: true })
    addToSelection([nodeId])
    onClose()
  }

  const playNext = () => {
    if (!data || !node) return
    onClose()
    if (node.type === 'recording' || node.type === 'release') {
      void queueAndSay(
        { kind: node.type === 'release' ? 'album' : 'track', id: node.id, title: node.title },
        'next',
        playback.queueTracks,
        toast,
      )
      return
    }
    // An artist's or a person's tracks go in as an album's do, and say so.
    void playback
      .queueTracks(tracks, 'next')
      .catch(() => null)
      .then((outcome) => toast.show(queuedWords({ kind: 'album', id: node.id, title: node.title }, outcome ?? null)))
  }

  return (
    <CardFrame
      label={node ? `${node.title}: map actions` : 'Map actions'}
      bottom={bottom}
      onHeight={onHeight}
      className="px-[12px] pt-[12px] pb-[4px]"
    >
      <div className="flex items-center gap-[12px] pb-[8px]">
        {data == null || node == null ? (
          <div aria-busy="true" aria-label="Loading" className="flex min-w-0 flex-1 items-center gap-[12px]">
            <Skeleton className="size-[44px] shrink-0 rounded-[var(--radius-art-sm)]" />
            <div className="flex flex-1 flex-col gap-[6px]">
              <Skeleton className="h-[16px] w-[60%] rounded-[6px]" />
              <Skeleton tone="faint" className="h-[12px] w-[45%] rounded-[6px]" />
            </div>
          </div>
        ) : (
          <>
            {/* A credit and a record label have no cover (#668, #679). */}
            {node.type !== 'credit' && node.type !== 'label' && (
              <CoverArt
                nodeId={node.type === 'recording' && data.albumId != null ? data.albumId : node.id}
                size="thumb"
                radius={node.type === 'artist' ? 'round' : 'sm'}
                alt=""
                className="size-[44px] shrink-0"
              />
            )}
            <div className="flex min-w-0 flex-1 flex-col">
              <span title={node.title} className="truncate text-[16px] leading-[22px] font-medium text-[var(--color-ink)]">
                {node.title}
              </span>
              <span className="truncate text-secondary text-[var(--color-ink-2)]">{subtitle(data)}</span>
            </div>
          </>
        )}
        <IconButton icon="cancel" label="Close" size={44} iconSize={22} tone="ink-2" tooltip={false} onClick={onClose} />
      </div>
      {picking ? (
        <div role="status" className="flex min-h-[52px] items-center gap-[12px] border-t border-[var(--color-line)] px-[4px]">
          <Icon name="branch" size={22} className="shrink-0 text-[var(--color-accent)]" />
          <span className="min-w-0 flex-1 text-[16px] leading-[22px] text-[var(--color-ink)]">Tap another node</span>
          <button
            type="button"
            onClick={cancelPathPick}
            className="flex min-h-[44px] shrink-0 items-center text-[15px] font-medium text-[var(--color-ink-2)]"
          >
            cancel
          </button>
        </div>
      ) : (
        <ul className="flex flex-col divide-y divide-[var(--color-line)]">
          <ToolRow icon="pulse" disabled={data == null || !canPlayOutward(node) || playback.queueBusy} onClick={outward}>
            Play outward from here
          </ToolRow>
          <ToolRow icon="branch" disabled={data == null} hint="tap another" onClick={pathFrom}>
            Path from here to…
          </ToolRow>
          <ToolRow icon="square-drag" disabled={data == null} onClick={selectSeveral}>
            Select several
          </ToolRow>
          <ToolRow
            icon="directions"
            disabled={data == null || tracks.length === 0 || playback.queueBusy}
            hint={tracks.length > 1 ? plural(tracks.length, 'track') : null}
            onClick={playNext}
          >
            Play next
          </ToolRow>
          <ToolRow icon="chevron-right" onClick={onDetails}>
            Details
          </ToolRow>
        </ul>
      )}
    </CardFrame>
  )
}

/* 52px: the glyph, the action, its hint. */
function ToolRow({
  icon,
  hint,
  disabled,
  onClick,
  children,
}: {
  icon: IconName
  hint?: string | null
  disabled?: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <li>
      <button
        type="button"
        onClick={onClick}
        disabled={disabled}
        className="flex min-h-[52px] w-full items-center gap-[12px] px-[4px] text-left disabled:opacity-40"
      >
        <Icon name={icon} size={22} className="shrink-0 text-[var(--color-ink-2)]" />
        <span className="min-w-0 flex-1 truncate text-[16px] leading-[22px] text-[var(--color-ink)]">{children}</span>
        {hint && <span className="shrink-0 text-secondary text-[var(--color-ink-2)]">{hint}</span>}
      </button>
    </li>
  )
}
