import { API_BASE as API } from '../config/serverHost'
import type { MenuAction } from '../ui/useMenu'
import { plural } from '../ui/format'
import { useToast, type ToastApi, type ToastInput } from '../ui/toastContext'
import type { QueueOutcome, QueuePlace, TrackToPlay, usePlayback } from '../playback/usePlayback'
import { PlaylistPicker } from './AddToPlaylistButton'

/* What a row's menu offers for a track or an album (#588), on the desktop
 * and the phone alike: play next, add to queue, add to playlist. This list
 * is the one place those items are named, so the next thing a row can do
 * (copying a MusicBrainz ID, deleting) is a line added here, and every
 * track list, album grid and phone menu has it.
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

/** The items, in order. `sheet` draws the playlist picker the phone's size. */
export function useMusicActions(target: MusicTarget, queueTracks: QueueTracks, { sheet = false }: { sheet?: boolean } = {}): MenuAction[] {
  const toast = useToast()
  const addition = target.kind === 'album' ? { albumId: target.id } : { nodeId: target.id }
  return [
    { label: 'play next', onSelect: () => void queueAndSay(target, 'next', queueTracks, toast) },
    { label: 'add to queue', onSelect: () => void queueAndSay(target, 'end', queueTracks, toast) },
    { label: 'add to playlist', view: (close) => <PlaylistPicker {...addition} onDone={close} sheet={sheet} /> },
  ]
}
