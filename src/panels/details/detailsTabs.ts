import type { DetailsTabV4 } from '../../shell/panels'

/* Which tabs a node has in the details panel (DESIGN.md, "Legato v4" › One
 * details panel). The playing track leads with up next; any other track
 * with its lyrics. "overview" and "metadata" are gone: their stats and the
 * tag editor are details, and the connection chips are credits. A person's
 * "works with" comes with its own brief (W04). */

export const TAB_LABEL: Record<DetailsTabV4, string> = {
  next: 'up next',
  lyrics: 'lyrics',
  tracks: 'tracks',
  albums: 'albums',
  credits: 'credits',
  works: 'works with',
  details: 'details',
}

export function tabsFor(type: string, playing: boolean): DetailsTabV4[] {
  switch (type) {
    case 'recording':
      return playing ? ['next', 'lyrics', 'credits', 'details'] : ['lyrics', 'credits', 'details']
    case 'release':
      return ['tracks', 'credits', 'details']
    case 'artist':
      return ['albums', 'tracks', 'credits', 'details']
    case 'credit':
      return ['tracks', 'details']
    default:
      return ['credits', 'details']
  }
}

/** The tab a visit shows: the one chosen there, if this node has it, or
 * else the node's first. */
export function resolveTab(tabs: readonly DetailsTabV4[], chosen: DetailsTabV4 | null): DetailsTabV4 {
  return chosen != null && tabs.includes(chosen) ? chosen : tabs[0]
}
