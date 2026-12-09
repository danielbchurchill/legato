import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { Button } from '../ui/Button'
import { CoverArt } from '../ui/CoverArt'
import { Icon } from '../ui/Icon'
import { IconButton } from '../ui/IconButton'
import { Skeleton } from '../ui/Skeleton'
import { TouchLayoutContext } from '../ui/touchLayout'
import { FavouriteButton } from '../panels/details/FavouriteButton'
import { useNodeDetails, type NodeDetailsData } from '../panels/nodeDetailsData'
import type { usePlayback } from '../playback/usePlayback'
import { AddToPlaylist } from './PhoneNode'

/* A tap on a node on the phone's map (Legato v4, #644; PhoneMapCard): a
 * card over the dock rather than a page. 8px in from the sides and 8px
 * above the dock, glass, 22px corners, 12px in: a 64px cover, the kind
 * line, the title (17/22 500) and the artist, and close in a 44px target;
 * under them "play" at the sheet's size, favourite and add to playlist, and
 * "details ›" at the right, which pushes the node's page.
 *
 * It's an entry on the map tab's stack (navigation.ts), so back closes it,
 * a tap on another node replaces it and a tap on the empty map closes it
 * (nodeDetail.ts). The shell centres the node in the map left above it
 * (CanvasHandle.centreNodeAbove), from the height it reports. */

type Playback = ReturnType<typeof usePlayback>

/** The card's distance above the dock. */
export const CARD_GAP = 8

type CardFrameProps = {
  label: string
  /** Its bottom edge, from the bottom of the screen. */
  bottom: string
  onHeight: (height: number) => void
  children: ReactNode
  className?: string
}

/** The glass both the card and the map actions sit in, reporting its
 * height as it changes. */
export function CardFrame({ label, bottom, onHeight, children, className = 'p-[12px]' }: CardFrameProps) {
  const ref = useRef<HTMLElement>(null)
  const onHeightRef = useRef(onHeight)
  onHeightRef.current = onHeight
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    onHeightRef.current(el.offsetHeight)
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => onHeightRef.current(el.offsetHeight))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  return (
    <TouchLayoutContext.Provider value={true}>
      <section
        ref={ref}
        role="dialog"
        aria-label={label}
        data-map-card
        className={`glass absolute inset-x-[8px] z-[25] rounded-[22px] ${className}`}
        style={{ bottom, boxShadow: 'var(--shadow-sm)' }}
      >
        {children}
      </section>
    </TouchLayoutContext.Provider>
  )
}

/** "album · 1975"; a person is a person. */
function cardKindLine(data: NodeDetailsData): string {
  return data.node.type === 'credit' ? 'person' : data.kindLine
}

type NodeCardSheetProps = {
  nodeId: number
  bottom: string
  playback: Playback
  onHeight: (height: number) => void
  onClose: () => void
  /** "details ›": the node's page. */
  onDetails: () => void
}

export function NodeCardSheet({ nodeId, bottom, playback, onHeight, onClose, onDetails }: NodeCardSheetProps) {
  const data = useNodeDetails(nodeId, playback)
  const node = data?.node ?? null
  return (
    <CardFrame label={node?.title ?? 'Node'} bottom={bottom} onHeight={onHeight}>
      <div className="flex items-center gap-[12px]">
        {data == null ? (
          <CardSkeleton />
        ) : (
          <>
            {node!.type !== 'credit' && (
              <CoverArt
                nodeId={node!.type === 'recording' && data.albumId != null ? data.albumId : node!.id}
                size="thumb"
                radius={node!.type === 'artist' ? 'round' : 'art'}
                alt={`Cover art for ${node!.title}`}
                className="size-[64px] shrink-0"
              />
            )}
            <div className="flex min-h-[64px] min-w-0 flex-1 flex-col justify-center">
              <span className="truncate text-small text-[var(--color-ink-2)]">{cardKindLine(data)}</span>
              <span title={node!.title} className="truncate text-[17px] leading-[22px] font-medium text-[var(--color-ink)]">
                {node!.title}
              </span>
              {data.artistName && <span className="truncate text-secondary text-[var(--color-ink-2)]">{data.artistName}</span>}
            </div>
          </>
        )}
        <IconButton icon="cancel" label="Close" size={44} iconSize={22} tone="ink-2" tooltip={false} onClick={onClose} />
      </div>
      <div className="mt-[12px] flex items-center gap-[8px]">
        {data != null && <CardActions data={data} playback={playback} />}
        <button
          type="button"
          onClick={onDetails}
          className="ml-auto flex min-h-[44px] shrink-0 items-center gap-[4px] text-[15px] leading-[20px] font-medium text-[var(--color-ink-2)]"
        >
          details
          <Icon name="chevron-right" size={16} />
        </button>
      </div>
    </CardFrame>
  )
}

function CardActions({ data, playback }: { data: NodeDetailsData; playback: Playback }) {
  const { node } = data
  // A person plays the tracks they're credited on.
  const credited = node.type === 'credit' ? (data.tracklist ?? []) : null
  const canPlay = credited ? credited.length > 0 : data.canPlay
  const play = credited ? () => void playback.playTracks(credited, 0) : data.play
  return (
    <>
      {canPlay ? (
        <Button variant="primary" size="sheet" icon="play" onClick={play} disabled={playback.queueBusy}>
          play
        </Button>
      ) : (
        <span aria-hidden="true" className="h-[44px]" />
      )}
      <FavouriteButton node={node} sheet />
      {(node.type === 'recording' || node.type === 'release') && (
        <AddToPlaylist addition={node.type === 'release' ? { albumId: node.id } : { nodeId: node.id }} />
      )}
    </>
  )
}

/* The card's shape while the node loads, as tall as the card it becomes,
 * so the map centres the node once. */
function CardSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading" className="flex min-w-0 flex-1 items-center gap-[12px]">
      <Skeleton className="size-[64px] shrink-0 rounded-[var(--radius-art)]" />
      <div className="flex flex-1 flex-col gap-[6px]">
        <Skeleton tone="faint" className="h-[12px] w-[40%] rounded-[6px]" />
        <Skeleton className="h-[16px] w-[70%] rounded-[6px]" />
        <Skeleton tone="faint" className="h-[12px] w-[50%] rounded-[6px]" />
      </div>
    </div>
  )
}
