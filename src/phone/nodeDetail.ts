import { useState } from 'react'
import type { DetailsTab } from '../shell/panels'
import type { usePlayback } from '../playback/usePlayback'
import { useNodeDetails, type NodeDetailsData } from '../panels/nodeDetailsData'
import { popPhonePage, pushPhoneEntry, replacePhoneEntry, topPhoneEntry } from './navigation'

type Playback = ReturnType<typeof usePlayback>

/* The one way into a node's details on the phone (#389, #643): a tap on the
 * map, a search result, a library item, or a link inside another node's
 * details. The details are a page pushed on the tab showing, full height
 * under the dock (PhonePages.tsx). It goes through the history
 * (navigation.ts), so back, Android's gesture and iOS's edge swipe included,
 * returns to wherever it was opened from. */

/** Opens a node's details. By default it takes the place of a node's
 * details already on top, and otherwise opens over whatever the tab shows.
 * With `push`, it opens over the details showing, so back returns to them,
 * as a link inside them (its album, its artist, a credit) does. */
export function openPhoneNode(id: number, { push = false }: { push?: boolean } = {}) {
  if (topPhoneEntry()?.kind === 'node' && !push) replacePhoneEntry({ kind: 'node', id })
  else pushPhoneEntry({ kind: 'node', id })
}

/** Goes back from the node's details showing, to whatever was before them.
 * Returns false, doing nothing, when no node's details are on top. */
export function closePhoneNode(): boolean {
  if (topPhoneEntry()?.kind !== 'node') return false
  popPhonePage()
  return true
}

export type PhoneNodeState = {
  id: number | null
  details: NodeDetailsData | null
  tab: DetailsTab
  setTab: (tab: DetailsTab) => void
}

/** The node on a page, and its tab, which starts at overview for each new
 * node. Asks for nothing while there's no node. */
export function usePhoneNode(id: number | null, playback: Playback): PhoneNodeState {
  const details = useNodeDetails(id, playback)
  const [tab, setTab] = useState<DetailsTab>('overview')
  const [tabFor, setTabFor] = useState(id)
  if (tabFor !== id) {
    setTabFor(id)
    setTab('overview')
  }
  return { id, details, tab, setTab }
}
