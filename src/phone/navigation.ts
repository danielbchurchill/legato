import { useSyncExternalStore } from 'react'
import type { WorklistKind } from '../shell/panels'

/* Where the phone is (#389, Legato v4 "The phone layout", #643, #644): which
 * of the four tabs is showing, and each tab's own stack of pushed pages. A
 * page is a node's details, the playing track's page, a playlist, You,
 * Settings and its children, History, Insights, or Folders and tags; the map
 * options are an entry too, the map tab's sheet, and so is the card a tap on
 * a node opens over the dock (#644), so back closes it.
 *
 * It lives in the browser's history, so Android's back gesture, iOS's edge
 * swipe, the browser's back button and a page's own back all go back the
 * same way: pushing a page adds a history entry carrying where the phone now
 * is, and going back to an entry restores what it carries. A reload keeps
 * what was showing. The URL never changes; the entries only carry state.
 *
 * Only the tab showing has entries above its root. Switching tabs makes no
 * entry of its own: it goes back to the root entry and pushes the new tab's
 * stack in its place (selectPhoneTab), so back walks the pages of the tab
 * showing and never closes something on a tab out of sight. At a tab's root,
 * back does what it does at any web app's root, and leaves. The other tabs'
 * stacks are kept here, and written into every entry so a reload finds them. */

export type PhoneTab = 'map' | 'library' | 'search' | 'collections'

export const PHONE_TABS: readonly PhoneTab[] = ['map', 'library', 'search', 'collections']

/** Each tab's name where a page says what's under it: "Back to Library". */
export const PHONE_TAB_TITLE: Record<PhoneTab, string> = { map: 'Map', library: 'Library', search: 'Search', collections: 'Collections' }

/* Library health's lists each push as a page of their own. Account pushes
 * from You and from the row at the top of Settings (#470), the trash from its
 * row under library (#593). History, Insights and Folders and tags push from
 * You (#644). "now-playing" is the playing track's details page, which
 * follows playback and holds up next as its first tab; v2's separate up next
 * page is gone, and an entry for it read back from an older history is
 * dropped as anything unknown is. */
export type PhonePage =
  | 'you'
  | 'settings'
  | 'account'
  | 'health'
  | 'insights'
  | 'history'
  | 'folders'
  | 'trash'
  | `worklist:${WorklistKind}`
  | 'now-playing'

/** One entry on a tab's stack. A node's details reached in place (a crumb,
 * the stepper, a byline, #644) are `inPlace`: the visit is in the history,
 * so back returns, but it's drawn in the page under it rather than a page
 * of its own. A card is the map tab's: a node's card over the dock, or with
 * `tools`, its map actions (a hold). */
export type PhoneEntry =
  | { kind: 'page'; page: PhonePage }
  | { kind: 'node'; id: number; inPlace?: boolean }
  | { kind: 'card'; id: number; tools?: boolean }
  | { kind: 'favourites' }
  | { kind: 'playlist'; playlistId: number }
  | { kind: 'import' }
  | { kind: 'map-options' }

export type PhoneStacks = Readonly<Record<PhoneTab, readonly PhoneEntry[]>>

export type PhonePlace = { tab: PhoneTab; stacks: PhoneStacks }

const WORKLISTS: readonly WorklistKind[] = ['duplicates', 'missing', 'enrichment', 'tag-writes', 'gaps', 'artist-lines']
const PAGES: readonly PhonePage[] = [
  'you',
  'settings',
  'account',
  'health',
  'insights',
  'history',
  'folders',
  'trash',
  ...WORKLISTS.map((list) => `worklist:${list}` as const),
  'now-playing',
]

/** The list a worklist page shows; null for any other page. */
export function worklistOf(page: PhonePage): WorklistKind | null {
  return WORKLISTS.find((list) => page === `worklist:${list}`) ?? null
}

/** Whether two entries show the same thing. */
export function sameEntry(a: PhoneEntry | undefined, b: PhoneEntry): boolean {
  if (a == null || a.kind !== b.kind) return false
  switch (a.kind) {
    case 'page':
      return a.page === (b as typeof a).page
    case 'node':
      return a.id === (b as typeof a).id
    case 'card':
      return a.id === (b as typeof a).id && Boolean(a.tools) === Boolean((b as typeof a).tools)
    case 'playlist':
      return a.playlistId === (b as typeof a).playlistId
    default:
      return true
  }
}

const EMPTY: PhoneStacks = { map: [], library: [], search: [], collections: [] }
const START: PhonePlace = { tab: 'map', stacks: EMPTY }

