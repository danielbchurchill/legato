import { useContext, useMemo, useRef, useSyncExternalStore } from 'react'
import { API_BASE as API } from '../config/serverHost'
import { useWsEvent } from '../hooks/useWs'
import { GraphDataContext } from './graphContext'

/* A node you placed (Legato v4, #638). Dropping a node after a drag places
 * it: the map's physics holds it where it was dropped, the line-clearance
 * force leaves it alone in both directions, and a line that crosses it
 * passes behind it with a gap. A pin shows beside it while it's hovered or
 * selected. "release placement" gives one back to the layout, and "Tidy
 * map" gives them all back and settles the map once.
 *
 * The server keeps the flag with the node's saved spot (GET /nodes, PUT
 * /layout/settled). The graph is fetched now and then, so what this session
 * has done since (a drop, a release, a tidy, from here or another device)
 * is kept here and laid over the graph's flags. */

type Flagged = { id: number; placed?: number | boolean | null }

/** What the server said: a 1 (SQLite's true), or true. */
export function isPlacedNode(node: Flagged): boolean {
  return node.placed === true || node.placed === 1
}

// This session's word on a node, newer than the graph's.
const overrides = new Map<number, boolean>()
// Counts tidies, so the map knows to settle all of it once, not only
// around the nodes let go. The device that asked doesn't count its own
// tidy twice when the broadcast comes back.
let tidies = 0
let ownTidiesInFlight = 0
let version = 0
const listeners = new Set<() => void>()

function changed(): void {
  version++
  for (const listener of [...listeners]) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

const getVersion = () => version

function setOverrides(ids: Iterable<number>, placed: boolean): boolean {
  let any = false
  for (const id of ids) {
    if (overrides.get(id) === placed) continue
    overrides.set(id, placed)
    any = true
  }
  return any
}

/** The placed nodes among `nodes`: the graph's flags, with this session's
 * changes laid over them. */
export function placedIds(nodes: readonly Flagged[]): Set<number> {
  const ids = new Set<number>()
  for (const node of nodes) if (overrides.get(node.id) ?? isPlacedNode(node)) ids.add(node.id)
  return ids
}

export type Placements = {
  ids: ReadonlySet<number>
  /** Goes up with every tidy: the map settles all of itself when it does. */
  tidies: number
}

const NO_NODES: readonly Flagged[] = []

/** Every placed node in the library's graph, kept up to date. Outside a
 * graph (a card or a panel drawn on its own) nothing is placed. */
export function usePlacements(): Placements {
  const nodes = useContext(GraphDataContext)?.nodes ?? NO_NODES
  const v = useSyncExternalStore(subscribe, getVersion)
  return useMemo(
    () => ({ ids: placedIds(nodes), tidies }),
    // v is the store's change count: what this memo depends on besides nodes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [nodes, v],
  )
}

/** Whether a node is placed: what the node card and the details panel's
 * "more" menu ask before offering "release placement". */
export function useIsPlaced(nodeId: number | null): boolean {
  const { ids } = usePlacements()
  return nodeId != null && ids.has(nodeId)
}

/** Places dropped nodes where they were dropped, and saves it. Resolves
 * false when the server couldn't be told; the map holds them either way. */
export async function placeNodes(drops: readonly { id: number; x: number; y: number }[]): Promise<boolean> {
  if (drops.length === 0) return true
  if (
    setOverrides(
      drops.map((drop) => drop.id),
      true,
    )
  )
    changed()
  try {
    const res = await fetch(`${API}/layout/settled`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ positions: drops.map((drop) => ({ id: drop.id, x: drop.x, y: drop.y, placed: true })) }),
    })
    return res.ok
  } catch {
    return false
  }
}

/** "release placement": the layout takes the node back from where it is,
 * on every map open on this library. */
export async function releasePlacement(nodeId: number): Promise<boolean> {
  if (setOverrides([nodeId], false)) changed()
  return post('/layout/release', { ids: [nodeId] })
}

/** "Tidy map": releases every placed node and settles the whole map once,
 * on every map open on this library. `placed` is what this device knows to
 * be placed, let go of at once rather than when the broadcast comes back. */
export async function tidyMap(placed: Iterable<number>): Promise<boolean> {
  setOverrides(placed, false)
  tidies++
  ownTidiesInFlight++
  changed()
  const ok = await post('/layout/tidy')
  // No broadcast is coming back for a tidy that failed.
  if (!ok) ownTidiesInFlight = Math.max(0, ownTidiesInFlight - 1)
  return ok
}

async function post(path: string, body?: unknown): Promise<boolean> {
  try {
    const res = await fetch(`${API}${path}`, {
      method: 'POST',
      ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    })
    return res.ok
  } catch {
    return false
  }
}

/** Applies a release another device made, or this one made and the server
 * has echoed. `ids` null is a tidy: every node `placed` names. Exported for
 * the spec; the map hears them through usePlacementEvents. */
export function applyReleased(ids: readonly number[] | null, placed: Iterable<number>): void {
  if (ids !== null) {
    if (setOverrides(ids, false)) changed()
    return
  }
  setOverrides(placed, false)
  if (ownTidiesInFlight > 0) ownTidiesInFlight--
  else tidies++
  changed()
}

/** "Rebuild map" forgets every placement, and the map remounts on the
 * graph fetched after it. */
export function forgetPlacements(): void {
  if (overrides.size === 0) return
  overrides.clear()
  changed()
}

/** Keeps this session's placements in step with every other device's. The
 * map calls it once. */
export function usePlacementEvents(): void {
  const { ids } = usePlacements()
  const idsRef = useRef(ids)
  idsRef.current = ids
  useWsEvent(['layout:released', 'layout:rebuilt'], (payload) => {
    if (payload != null && typeof payload === 'object' && 'ids' in payload) {
      const ids = (payload as { ids: unknown }).ids
      if (ids === null) applyReleased(null, idsRef.current)
      else if (Array.isArray(ids))
        applyReleased(
          ids.filter((id): id is number => Number.isInteger(id)),
          idsRef.current,
        )
      return
    }
    forgetPlacements()
  })
}

/** For specs: back to a session that has done nothing. */
export function resetPlacementsForTest(): void {
  overrides.clear()
  tidies = 0
  ownTidiesInFlight = 0
  changed()
}
