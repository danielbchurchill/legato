import { useEffect, useSyncExternalStore } from 'react'
import { registerCommands } from '../search/commands'
import type { MapMode } from '../shell/panels'
import { followAfter } from './followAlong'

/* The map's modes (Legato v4, #639): follow along, the queue as a route and
 * the listening trail, and the mini-map's switch. DESIGN.md, "Legato v4" ›
 * Follow along, The queue as a route, The listening trail, The mini-map.
 *
 * Everything here is the device's, kept in localStorage beside the theme and
 * the panel widths, so a laptop and a phone signed in to one library can
 * want different things. One store for the whole page: App.tsx holds the
 * MapMode it hands the map and search's commands, and the toolbar, the
 * details panel's up next, History and Settings read and set the same one.
 * Another tab's change arrives through the storage event.
 *
 * What's stored:
 *  - legato.followAlong: "follow along when playback starts". It sets what
 *    a new session starts in (following, or off); the live state, which a
 *    hand on the camera pauses, is never stored.
 *  - legato.queueRoute: the route, off unless stored "on".
 *  - legato.listeningTrail: the trail's scope while it shows, nothing when
 *    it doesn't.
 *  - legato.miniMap: "show the mini-map", on unless stored "off".
 *
 * A default is stored as nothing, so someone who never changes anything
 * has no keys. The phone's map tools, Settings and History read this store
 * too, once the phone's follow-up to #644 wires them. */

export const FOLLOW_ALONG_KEY = 'legato.followAlong'
export const QUEUE_ROUTE_KEY = 'legato.queueRoute'
export const LISTENING_TRAIL_KEY = 'legato.listeningTrail'
export const MINI_MAP_KEY = 'legato.miniMap'

export type TrailScope = NonNullable<MapMode['trail']>
export const TRAIL_SCOPES: readonly TrailScope[] = ['session', 'today', 'week']

/** What's kept per device. */
export type MapModePrefs = {
  /** "Follow along when playback starts". */
  followAlong: boolean
  /** "Show the mini-map". */
  miniMap: boolean
}

export type MapModesState = { mode: MapMode; prefs: MapModePrefs }

function defaultStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

function read(storage: Storage | null, key: string): string | null {
  try {
    return storage?.getItem(key) ?? null
  } catch {
    return null
  }
}

function write(storage: Storage | null, key: string, value: string | null): void {
  if (!storage) return
  try {
    if (value == null) storage.removeItem(key)
    else storage.setItem(key, value)
  } catch {
    // Full or refused: the choice still holds for this session.
  }
}

function readTrail(storage: Storage | null): MapMode['trail'] {
  const raw = read(storage, LISTENING_TRAIL_KEY)
  return TRAIL_SCOPES.includes(raw as TrailScope) ? (raw as TrailScope) : null
}

/** What the device has stored, anything unreadable taken as the default. */
export function readMapModes(storage: Storage | null = defaultStorage()): MapModesState {
  const prefs = { followAlong: read(storage, FOLLOW_ALONG_KEY) !== 'off', miniMap: read(storage, MINI_MAP_KEY) !== 'off' }
  return {
    prefs,
    mode: {
      follow: prefs.followAlong ? 'following' : 'off',
      route: read(storage, QUEUE_ROUTE_KEY) === 'on',
      trail: readTrail(storage),
      selecting: false,
    },
  }
}

/** Stores what a state says, defaults as nothing. The follow state and
 * "selecting" are the session's alone. */
export function writeMapModes(state: MapModesState, storage: Storage | null = defaultStorage()): void {
  write(storage, FOLLOW_ALONG_KEY, state.prefs.followAlong ? null : 'off')
  write(storage, MINI_MAP_KEY, state.prefs.miniMap ? null : 'off')
  write(storage, QUEUE_ROUTE_KEY, state.mode.route ? 'on' : null)
  write(storage, LISTENING_TRAIL_KEY, state.mode.trail)
}

/* ---- The store ---------------------------------------------------------------- */

let current: MapModesState = readMapModes()
const listeners = new Set<() => void>()

function notify(): void {
  for (const listener of listeners) listener()
}

function commit(next: MapModesState): void {
  if (next.mode === current.mode && next.prefs === current.prefs) return
  current = next
  writeMapModes(current)
  notify()
}

export function getMapModes(): MapModesState {
  return current
}

/** The map's mode as the toolbar, a key or a command leaves it. */
export function setMapMode(mode: MapMode): void {
  const was = current.mode
  if (was.follow === mode.follow && was.route === mode.route && was.trail === mode.trail && was.selecting === mode.selecting) return
  commit({ ...current, mode })
}

/** Settings' "follow along when playback starts". Moving it also moves
 * what's happening now: on starts following, off stops. */
export function setFollowAlongAtStart(on: boolean): void {
  if (on === current.prefs.followAlong) return
  commit({ mode: { ...current.mode, follow: on ? 'following' : 'off' }, prefs: { ...current.prefs, followAlong: on } })
}

/** Settings' "show the mini-map". */
export function setMiniMapShown(on: boolean): void {
  if (on === current.prefs.miniMap) return
  commit({ ...current, prefs: { ...current.prefs, miniMap: on } })
}

