import { useSyncExternalStore } from 'react'
import type { Item } from './searchData'

/* Recent searches (Legato v4, #641): the last five results opened or played
 * from search on this device, newest first. An empty query lists them, in
 * the desktop's palette and the phone's search tab alike, so both read this
 * one store.
 *
 * Kept in localStorage, like the theme and the stream quality, because
 * what someone looked for is theirs and this device's, not the library's.
 * A result is kept as the row it was (its kind, id and title), so a
 * recent shows at once, before any search answers; whoever lists them
 * leaves out one the library no longer has. */

const STORAGE_KEY = 'legato:recent-searches'
export const RECENT_SEARCHES_LIMIT = 5

const KINDS = new Set<Item['kind']>(['artist', 'release', 'recording', 'credit', 'label', 'playlist'])

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

function isItem(value: unknown): value is Item {
  if (value == null || typeof value !== 'object') return false
  const v = value as Record<string, unknown>
  return typeof v.key === 'string' && KINDS.has(v.kind as Item['kind']) && typeof v.id === 'number' && typeof v.title === 'string'
}

function parse(raw: string | null): Item[] {
  try {
    const parsed = JSON.parse(raw ?? '[]') as unknown
    return Array.isArray(parsed) ? parsed.filter(isItem).slice(0, RECENT_SEARCHES_LIMIT) : []
  } catch {
    return []
  }
}

/* One array per stored value, so useSyncExternalStore sees the same
 * snapshot until something changes. */
let cached: { raw: string | null; items: Item[] } | null = null

/** The recent searches, newest first. */
export function readRecentSearches(): Item[] {
  const raw = storage()?.getItem(STORAGE_KEY) ?? null
  if (cached?.raw !== raw) cached = { raw, items: parse(raw) }
  return cached.items
}

const listeners = new Set<() => void>()

function write(items: Item[]) {
  try {
    if (items.length === 0) storage()?.removeItem(STORAGE_KEY)
    else storage()?.setItem(STORAGE_KEY, JSON.stringify(items))
  } catch {
    // A full or refused store keeps what it had.
  }
  for (const listener of listeners) listener()
}

/** Puts a result first, once: opening it again moves it up rather than
 * listing it twice. */
export function addRecentSearch(item: Item): void {
  const { key, kind, id, title } = item
  write([{ key, kind, id, title }, ...readRecentSearches().filter((r) => r.key !== key)].slice(0, RECENT_SEARCHES_LIMIT))
}

export function clearRecentSearches(): void {
  write([])
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  // Another window of the app on this device (a second browser tab) keeps
  // the same list.
  const onStorage = (e: StorageEvent) => {
    if (e.key === STORAGE_KEY || e.key === null) listener()
  }
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', onStorage)
  }
}

/** The recent searches, kept current. */
export function useRecentSearches(): Item[] {
  return useSyncExternalStore(subscribe, readRecentSearches, readRecentSearches)
}
