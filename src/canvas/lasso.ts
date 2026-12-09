import { useEffect, useRef, useSyncExternalStore } from 'react'
import { API_BASE as API } from '../config/serverHost'
import { registerCommands } from '../search/commands'
import { formatClock, plural } from '../ui/format'
import { typingInField } from './mapModes'
import { onPhoneLayout, tracksOf, type GraphIndex } from './outward'

/* Selecting several on the map (Legato v4, #640): the lasso's geometry and
 * what a shift-click means. DESIGN.md, "Legato v4" › Selecting several.
 *
 * Shift-drag on the empty map draws a lasso, a closed outline following
 * the pointer; everything inside it when the pointer lifts joins the
 * selection. Shift-click adds a node or takes it out, except in one case:
 * with exactly one node selected the ordinary way (its card or its details
 * showing) and nothing selected by lasso, shift-click on another is "path
 * between two". The toolbar's "Select several" makes a plain drag lasso and
 * a plain click toggle, for a trackpad or a finger. All of it is plain
 * functions, so the phone's hold menu (W11) can select the same way. */

export type LassoPoint = { x: number; y: number }

/** A new point joins the outline only this far from the last, so a slow
 * drag doesn't pile up thousands of points. */
export const LASSO_STEP_PX = 3

/** The outline with the pointer's new place on it, or the same outline when
 * the pointer hasn't moved far enough. */
export function extendLasso(points: readonly LassoPoint[], next: LassoPoint, step = LASSO_STEP_PX): LassoPoint[] {
  const last = points[points.length - 1]
  if (last && Math.hypot(next.x - last.x, next.y - last.y) < step) return points as LassoPoint[]
  return [...points, next]
}

/** Whether a point is inside the closed outline, by the even-odd rule: an
 * outline that crosses itself leaves the loop it made out, as a hand-drawn
 * loop does. Fewer than three points enclose nothing. */
export function insideLasso(point: LassoPoint, polygon: readonly LassoPoint[]): boolean {
  if (polygon.length < 3) return false
  let inside = false
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i]!
    const b = polygon[j]!
    if (a.y > point.y !== b.y > point.y && point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x) inside = !inside
  }
  return inside
}

/** The nodes whose dots are inside the outline, of those drawn: their
 * centres, as the map drew them last. */
export function nodesInLasso<T extends LassoPoint & { hidden?: boolean }>(polygon: readonly LassoPoint[], nodes: readonly T[]): T[] {
  if (polygon.length < 3) return []
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const p of polygon) {
    minX = Math.min(minX, p.x)
    minY = Math.min(minY, p.y)
    maxX = Math.max(maxX, p.x)
    maxY = Math.max(maxY, p.y)
  }
  return nodes.filter((n) => !n.hidden && n.x >= minX && n.x <= maxX && n.y >= minY && n.y <= maxY && insideLasso(n, polygon))
}

/** The outline as an SVG path, closed. */
export function lassoPath(points: readonly LassoPoint[]): string {
  if (points.length === 0) return ''
  return `M${points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join('L')}Z`
}

/* ---- Clicks -------------------------------------------------------------------- */

/** What a click on a node does, given the modifier and what's selected. */
export type NodeClick = { kind: 'select' } | { kind: 'toggle' } | { kind: 'path'; from: number; to: number }

/** A click on a node. A plain click selects it, as it always has, unless
 * "Select several" is on, when it toggles it. Shift toggles it, except that
 * with one node selected the ordinary way and none by lasso, shift-click on
 * another asks for the path between the two. */
export function nodeClick(
  clicked: number,
  { shift, selecting, selected, several }: { shift: boolean; selecting: boolean; selected: number | null; several: number },
): NodeClick {
  if (!shift) return selecting ? { kind: 'toggle' } : { kind: 'select' }
  if (several === 0 && selected != null && selected !== clicked) return { kind: 'path', from: selected, to: clicked }
  return { kind: 'toggle' }
}

/** A selection with one node added or taken out, in the order they were
 * picked. */
export function toggled(selection: readonly number[], id: number): number[] {
  return selection.includes(id) ? selection.filter((x) => x !== id) : [...selection, id]
}

/** A selection with more nodes, each once, in the order they were picked. */
export function added(selection: readonly number[], ids: readonly number[]): number[] {
  const have = new Set(selection)
  return [...selection, ...ids.filter((id) => !have.has(id) && have.add(id))]
}

/* ---- The selection ------------------------------------------------------------- */

/* Several nodes picked on the map, in the order they were picked. One
 * store for the page: the map rings them, the bar acts on them, and the
 * phone's hold menu (W11) can add to them. A multi-selection opens neither
 * the node card nor the details panel, so it's kept apart from the one
 * selected node App.tsx holds. */

let selection: readonly number[] = []
const listeners = new Set<() => void>()

export function getSelection(): readonly number[] {
  return selection
}

export function setSelection(ids: readonly number[]): void {
  if (ids.length === selection.length && ids.every((id, i) => id === selection[i])) return
  selection = ids
  for (const listener of listeners) listener()
}

export const toggleSelected = (id: number) => setSelection(toggled(selection, id))
export const addToSelection = (ids: readonly number[]) => setSelection(added(selection, ids))
export const clearSelection = () => setSelection([])

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The selection, kept current. */
export function useSelection(): readonly number[] {
  return useSyncExternalStore(subscribe, getSelection, getSelection)
}

