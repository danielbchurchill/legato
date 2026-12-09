import type { DetailsTabV4 } from '../../shell/panels'
import { creditedElsewhere, type PersonWorksData } from './personWorksData'

/* Which tabs a node has in the details panel (DESIGN.md, "Legato v4" › One
 * details panel). The playing track leads with up next; any other track
 * with its lyrics. "overview" and "metadata" are gone: their stats and the
 * tag editor are details, and the connection chips are credits.
 *
 * A person has tracks, works with and details (#637), once the server says
 * what they worked on; a server from before GET /nodes/:id/works gives them
 * the tracks and details they had. An artist credited on someone else's
 * record gains works with after their tracks, which then list everything
 * they worked on (DESIGN.md, "People"). */

export const TAB_LABEL: Record<DetailsTabV4, string> = {
  next: 'up next',
  lyrics: 'lyrics',
  tracks: 'tracks',
  albums: 'albums',
  credits: 'credits',
  works: 'works with',
  details: 'details',
}

export function tabsFor(type: string, playing: boolean, works: PersonWorksData | null = null): DetailsTabV4[] {
  switch (type) {
    case 'recording':
      return playing ? ['next', 'lyrics', 'credits', 'details'] : ['lyrics', 'credits', 'details']
    case 'release':
      return ['tracks', 'credits', 'details']
    case 'artist':
      return creditedElsewhere(works) ? ['albums', 'tracks', 'works', 'credits', 'details'] : ['albums', 'tracks', 'credits', 'details']
    case 'credit':
      return works ? ['tracks', 'works', 'details'] : ['tracks', 'details']
    default:
      return ['credits', 'details']
  }
}

/** The tab a visit shows: the one chosen there, if this node has it, or
 * else the node's first. */
export function resolveTab(tabs: readonly DetailsTabV4[], chosen: DetailsTabV4 | null): DetailsTabV4 {
  return chosen != null && tabs.includes(chosen) ? chosen : tabs[0]
}
