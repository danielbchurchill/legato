import type { IconName } from '../ui/Icon'

/* What the two side panels can show.
 *
 * v2 folds the seven shipped rail destinations into three: Collections
 * (favourites, playlists, playlist import), Library health (the database
 * inspector, tag manager and maintenance worklists) and Settings. Map
 * settings moved to the map's own toolbar. A sub-page — one playlist, the
 * import flow, one worklist — still belongs to its rail item, which stays
 * highlighted while it's open. */

export type WorklistKind = 'duplicates' | 'missing' | 'enrichment' | 'tag-writes' | 'gaps' | 'artist-lines'

export type LeftView =
  | { kind: 'collections' }
  | { kind: 'playlist'; playlistId: number }
  | { kind: 'import' }
  | { kind: 'health' }
  | { kind: 'worklist'; list: WorklistKind }
  | { kind: 'history' }
  | { kind: 'insights' }
  | { kind: 'settings' }
  | { kind: 'account' }

export type RailItem = 'collections' | 'history' | 'health' | 'insights' | 'settings' | 'account'

export const RAIL_ITEMS: { id: RailItem; icon: IconName; label: string }[] = [
  { id: 'collections', icon: 'list', label: 'Collections' },
  // #642: the sessions you've listened to, and what you play most.
  { id: 'history', icon: 'history', label: 'History' },
  { id: 'health', icon: 'database', label: 'Library health' },
  // #468: how the library connects, under Library health.
  { id: 'insights', icon: 'lightbulb', label: 'Insights' },
]

export const SETTINGS_ITEM = { id: 'settings', icon: 'settings', label: 'Settings' } as const satisfies {
  id: RailItem
  icon: IconName
  label: string
}

/* The avatar at the rail's foot (#470): the user's picture, not an icon. */
export const ACCOUNT_ITEM = { id: 'account', label: 'Account' } as const satisfies { id: RailItem; label: string }

/** The rail item a view belongs to, so a sub-page keeps its parent lit. */
export function railOwner(view: LeftView | null): RailItem | null {
  if (view == null) return null
  switch (view.kind) {
    case 'collections':
    case 'playlist':
    case 'import':
      return 'collections'
    case 'history':
      return 'history'
    case 'health':
    case 'worklist':
      return 'health'
    case 'insights':
      return 'insights'
    case 'settings':
      return 'settings'
    case 'account':
      return 'account'
  }
}

export type RightView = 'queue' | 'details'
export type NowPlayingTab = 'next' | 'lyrics' | 'details'
export type DetailsTab = 'overview' | 'tracks' | 'credits' | 'metadata'

/* Legato v4 (#633): the types the v4 briefs share, agreed up front so they
 * can be built side by side. Nothing reads them yet. The three v2 types
 * above stay until the one details panel (W02) replaces them; v4's tab type
 * is DetailsTabV4 until then, because DetailsTab is still v2's.
 *
 * RailItem gained 'history' with History's own rail item (#642). */

/** What the one right panel shows: the playing track, following playback,
 * or a node it's pinned to while the music moves on. */
export type DetailsFocus = { kind: 'playing' } | { kind: 'node'; id: number }

/** The details panel's tabs. Which of them a node has depends on what it is
 * (DESIGN.md, "Legato v4" › One details panel). */
export type DetailsTabV4 = 'next' | 'lyrics' | 'tracks' | 'albums' | 'credits' | 'works' | 'details'

/** What the map is doing besides being looked at: following the playing
 * track, drawing the queue as a route and the listening trail, and whether
 * a plain drag lassos. */
export type MapMode = {
  follow: 'off' | 'following' | 'paused'
  route: boolean
  trail: null | 'session' | 'today' | 'week'
  selecting: boolean
}
