import { useEffect, useState } from 'react'
import type { MenuAction, MenuHandle } from '../ui/useMenu'
import { API } from '../panels/useNodeDetail'
import { MusicMenu } from '../panels/MusicMenu'
import type { QueueTracks } from '../panels/musicActions'
import type { HoldTarget } from './trackHold'

/* The menu a held row opens on the phone: the row menu every track and
 * album has (#588, panels/musicActions.tsx: play next, add to queue, add to
 * playlist) at the phone's size, in node detail's 44px rows, with add to
 * playlist turning the menu into the same playlist picker. A held track
 * also has go to album (#447). It hangs from the held row, which is washed
 * while the menu is open so it's clear what it's for.
 *
 * A track row names its album with `data-hold-album` where the list knows
 * it. Where it doesn't (a producer's tracks), the track itself is asked as
 * the menu opens. A list that is an album's own tracks has nowhere else for
 * go to album to go, so it leaves it out. */

/* The album a track is on, from the track's own edges. */
async function albumOfTrack(nodeId: number): Promise<number | null> {
  const response = await fetch(`${API}/nodes/${nodeId}`)
  if (!response.ok) return null
  const node = (await response.json()) as { edges?: { type: string; direction: string; other_id: number }[] }
  return node.edges?.find((e) => e.type === 'appears_on' && e.direction === 'out')?.other_id ?? null
}

export function TrackHoldMenu({
  held,
  menu,
  queueTracks,
  onOpenNode,
  showAlbum,
}: {
  held: HoldTarget
  menu: MenuHandle
  queueTracks: QueueTracks
  onOpenNode: (id: number) => void
  showAlbum: boolean
}) {
  const goesToAlbum = showAlbum && held.kind === 'track'
  const [albumId, setAlbumId] = useState(held.kind === 'track' ? held.albumId : null)

  useEffect(() => {
    if (!goesToAlbum || held.kind !== 'track' || held.albumId != null) return
    let cancelled = false
    albumOfTrack(held.id)
      .then((id) => !cancelled && setAlbumId(id))
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [held, goesToAlbum])

  const extra: MenuAction[] = goesToAlbum
    ? [{ label: 'go to album', disabled: albumId == null, onSelect: () => albumId != null && onOpenNode(albumId) }]
    : []

  return (
    <MusicMenu
      menu={menu}
      target={{ kind: held.kind, id: held.id, title: held.title }}
      queueTracks={queueTracks}
      extra={extra}
      size="sheet"
      placement="bottom"
      align="end"
    />
  )
}