/** Another tab's change, as the storage event brings it: what's stored
 * moves here, and the follow state only when its setting moved. */
function onStorage(e: StorageEvent): void {
  if (e.key != null && ![FOLLOW_ALONG_KEY, QUEUE_ROUTE_KEY, LISTENING_TRAIL_KEY, MINI_MAP_KEY].includes(e.key)) return
  const stored = readMapModes()
  const follow = stored.prefs.followAlong === current.prefs.followAlong ? current.mode.follow : stored.mode.follow
  current = { prefs: stored.prefs, mode: { ...current.mode, follow, route: stored.mode.route, trail: stored.mode.trail } }
  notify()
}

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0 && typeof window !== 'undefined') window.addEventListener('storage', onStorage)
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0 && typeof window !== 'undefined') window.removeEventListener('storage', onStorage)
  }
}

/** For specs: forget the session and read the device again. */
export function resetMapModesForTest(storage: Storage | null = defaultStorage()): void {
  current = readMapModes(storage)
  notify()
}

export type MapModes = MapModesState & {
  setMode: (mode: MapMode) => void
  setFollowAlongAtStart: (on: boolean) => void
  setMiniMap: (on: boolean) => void
}

/** The map's modes, kept current as anything changes them. */
export function useMapModes(): MapModes {
  const state = useSyncExternalStore(subscribe, getMapModes, getMapModes)
  return { ...state, setMode: setMapMode, setFollowAlongAtStart, setMiniMap: setMiniMapShown }
}

/* ---- What the toolbar, the keys and the commands do ------------------------------------ */

/** Follow along's button, F and its command: off starts following, paused
 * resumes, following stops. */
export function toggleFollow(mode: MapMode): MapMode {
  return { ...mode, follow: followAfter(mode.follow, 'toggle') }
}

export function toggleRoute(mode: MapMode): MapMode {
  return { ...mode, route: !mode.route }
}

/** The trail comes back showing this session, and goes. */
export function toggleTrail(mode: MapMode): MapMode {
  return { ...mode, trail: mode.trail == null ? 'session' : null }
}

/** A key that toggles a mode, as the toolbar's tooltips name them. */
export const MODE_KEYS = { f: toggleFollow, r: toggleRoute, t: toggleTrail } as const

/** Whether a key press belongs to a field, so a letter typed into one
 * isn't taken for a command. A focused button doesn't count: F with the
 * toolbar's own button focused still follows along. */
export function typingInField(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null
  if (!el || typeof el.tagName !== 'string') return false
  return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable === true
}

/** F, R and T on the map, when no field has the focus, no modifier is
 * held and no modal dialog is up. */
export function useMapModeKeys(mode: MapMode, setMode: (mode: MapMode) => void, enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return
      const toggle = MODE_KEYS[e.key.toLowerCase() as keyof typeof MODE_KEYS]
      if (!toggle) return
      if (typingInField(document.activeElement) || typingInField(e.target)) return
      if (document.querySelector('[role="dialog"][aria-modal="true"], [role="alertdialog"]')) return
      e.preventDefault()
      setMode(toggle(mode))
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [mode, setMode, enabled])
}

/* ---- Commands in search (#641) ------------------------------------------------------- */

/* Each is the toolbar's button, as a command. They show on the map, and
 * only where the map has its modes: the desktop's, until the phone's tools
 * arrive (the phone's follow-up to #644) and its search context carries them
 * too. */
const onTheMap = (ctx: { viewMode: string; mapMode?: MapMode; actions: { setMapMode?: unknown } }) =>
  ctx.viewMode === 'map' && ctx.mapMode != null && ctx.actions.setMapMode != null

registerCommands([
  {
    id: 'map.follow',
    title: 'Follow along',
    keywords: ['camera', 'playing', 'track'],
    icon: 'location',
    shortcut: 'F',
    when: onTheMap,
    // Paused reads "off": running it then follows again.
    state: (ctx) => (ctx.mapMode?.follow === 'following' ? 'on' : 'off'),
    run: (ctx) => {
      if (ctx.mapMode) ctx.actions.setMapMode?.(toggleFollow(ctx.mapMode))
    },
  },
  {
    id: 'map.route',
    title: 'Show the queue as a route',
    keywords: ['up next', 'queue', 'route'],
    icon: 'directions',
    shortcut: 'R',
    when: onTheMap,
    state: (ctx) => (ctx.mapMode?.route ? 'on' : 'off'),
    run: (ctx) => {
      if (ctx.mapMode) ctx.actions.setMapMode?.(toggleRoute(ctx.mapMode))
    },
  },
  {
    id: 'map.trail',
    title: 'Show the listening trail',
    keywords: ['history', 'played', 'trail'],
    icon: 'history',
    shortcut: 'T',
    when: onTheMap,
    state: (ctx) => (ctx.mapMode?.trail != null ? 'on' : 'off'),
    run: (ctx) => {
      if (ctx.mapMode) ctx.actions.setMapMode?.(toggleTrail(ctx.mapMode))
    },
  },
])