/* ---- What it adds up to ----------------------------------------------------------- */

export type SelectionSummary = {
  /** How many nodes are selected. */
  count: number
  artists: number
  albums: number
  people: number
  /** The tracks they stand for, each once: an album counts as its tracks,
   * an artist as theirs, a person as the ones they're credited on. */
  tracks: number[]
  durationMs: number
}

export function summarise(index: GraphIndex, ids: readonly number[]): SelectionSummary {
  const summary: SelectionSummary = { count: ids.length, artists: 0, albums: 0, people: 0, tracks: [], durationMs: 0 }
  const tracks = new Set<number>()
  for (const id of ids) {
    const type = index.typeOf.get(id)
    if (type === 'artist') summary.artists++
    else if (type === 'release') summary.albums++
    else if (type === 'credit') summary.people++
    for (const t of tracksOf(index, id)) tracks.add(t)
  }
  summary.tracks = [...tracks]
  for (const t of tracks) summary.durationMs += index.durationOf(t)
  return summary
}

/** The bar's mono line: "2 albums · 19 tracks · 1:32:40". */
export function summaryLine(summary: SelectionSummary): string {
  return [
    summary.artists > 0 ? plural(summary.artists, 'artist') : null,
    summary.albums > 0 ? plural(summary.albums, 'album') : null,
    summary.people > 0 ? plural(summary.people, 'person', 'people') : null,
    plural(summary.tracks.length, 'track'),
    formatClock(summary.durationMs),
  ]
    .filter(Boolean)
    .join(' · ')
}

/** The tracks to play or queue, in order: each node in the order it was
 * picked, an album in its own disc and track order (its tracklist), an
 * artist's and a person's as the library lists them, each track once. */
export async function selectionTracks(
  index: GraphIndex,
  ids: readonly number[],
  tracklist: (albumId: number) => Promise<number[]> = fetchTracklist,
): Promise<number[]> {
  const lists = await Promise.all(
    ids.map((id) => (index.typeOf.get(id) === 'release' ? tracklist(id).catch(() => tracksOf(index, id)) : tracksOf(index, id))),
  )
  return [...new Set(lists.flat())]
}

const tracklists = new Map<number, Promise<number[]>>()

/** An album's tracks in its order, asked for once per album a session. */
function fetchTracklist(albumId: number): Promise<number[]> {
  let list = tracklists.get(albumId)
  if (!list) {
    list = fetch(`${API}/nodes/${albumId}/tracklist`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`tracklist ${r.status}`))))
      .then((rows: { id: number }[]) => rows.map((t) => t.id))
    list.catch(() => tracklists.delete(albumId))
    tracklists.set(albumId, list)
  }
  return list
}

/* ---- On the map ----------------------------------------------------------------- */

/** Selected nodes' rings: 1.5px accent, 3px out from the dot. Nothing dims. */
export const SELECTION_RING_OUT = 3
export const SELECTION_RING_WIDTH = 1.5

export function drawSelectionRings(
  ctx: CanvasRenderingContext2D,
  dots: readonly (LassoPoint & { radius: number })[],
  accent: string,
): void {
  if (dots.length === 0) return
  ctx.save()
  ctx.strokeStyle = accent
  ctx.lineWidth = SELECTION_RING_WIDTH
  ctx.beginPath()
  for (const dot of dots) {
    const r = dot.radius + SELECTION_RING_OUT
    ctx.moveTo(dot.x + r, dot.y)
    ctx.arc(dot.x, dot.y, r, 0, Math.PI * 2)
  }
  ctx.stroke()
  ctx.restore()
}

/* ---- Escape ------------------------------------------------------------------- */

/** Escape for something on the map that's showing (a selection, a path,
 * "Select several"), ahead of the shell's own Escape, which closes the
 * details panel and then the selection (App.tsx). It leaves Escape alone
 * while a field has the focus, a dialog is up, or `blocked` says so (the
 * map options, which close on Escape themselves). */
export function useEscapeFirst(active: boolean, onEscape: () => void, blocked: () => boolean = () => false): void {
  const handler = useRef(onEscape)
  handler.current = onEscape
  const isBlocked = useRef(blocked)
  isBlocked.current = blocked
  useEffect(() => {
    if (!active) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      if (typingInField(document.activeElement)) return
      if (document.querySelector('[role="dialog"][aria-modal="true"], [role="alertdialog"]')) return
      if (isBlocked.current()) return
      e.preventDefault()
      handler.current()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [active])
}

/* ---- Search's command (#641) ----------------------------------------------------- */

registerCommands([
  {
    id: 'map.select',
    title: 'Select several',
    keywords: ['lasso', 'multiple', 'selection', 'pick'],
    icon: 'square-drag',
    // On the desktop's map, beside the toolbar's other three; the phone
    // selects its own way once its map tools carry it (W11).
    when: (ctx) => ctx.viewMode === 'map' && ctx.mapMode != null && ctx.actions.setMapMode != null && !onPhoneLayout(),
    state: (ctx) => (ctx.mapMode?.selecting ? 'on' : 'off'),
    run: (ctx) => {
      if (ctx.mapMode) ctx.actions.setMapMode?.({ ...ctx.mapMode, selecting: !ctx.mapMode.selecting })
    },
  },
])
