import { useEffect, useRef, useSyncExternalStore } from 'react'
import { DEFAULT_PANEL_WIDTHS, PANEL_LIMITS, panelDragMax, panelOpen, type PanelSide, type PanelWidths, type ShellLayout } from './layout'

/* The side panels' widths (#634, DESIGN.md "Legato v4" › Panels): what each
 * panel was last dragged to, kept per device in localStorage as the theme
 * and the stream quality are, since a laptop and a wide monitor want
 * different answers from the same account. layout.ts turns these into the
 * widths the panels draw at, which a narrow window can hold below them
 * without ever changing what's stored here.
 *
 * One store for the whole page, so App.tsx (the layout), the grips (the
 * drag) and Settings (the rows and "reset widths") see the same numbers,
 * and another tab's change arrives through the storage event. */

export const PANEL_WIDTHS_KEY = 'legato.panelWidths'

function defaultStorage(): Storage | null {
  return typeof localStorage === 'undefined' ? null : localStorage
}

/** A width inside its panel's limits, in whole pixels, or the default for
 * anything that isn't a number. */
export function clampPanelWidth(side: PanelSide, value: unknown): number {
  const { min, max } = PANEL_LIMITS[side]
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_PANEL_WIDTHS[side]
  return Math.min(max, Math.max(min, Math.round(value)))
}

export function clampPanelWidths(widths: { left?: unknown; right?: unknown }): PanelWidths {
  return { left: clampPanelWidth('left', widths.left), right: clampPanelWidth('right', widths.right) }
}

/** What's stored, clamped to the limits. Anything unreadable, wholly or
 * for one side, is that side's default. */
export function readPanelWidths(storage: Storage | null = defaultStorage()): PanelWidths {
  let raw: string | null = null
  try {
    raw = storage?.getItem(PANEL_WIDTHS_KEY) ?? null
  } catch {
    // Storage that refuses to be read (a locked-down browser) is no storage.
  }
  if (raw == null) return { ...DEFAULT_PANEL_WIDTHS }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { ...DEFAULT_PANEL_WIDTHS }
  }
  if (parsed == null || typeof parsed !== 'object' || Array.isArray(parsed)) return { ...DEFAULT_PANEL_WIDTHS }
  return clampPanelWidths(parsed as { left?: unknown; right?: unknown })
}

function sameWidths(a: PanelWidths, b: PanelWidths): boolean {
  return a.left === b.left && a.right === b.right
}

/** Stores the widths, only when that changes what's stored. The defaults
 * are stored as nothing, so someone who never drags, or reset, has no key
 * and follows the defaults wherever they go. True when it wrote. */
export function writePanelWidths(widths: PanelWidths, storage: Storage | null = defaultStorage()): boolean {
  if (!storage) return false
  const value = sameWidths(widths, DEFAULT_PANEL_WIDTHS) ? null : JSON.stringify({ left: widths.left, right: widths.right })
  try {
    if (storage.getItem(PANEL_WIDTHS_KEY) === value) return false
    if (value == null) storage.removeItem(PANEL_WIDTHS_KEY)
    else storage.setItem(PANEL_WIDTHS_KEY, value)
    return true
  } catch {
    // Full or refused: the widths still hold for this session.
    return false
  }
}

/** The stored widths after one panel's grip sets it to `width`. The other
 * panel, when it's open, is stored at the width it's drawn at: if a narrow
 * window was holding it under its stored width, room this drag frees
 * would otherwise let it grow back while the drag goes on, and the panel
 * being dragged couldn't then be dragged back. So what's seen is what's
 * stored, and nothing jumps on release. A window resize alone never does
 * this. */
export function resizedWidths(side: PanelSide, width: number, stored: PanelWidths, layout: ShellLayout): PanelWidths {
  const other: PanelSide = side === 'left' ? 'right' : 'left'
  const drawnOther = other === 'left' ? layout.leftPanelWidth : layout.rightPanelWidth
  return clampPanelWidths({
    [side]: width,
    [other]: panelOpen(other, layout) ? Math.min(stored[other], drawnOther) : stored[other],
  } as PanelWidths)
}

let current: PanelWidths = readPanelWidths()
// What was last kept: a drag changes `current` as it goes, and only its
// release is kept.
let kept: PanelWidths = current
// Bumped each time a change is kept (a drag let go, a key, a reset): what
// the map waits for before it moves (useAfterPanelResize).
let commits = 0
const listeners = new Set<() => void>()

function notify() {
  for (const listener of listeners) listener()
}

/** Changes the widths everywhere at once. `live` is a drag under way: the
 * layout follows it, but nothing is stored, and nothing waiting on a
 * finished resize hears of it, until the drag lets go. A change that ends
 * where it started is no change. */
export function setPanelWidths(next: PanelWidths, { live = false }: { live?: boolean } = {}): void {
  const clamped = clampPanelWidths(next)
  const changed = !sameWidths(clamped, current)
  if (changed) current = clamped
  if (!live && !sameWidths(current, kept)) {
    kept = current
    writePanelWidths(current)
    commits++
    notify()
    return
  }
  if (changed) notify()
}

/** Reads storage again: another tab's change, or a spec's. */
export function reloadPanelWidths(storage: Storage | null = defaultStorage()): void {
  const next = readPanelWidths(storage)
  if (sameWidths(next, current) && sameWidths(next, kept)) return
  current = next
  kept = next
  notify()
}

export function resetPanelWidths(): void {
  setPanelWidths(DEFAULT_PANEL_WIDTHS)
}

export function panelWidthsSnapshot(): PanelWidths {
  return current
}

function onStorage(event: StorageEvent) {
  if (event.key === PANEL_WIDTHS_KEY || event.key === null) reloadPanelWidths()
}

export function subscribePanelWidths(listener: () => void): () => void {
  if (listeners.size === 0 && typeof window !== 'undefined') window.addEventListener('storage', onStorage)
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0 && typeof window !== 'undefined') window.removeEventListener('storage', onStorage)
  }
}

/** The stored widths: what the layout starts from and Settings shows. */
export function usePanelWidths(): PanelWidths {
  return useSyncExternalStore(subscribePanelWidths, panelWidthsSnapshot)
}

/** Runs `callback` after each finished resize (a drag let go, a key, a
 * reset), once the layout it made has rendered: it runs as an effect of the
 * component that calls it, so the map below it already reads the new
 * layout. */
export function useAfterPanelResize(callback: () => void): void {
  const count = useSyncExternalStore(subscribePanelWidths, () => commits)
  const callbackRef = useRef(callback)
  callbackRef.current = callback
  const seen = useRef(count)
  useEffect(() => {
    if (count === seen.current) return
    seen.current = count
    callbackRef.current()
  }, [count])
}

/** What a panel's grip needs: its drawn width, the limits a drag stays
 * inside now, and what a drag, a key or a reset does. */
export function usePanelGrip(side: PanelSide, layout: ShellLayout) {
  const stored = usePanelWidths()
  const width = side === 'left' ? layout.leftPanelWidth : layout.rightPanelWidth
  return {
    width,
    min: PANEL_LIMITS[side].min,
    max: Math.max(width, panelDragMax(side, layout)),
    defaultWidth: PANEL_LIMITS[side].default,
    onResize: (next: number, { live }: { live: boolean }) => setPanelWidths(resizedWidths(side, next, stored, layout), { live }),
  }
}
