import { useState } from 'react'
import type { DetailsTabV4 } from '../shell/panels'
import { currentPhonePlace, popPhonePage, pushPhoneEntry, replacePhoneEntry, topPhoneEntry } from './navigation'

/* The ways into a node on the phone (#389, #643, Legato v4 #644).
 *
 * On the map, a tap on a node opens its card over the dock, and a hold its
 * map actions there (NodeCardSheet.tsx, MapTools.tsx): an entry on the map
 * tab's stack, so back closes it and a tap on another node replaces it.
 * Everywhere else, and from the card's "details", a node's details are a
 * page pushed on the tab showing, full height under the dock
 * (PhonePages.tsx). All of it goes through the history (navigation.ts), so
 * back, Android's gesture and iOS's edge swipe included, returns to
 * wherever it was opened from. */

/** Whether the map shows with nothing over it but a card, where a tap or
 * a hold on a node opens the card. */
function onTheMap(): boolean {
  const place = currentPhonePlace()
  const top = topPhoneEntry(place)
  return place.tab === 'map' && (top == null || top.kind === 'card')
}

/** Opens a node. From the map (a tap on a node: App.tsx), its card over
 * the dock, in place of a card already showing. Otherwise its details: by
 * default in place of a node's details already on top, and otherwise over
 * whatever the tab shows. With `push`, it opens over the details showing,
 * so back returns to them, as a link inside them (a track in a list, a
 * credit) does. */
export function openPhoneNode(id: number, { push = false }: { push?: boolean } = {}) {
  const top = topPhoneEntry()
  if (!push && onTheMap()) {
    if (top?.kind === 'card') replacePhoneEntry({ kind: 'card', id })
    else pushPhoneEntry({ kind: 'card', id })
    return
  }
  if (top?.kind === 'node' && !push) replacePhoneEntry({ kind: 'node', id })
  else pushPhoneEntry({ kind: 'node', id })
}

/** A hold on a node on the map: its map actions, where its card goes. */
export function holdPhoneNode(id: number) {
  if (!onTheMap()) return
  if (topPhoneEntry()?.kind === 'card') replacePhoneEntry({ kind: 'card', id, tools: true })
  else pushPhoneEntry({ kind: 'card', id, tools: true })
}

/** Goes back from the card or the node's details showing, to whatever was
 * before them. Returns false, doing nothing, when neither is on top. */
export function closePhoneNode(): boolean {
  const kind = topPhoneEntry()?.kind
  if (kind !== 'node' && kind !== 'card') return false
  popPhonePage()
  return true
}

/** Moves the details showing to a parent or a sibling in place (#644): a
 * crumb, the stepper, a byline's name. The visit is in the history, so back
 * returns to the node it left, but the page isn't pushed again: the cover
 * holds still and the words change in place, as W02's panel does. */
export function visitPhoneNodeInPlace(id: number) {
  const top = topPhoneEntry()
  if (top?.kind === 'node' && top.id === id) return
  if (top?.kind !== 'node' && !(top?.kind === 'page' && top.page === 'now-playing')) return pushPhoneEntry({ kind: 'node', id })
  pushPhoneEntry({ kind: 'node', id, inPlace: true })
}

export type PhoneNodeTab = {
  tab: DetailsTabV4 | null
  setTab: (tab: DetailsTabV4) => void
  /** Chooses another node's tab before it shows: the stepper's next track
   * starts on the tab this one is on. */
  setTabOf: (id: number, tab: DetailsTabV4) => void
}

/** A page's chosen tab, per node, kept while the page is: going back in
 * place to a node finds the tab it had. Null until one is chosen, which
 * resolves to the node's first (details/detailsTabs.ts). */
export function usePhoneNodeTab(id: number | null): PhoneNodeTab {
  const [tabs, setTabs] = useState<ReadonlyMap<number, DetailsTabV4>>(new Map())
  const setTabOf = (of: number, tab: DetailsTabV4) => setTabs((was) => (was.get(of) === tab ? was : new Map(was).set(of, tab)))
  return {
    tab: id != null ? (tabs.get(id) ?? null) : null,
    setTab: (tab) => id != null && setTabOf(id, tab),
    setTabOf,
  }
}

/* ---- The playing track's page ------------------------------------------ */

/** How far into the collapse the page is scrolled, 0 to 1: the strip fades
 * in over its own height of scrolling, ending as the tabs stick under it.
 * Under reduced motion it's all or nothing, halfway through. */
export function collapseProgress(scrollTop: number, tabsTop: number, strip: number, reduced: boolean): number {
  const start = tabsTop - strip - strip
  const p = (scrollTop - start) / strip
  if (reduced) return p >= 0.5 ? 1 : 0
  return Math.min(1, Math.max(0, p))
}
