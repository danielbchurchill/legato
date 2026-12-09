import { useEffect, useState } from 'react'
import { useReconnectEpoch } from '../connect/reconnect'
import type { QueueSource } from '../playback/usePlayback'
import { lowerName, sessionName } from './historyData'
import { API } from './useNodeDetail'

/* "Playing from …": where the queue came from, in words. The desktop's up
 * next says it, and so do the phone's up next and Now playing. */

/** An album's title, a playlist's name, an artist's name, the shuffled
 * library or a replayed session ("tonight's session", #642), or null when
 * the queue came from nowhere in particular. Each reads after "Playing
 * from". An older session is named by its date, in `locale`, the device's
 * unless given. The map's three (#640) say what they are: a walk outward
 * ("Highway 61 Revisited and outward"), a path, and a selection. */
export function sourceLabel(
  source: QueueSource | null,
  albumTitle: string | null,
  playlistNames: Map<number, string>,
  now: Date = new Date(),
  locale?: string,
): string | null {
  if (source == null) return null
  if (source.kind === 'library') return 'your library, shuffled'
  if (source.kind === 'artist') return source.name
  if (source.kind === 'playlist') return playlistNames.get(source.playlistId) ?? 'a playlist'
  if (source.kind === 'session') {
    const name = sessionName(source.sessionId, now, locale)
    // "Wednesday, Dec 2" reads as a date; the rest as a time of day.
    return /^(Tonight|This |Yesterday )/.test(name) ? `${lowerName(name)}'s session` : `the session on ${name}`
  }
  if (source.kind === 'outward') return `${source.name} and outward`
  if (source.kind === 'path') return `the path from ${source.fromName} to ${source.toName}`
  if (source.kind === 'selection') return `a selection of ${source.count}`
  return albumTitle
}

/** Up next's whole line, as v4 writes it: "playing from Highway 61
 * Revisited", "replaying tonight" for a session History replayed, "outward
 * from Highway 61 Revisited" while play outward walks the map, and
 * "playing the path from … to …" (#640). Null when the queue came from
 * nowhere in particular. */
export function sourceLine(
  source: QueueSource | null,
  albumTitle: string | null,
  playlistNames: Map<number, string>,
  now: Date = new Date(),
  locale?: string,
): string | null {
  if (source?.kind === 'session') {
    const name = sessionName(source.sessionId, now, locale)
    return /^(Tonight|This |Yesterday )/.test(name) ? `replaying ${lowerName(name)}` : `replaying ${name}`
  }
  if (source?.kind === 'outward') return `outward from ${source.name}`
  if (source?.kind === 'path') return `playing the path from ${source.fromName} to ${source.toName}`
  const label = sourceLabel(source, albumTitle, playlistNames, now, locale)
  return label == null ? null : `playing from ${label}`
}

/** The playlists' names, fetched once a queue comes from one. */
export function usePlaylistName(source: QueueSource | null): Map<number, string> {
  const [names, setNames] = useState(new Map<number, string>())
  const playlistId = source?.kind === 'playlist' ? source.playlistId : null
  const reconnects = useReconnectEpoch()
  useEffect(() => {
    if (playlistId == null || names.has(playlistId)) return
    let cancelled = false
    fetch(`${API}/playlists`)
      .then((r) => r.json())
      .then((list: { id: number; name: string }[]) => {
        if (!cancelled) setNames(new Map(list.map((p) => [p.id, p.name])))
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [playlistId, names, reconnects])
  return names
}