/* Where it sits in history.state, beside anything else's state. */
const KEY = 'legatoPhone'

function isEntry(value: unknown): value is PhoneEntry {
  if (value == null || typeof value !== 'object') return false
  const entry = value as Record<string, unknown>
  switch (entry.kind) {
    case 'page':
      return PAGES.includes(entry.page as PhonePage)
    case 'node':
    case 'card':
      return typeof entry.id === 'number'
    case 'playlist':
      return typeof entry.playlistId === 'number'
    case 'favourites':
    case 'import':
    case 'map-options':
      return true
    default:
      return false
  }
}

/** What an entry's state carries; null when it carries nothing of the
 * phone's. Anything it doesn't know is dropped. */
function placeIn(state: unknown): PhonePlace | null {
  const value = state != null && typeof state === 'object' ? (state as Record<string, unknown>)[KEY] : null
  if (value == null || typeof value !== 'object') return null
  const { tab, stacks } = value as { tab?: unknown; stacks?: unknown }
  if (!PHONE_TABS.includes(tab as PhoneTab)) return null
  const read = (t: PhoneTab) => {
    const list = stacks != null && typeof stacks === 'object' ? (stacks as Record<string, unknown>)[t] : null
    return Array.isArray(list) ? list.filter(isEntry) : []
  }
  return {
    tab: tab as PhoneTab,
    stacks: { map: read('map'), library: read('library'), search: read('search'), collections: read('collections') },
  }
}

let place: PhonePlace = (typeof history === 'undefined' ? null : placeIn(history.state)) ?? START
/* A tab switch is on its way back to the root entry (selectPhoneTab). */
let rewinding = false
const listeners = new Set<() => void>()

function setPlace(next: PhonePlace) {
  place = next
  for (const listener of listeners) listener()
}

/* The away-from-home notice (#412) is a history entry of its own, so
 * Android's back closes it: the entry the phone was on, again, with
 * NOTICE_KEY set. Nothing else carries the key on: an entry pushed while
 * the notice's own was still current (its back not yet answered) isn't the
 * notice's. */
const NOTICE_KEY = 'legatoAwayNotice'

function currentState(): Record<string, unknown> {
  const state: unknown = history.state
  if (state == null || typeof state !== 'object') return {}
  const { [NOTICE_KEY]: _notice, ...rest } = state as Record<string, unknown>
  return rest
}

/** Whether the current history entry is the notice's. */
export function onNoticeEntry(): boolean {
  const state: unknown = typeof history === 'undefined' ? null : history.state
  return state != null && typeof state === 'object' && (state as Record<string, unknown>)[NOTICE_KEY] === true
}

/** Opens the notice's entry over wherever the phone is. */
export function pushNoticeEntry() {
  if (onNoticeEntry()) return
  history.pushState({ ...currentState(), [NOTICE_KEY]: true }, '')
}

/** Leaves the notice's entry, as back would, when it's the current one. */
export function leaveNoticeEntry() {
  if (onNoticeEntry()) history.back()
}

/** After a reload, the entry the notice was open on is just where the
 * phone was: the notice doesn't come back with it. */
export function forgetNoticeEntry() {
  if (onNoticeEntry()) history.replaceState(currentState(), '')
}

function write(next: PhonePlace, replace: boolean) {
  const state = { ...currentState(), [KEY]: next }
  if (replace) history.replaceState(state, '')
  else history.pushState(state, '')
}

/* The history the tab showing needs: its root entry, rewritten, and one
 * entry per page on its stack, each carrying the stack up to it. */
function rebuild() {
  const { tab, stacks } = place
  const stack = stacks[tab]
  for (let i = 0; i <= stack.length; i++) write({ tab, stacks: { ...stacks, [tab]: stack.slice(0, i) } }, i === 0)
}

function onPopState(event: PopStateEvent) {
  if (rewinding) {
    rewinding = false
    rebuild()
    return
  }
  const entry = placeIn(event.state)
  // An entry with nothing of the phone's is the tab's root. Other tabs keep
  // what's in memory: an entry's copy of them can be older.
  const tab = entry?.tab ?? place.tab
  setPlace({ tab, stacks: { ...place.stacks, [tab]: entry?.stacks[tab] ?? [] } })
}

/* Goes somewhere new on the tab showing: a new history entry, or this one
 * rewritten. While a tab switch is under way the history waits for it, and
 * gets written whole once it lands. */
function go(stack: readonly PhoneEntry[], replace = false) {
  const next = { ...place, stacks: { ...place.stacks, [place.tab]: stack } }
  setPlace(next)
  if (!rewinding) write(next, replace)
}

