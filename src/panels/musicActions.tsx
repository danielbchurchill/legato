import { useEffect, useState } from 'react'
import { useAccount } from '../auth/accountContext'
import { API_BASE as API } from '../config/serverHost'
import type { MenuAction } from '../ui/useMenu'
import { copyText } from '../ui/clipboard'
import { plural } from '../ui/format'
import { useToast, type ToastApi, type ToastInput } from '../ui/toastContext'
import type { QueueOutcome, QueuePlace, TrackToPlay, usePlayback } from '../playback/usePlayback'
import { PlaylistPicker } from './AddToPlaylistButton'
import { requestDelete } from './trashApi'

/* What a row's menu offers for a track or an album (#588), on the desktop
 * and the phone alike: play next, add to queue, add to playlist, and copy
 * MusicBrainz ID (#589) where it has one, and delete (#593) for the
 * server's owner. This list is the one place those items are named, so the
 * next thing a row can do is a line added here, and every track list,
 * album grid and phone menu has it.
 *
 * An album goes in whole, in its tracklist's order, the disc and track
 * order playing it uses. Each choice says what it did in a toast. */

export type MusicTarget = { kind: 'track' | 'album'; id: number; title: string }

/** The queue's one entry point the menu needs: stable across renders, so a
 * memoised row (the library's virtualised table) can take it as a prop. */
export type QueueTracks = ReturnType<typeof usePlayback>['queueTracks']

/** The tracks a target stands for, in order. */
export async function targetTracks(target: MusicTarget): Promise<TrackToPlay[]> {
  if (target.kind === 'track') return [{ id: target.id, title: target.title }]
  const response = await fetch(`${API}/nodes/${target.id}/tracklist`)
  if (!response.ok) throw new Error(`tracklist ${response.status}`)
  return ((await response.json()) as { id: number; title: string | null }[]).map((t) => ({ id: t.id, title: t.title ?? '' }))
}

/** The toast for a queueing: what happened, then what it happened to. A
 * null outcome is a request that didn't get an answer. */
export function queuedWords(target: MusicTarget, outcome: QueueOutcome | null): ToastInput {
  if (outcome == null) return { title: "couldn't queue", description: `${target.title}: couldn't reach Legato's server.` }
  if (outcome.count === 0) {
    return {
      title: "couldn't queue",
      description:
        target.kind === 'album' ? `None of ${target.title}'s files could be found.` : `${target.title}'s file couldn't be found.`,
    }
  }
  const title = outcome.placed === 'playing' ? 'now playing' : outcome.placed === 'next' ? 'playing next' : 'added to the queue'
  return { title, description: target.kind === 'album' ? `${target.title} · ${plural(outcome.count, 'track')}` : target.title }
}

/** Queues a track or an album, then says so. With nothing playing it
 * starts instead, as ⌘↵ in search always has. */
export async function queueAndSay(
  target: MusicTarget,
  where: QueuePlace,
  queueTracks: QueueTracks,
  toast: Pick<ToastApi, 'show'>,
): Promise<QueueOutcome | null> {
  let outcome: QueueOutcome | null
  try {
    outcome = await queueTracks(await targetTracks(target), where)
  } catch {
    outcome = null
  }
  toast.show(queuedWords(target, outcome))
  return outcome
}

/** The MusicBrainz ID the details panel's metadata tab shows for a node
 * (GET /nodes/:id/metadata, server/src/nodeMetadata.ts): a track's
 * recording ID, an album's release ID, an artist's artist ID. An album
 * MusicBrainz only matched to a release group has none: that ID names
 * every edition at once, and a tagger's album ID field means the one
 * release, so it's never offered in its place. */
export async function fetchMbid(nodeId: number): Promise<string | null> {
  const response = await fetch(`${API}/nodes/${nodeId}/metadata`)
  if (!response.ok) return null
  const metadata = (await response.json()) as { mbid?: { value?: string } | null } | null
  return metadata?.mbid?.value || null
}

/** A node's MusicBrainz ID, once it's known; null before and without one. */
function useMbid(nodeId: number): string | null {
  const [mbid, setMbid] = useState<{ nodeId: number; value: string | null } | null>(null)
  useEffect(() => {
    let cancelled = false
    fetchMbid(nodeId)
      .then((value) => !cancelled && setMbid({ nodeId, value }))
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [nodeId])
  return mbid?.nodeId === nodeId ? mbid.value : null
}

/** The toast for a copy: the ID itself, in mono as an ID always is, so
 * what's on the clipboard can be read before it's pasted. */
export function copiedWords(mbid: string, copied: boolean): ToastInput {
  return copied
    ? { title: 'MusicBrainz ID copied', description: <span className="mono">{mbid}</span> }
    : { title: "couldn't copy", description: 'Select the ID in the metadata tab of its details, and copy it from there.' }
}

/** Copies a MusicBrainz ID, then says so (#589). Called from the tap or
 * click itself: the copy has to run inside it (ui/clipboard.ts). */
export async function copyMbidAndSay(mbid: string, toast: Pick<ToastApi, 'show'>): Promise<boolean> {
  const copied = await copyText(mbid)
  toast.show(copiedWords(mbid, copied))
  return copied
}

/** The items, in order, with a place's own (`extra`: the phone's go to
 * album, edit tags, change cover) after the shared three. `sheet` draws
 * the playlist picker the phone's size. Delete comes after them, for the
 * owner only, since only the owner may (the server refuses anyone else);
 * it asks first (DeleteMusic.tsx). Copy MusicBrainz ID comes last, once the
 * ID has come, so arriving it moves no item under a finger or the pointer;
 * it's left out for a track or an album without one. */
export function useMusicActions(
  target: MusicTarget,
  queueTracks: QueueTracks,
  { sheet = false, extra = [] }: { sheet?: boolean; extra?: MenuAction[] } = {},
): MenuAction[] {
  const toast = useToast()
  const owner = useAccount()?.role === 'owner'
  const mbid = useMbid(target.id)
  const addition = target.kind === 'album' ? { albumId: target.id } : { nodeId: target.id }
  return [
    { label: 'play next', onSelect: () => void queueAndSay(target, 'next', queueTracks, toast) },
    { label: 'add to queue', onSelect: () => void queueAndSay(target, 'end', queueTracks, toast) },
    { label: 'add to playlist', view: (close) => <PlaylistPicker {...addition} onDone={close} sheet={sheet} /> },
    ...extra,
    ...(owner ? [{ label: 'delete', onSelect: () => requestDelete(target) }] : []),
    ...(mbid ? [{ label: 'copy MusicBrainz ID', onSelect: () => void copyMbidAndSay(mbid, toast) }] : []),
  ]
}
