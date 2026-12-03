import { useRef, useState, type ReactNode } from 'react'
import { useMenu } from '../ui/useMenu'
import type { usePlayback } from '../playback/usePlayback'
import { TrackHoldMenu } from './TrackHoldMenu'
import { heldTarget, holdAttributes, useTrackHold, type HoldTarget } from './trackHold'

type TrackHoldMenuOptions = {
  playback: ReturnType<typeof usePlayback>
  onOpenNode: (id: number) => void
  /** The album the list belongs to, when it's an album's own tracks. */
  ownAlbumId?: number | null
}

/** The data attributes a holdable track row carries: its track, its album
 * where the list knows it, and its title. */
export function holdRowProps(nodeId: number, albumId: number | null | undefined, title: string): Record<string, string> {
  return holdAttributes({ kind: 'track', id: nodeId, albumId: albumId ?? null, title })
}

/** The same, for an album (#588). */
export function holdAlbumProps(albumId: number, title: string): Record<string, string> {
  return holdAttributes({ kind: 'album', id: albumId, title })
}

/** Wires a phone list for holds (#447, #588): put `holdRef` on the list,
 * `holdRowProps` or `holdAlbumProps` on each row, and render `menu`
 * anywhere beside it. The held row carries `data-held` while its menu is
 * open. */
export function useTrackHoldMenu({ playback, onOpenNode, ownAlbumId = null }: TrackHoldMenuOptions): {
  holdRef: (list: HTMLElement | null) => (() => void) | undefined
  menu: ReactNode
} {
  const [held, setHeld] = useState<HoldTarget | null>(null)
  const heldRow = useRef<HTMLElement | null>(null)
  const menu = useMenu({
    onClose: () => {
      heldRow.current?.removeAttribute('data-held')
      setHeld(null)
    },
  })
  const holdRef = useTrackHold((row) => {
    heldRow.current?.removeAttribute('data-held')
    row.setAttribute('data-held', '')
    heldRow.current = row
    setHeld(heldTarget(row))
    // A touch has nothing to give the focus back to; the menu takes it
    // itself, with no item highlighted, as a pointer's menu does.
    menu.openAt(row, { focus: 'menu', returnTo: null })
  })
  const node =
    held == null ? null : (
      <TrackHoldMenu
        key={`${held.kind}:${held.id}`}
        held={held}
        menu={menu}
        queueTracks={playback.queueTracks}
        onOpenNode={onOpenNode}
        showAlbum={ownAlbumId == null}
      />
    )
  return { holdRef, menu: node }
}