function stackNow(): readonly PhoneEntry[] {
  return place.stacks[place.tab]
}

/** Opens an entry over whatever the tab shows. The one already on top
 * isn't pushed again, so a double tap doesn't need two backs. */
export function pushPhoneEntry(entry: PhoneEntry) {
  const stack = stackNow()
  if (sameEntry(stack[stack.length - 1], entry)) return
  go([...stack, entry])
}

/** Shows an entry in place of the one on top, so back skips it. With
 * nothing pushed, it pushes. */
export function replacePhoneEntry(entry: PhoneEntry) {
  const stack = stackNow()
  if (stack.length === 0) return pushPhoneEntry(entry)
  if (sameEntry(stack[stack.length - 1], entry)) return
  go([...stack.slice(0, -1), entry], true)
}

/** Opens a page over whatever the tab shows. */
export function pushPhonePage(page: PhonePage) {
  pushPhoneEntry({ kind: 'page', page })
}

/** Closes the top page, as the system's back would. Nothing to close does
 * nothing, rather than leaving the app. */
export function popPhonePage() {
  if (stackNow().length === 0 || rewinding) return
  history.back()
}

/** Closes the top page, then runs `then` once the history is back where it
 * was. Something that goes somewhere new as a page closes, such as Now
 * playing's go to album opening the album's details, has to wait: a back is
 * answered later, so an entry pushed straight away would be the one it
 * leaves. With no page open, `then` runs now. */
export function popPhonePageThen(then: () => void) {
  if (stackNow().length === 0 || rewinding) return then()
  // After onPopState, which subscribe added first, so `place` is current.
  window.addEventListener('popstate', () => then(), { once: true })
  history.back()
}

/** Closes every page on the tab, back to its root, as that many backs
 * would. */
export function closePhonePages() {
  const depth = stackNow().length
  if (depth === 0 || rewinding) return
  history.go(-depth)
}

/** Shows a tab, with its stack as it was left. With `clear`, its stack is
 * closed on the way, so the tab's root shows: "Show on the map" shows the
 * map. The history above the root entry becomes the new tab's (above). */
export function selectPhoneTab(tab: PhoneTab, { clear = false }: { clear?: boolean } = {}) {
  if (tab === place.tab && (!clear || stackNow().length === 0)) return
  const depth = stackNow().length
  setPlace({ tab, stacks: clear ? { ...place.stacks, [tab]: [] } : place.stacks })
  // A rewind under way writes the history for wherever the phone is once
  // it lands.
  if (rewinding) return
  if (depth === 0) return rebuild()
  rewinding = true
  history.go(-depth)
}

/** Where the phone is now, read outside React. */
export function currentPhonePlace(): PhonePlace {
  return place
}

/** The entry on top of the tab showing, if any. */
export function topPhoneEntry(at: PhonePlace = place): PhoneEntry | null {
  const stack = at.stacks[at.tab]
  return stack[stack.length - 1] ?? null
}

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0) {
    window.addEventListener('popstate', onPopState)
    // Nothing listened while no phone shell was mounted: the history may
    // have moved. An entry that carries nothing of the phone's is a first
    // visit, the map with nothing pushed, and is marked so, so a back to it
    // later finds the tab.
    rewinding = false
    const found = placeIn(history.state)
    place = found ?? START
    if (!found) write(place, true)
  }
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) window.removeEventListener('popstate', onPopState)
  }
}

/** Whether an entry is drawn by the page under it: a node visited in place
 * over a node's details or the playing track's page. */
function drawnBelow(stack: readonly PhoneEntry[], index: number): boolean {
  const entry = stack[index]
  if (entry?.kind !== 'node' || !entry.inPlace || index === 0) return false
  const below = stack[index - 1]!
  return below.kind === 'node' || (below.kind === 'page' && below.page === 'now-playing')
}

/** The pages a stack draws: each entry that isn't drawn by the one under
 * it, with the entry it shows, the top of its run of in-place visits. */
export function pagesOf(stack: readonly PhoneEntry[]): { base: number; top: number }[] {
  const pages: { base: number; top: number }[] = []
  stack.forEach((_, index) => {
    if (drawnBelow(stack, index)) pages[pages.length - 1]!.top = index
    else pages.push({ base: index, top: index })
  })
  return pages
}

/** The tab showing and every tab's stack, bottom first. */
export function usePhonePlace(): PhonePlace {
  return useSyncExternalStore(subscribe, () => place)
}
