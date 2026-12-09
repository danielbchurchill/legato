import { useSyncExternalStore } from 'react'
import { API_BASE as API } from '../config/serverHost'
import { hiddenSteps, type HiddenStep, type Path, type Ref } from '../panels/insightsData'
import type { QueueSource, usePlayback } from '../playback/usePlayback'
import { registerCommands, type CommandContext } from '../search/commands'
import { linkRoute, onPhoneLayout, type GraphIndex } from './outward'

/* The path between two (Legato v4, #640): how two things in the library
 * connect, drawn on the map. DESIGN.md, "Legato v4" › Path between two.
 *
 * Select a node, then shift-click another; or the node card's branch, then
 * click a second; or search's "Path from … to …"; or Insights' "How are
 * these connected?", whose map button now draws exactly this. The server
 * finds the shortest way (GET /insights/path, any two nodes since #640):
 * Insights' path, opened to tracks, albums and people. This module holds
 * what's shown, works out which of the map's own lines draw each step, and
 * plays it; MapPath.tsx draws the pill and Canvas.tsx the chain.
 *
 * Plain functions, so the phone's hold menu (W11) can ask for a path as
 * the map does. */

export type PathShown =
  | { status: 'loading'; from: number; to: number }
  | { status: 'ready'; from: number; to: number; path: Path }
  | { status: 'none'; from: number; to: number }
  | { status: 'failed'; from: number; to: number }

let shown: PathShown | null = null
/** The node card's branch: the node a path starts from, waiting for a
 * second one. */
let picking: number | null = null
let generation = 0
const listeners = new Set<() => void>()

function notify(): void {
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export const getPath = (): PathShown | null => shown
export const getPathPick = (): number | null => picking

/** What path the map shows, kept current. */
export function usePath(): PathShown | null {
  return useSyncExternalStore(subscribe, getPath, getPath)
}

/** The node waiting for a second one, kept current. */
export function usePathPick(): number | null {
  return useSyncExternalStore(subscribe, getPathPick, getPathPick)
}

/** Asks for the path between two nodes and shows it once it comes. */
export async function showPath(from: number, to: number): Promise<void> {
  const mine = ++generation
  picking = null
  shown = { status: 'loading', from, to }
  notify()
  let next: PathShown
  try {
    const response = await fetch(`${API}/insights/path?from=${from}&to=${to}`)
    if (!response.ok) throw new Error(`path ${response.status}`)
    const { path } = (await response.json()) as { path: Path | null }
    next = path ? { status: 'ready', from, to, path } : { status: 'none', from, to }
  } catch {
    next = { status: 'failed', from, to }
  }
  if (mine !== generation) return
  shown = next
  notify()
}

/** Escape, the pill's close, or selecting a node. */
export function clearPath(): void {
  if (shown == null && picking == null) return
  generation++
  shown = null
  picking = null
  notify()
}

/** The node card's branch: the next node clicked is the path's other end. */
export function startPathPick(from: number): void {
  picking = from
  notify()
}

export function cancelPathPick(): void {
  if (picking == null) return
  picking = null
  notify()
}

/** For specs. */
export function resetPathForTest(): void {
  shown = null
  picking = null
  generation = 0
  notify()
}

/* ---- On the map ------------------------------------------------------------------- */

/** The chain's line: the accent, 2.5px, round joins; every stop's ring:
 * 2px accent, 5px out. */
export const CHAIN_WIDTH = 2.5
export const STOP_RING_WIDTH = 2
export const STOP_RING_OUT = 5
/** The rest of the map's lines draw at 60% while a path shows, as under
 * the listening trail. */
export const LINES_UNDER_PATH = 0.6

type Spot = { x: number; y: number }

/** The chain, on the layer under the dots, as one or more runs of points. */
export function drawPathChain(ctx: CanvasRenderingContext2D, runs: readonly Spot[][], accent: string): void {
  ctx.save()
  ctx.strokeStyle = accent
  ctx.lineWidth = CHAIN_WIDTH
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'
  ctx.beginPath()
  for (const run of runs) run.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)))
  ctx.stroke()
  ctx.restore()
}

/** Every stop's ring, on the layer over the dots. */
export function drawPathRings(ctx: CanvasRenderingContext2D, stops: readonly (Spot & { radius: number })[], accent: string): void {
  ctx.save()
  ctx.strokeStyle = accent
  ctx.lineWidth = STOP_RING_WIDTH
  ctx.beginPath()
  for (const stop of stops) {
    const r = stop.radius + STOP_RING_OUT
    ctx.moveTo(stop.x + r, stop.y)
    ctx.arc(stop.x, stop.y, r, 0, Math.PI * 2)
  }
  ctx.stroke()
  ctx.restore()
}

/** Each step of a path as the map's own lines draw it: a line between the
 * two stops, or the track that ties them (a producer meets an artist on a
 * track they produced). A step the map has no line for (a label's, which it
 * never draws) is null. */
export function chainSteps(path: Path, index: GraphIndex): (number[] | null)[] {
  const stops = path.nodes.map((n) => n.id)
  const onPath = new Set(stops)
  // The server's witnesses first: the track it found the tie on.
  const witnesses = path.focus.filter((id) => !onPath.has(id) && index.typeOf.get(id) === 'recording')
  return stops.slice(1).map((to, i) => {
    const from = stops[i]!
    const near = index.neighbours.get(from)
    if (near?.has(to)) return [from, to]
    const witness = witnesses.find((w) => near?.has(w) && index.neighbours.get(w)?.has(to))
    return witness != null ? [from, witness, to] : linkRoute(index, from, to)
  })
}

/** The stops the map leaves out, and what each is on the way, in the words
 * Insights uses (#482). A track or an album at an end is what it is. */
export function hiddenStops(path: Path, drawn: (id: number) => boolean): HiddenStep[] {
  return hiddenSteps(path, drawn).map((step) =>
    step.node.type === 'recording' ? { ...step, role: 'track' } : step.node.type === 'release' ? { ...step, role: 'album' } : step,
  )
}

/** "The map doesn't draw Mara Quinn, producer, or Iron Coast Records,
 * label." */
export function hiddenWords(hidden: readonly HiddenStep[]): string {
  const names = hidden.map(({ node, role }) => `${node.title}, ${role}`)
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')}, or ${names[names.length - 1]}` : names[0]
  return `The map doesn't draw ${list}.`
}

/** How the pill lists the stops: all of them, or, when they're wider than
 * it has room for, the two ends and as many between as fit, the rest as
 * "… N more …". `fits` says whether a list of stops fits. */
export function pillStops<T>(stops: readonly T[], fits: (shown: readonly (T | { more: number })[]) => boolean): (T | { more: number })[] {
  if (stops.length <= 2 || fits(stops)) return [...stops]
  // Keep the ends, then drop stops from the middle out.
  for (let keep = stops.length - 3; keep >= 0; keep--) {
    const before = Math.ceil(keep / 2)
    const after = keep - before
    const shown = [...stops.slice(0, 1 + before), { more: stops.length - 2 - keep }, ...stops.slice(stops.length - 1 - after)]
    if (fits(shown) || keep === 0) return shown
  }
  return [stops[0]!, { more: stops.length - 2 }, stops[stops.length - 1]!]
}

/* ---- Playing it ------------------------------------------------------------------- */

type Playback = Pick<ReturnType<typeof usePlayback>, 'playTracks'>

/** "play the path": one track per stop, in order (the server picks them:
 * GET /insights/path/tracks). Resolves to how many it queued. */
export async function playPath(path: Path, playback: Playback): Promise<number> {
  const stops = path.nodes.map((n) => n.id)
  const response = await fetch(`${API}/insights/path/tracks?stops=${stops.join(',')}`)
  if (!response.ok) return 0
  const { tracks } = (await response.json()) as { tracks: ({ id: number; title: string } | null)[] }
  const list = tracks.filter((t): t is { id: number; title: string } => t != null)
  if (list.length === 0) return 0
  const first = path.nodes[0]!
  const last = path.nodes[path.nodes.length - 1]!
  const source: QueueSource = { kind: 'path', from: first.id, to: last.id, fromName: first.title, toName: last.title }
  await playback.playTracks(list, 0, source)
  return list.length
}

/* ---- Search's command (#641) ---------------------------------------------------- */

/** "Path from {the playing track or the selection} to {the top result}". */
export function pathEnds(ctx: Pick<CommandContext, 'topResult' | 'selectedNode' | 'playingNode'>): { from: Ref; to: Ref } | null {
  const from = ctx.playingNode ?? ctx.selectedNode
  const to = ctx.topResult
  if (!from || !to || from.id === to.id) return null
  return { from: { id: from.id, title: from.title, type: from.type }, to: { id: to.id, title: to.title, type: to.type } }
}

/* "3 links" at the row's end once the server has answered, asked for once
 * per pair. The registry is told again when an answer lands, so the
 * palette lists the row again with it. */
const linkCounts = new Map<string, number | null | 'asking'>()

function linksBetween(from: number, to: number): number | null {
  const key = `${from}:${to}`
  const known = linkCounts.get(key)
  if (known === 'asking') return null
  if (known !== undefined) return known
  linkCounts.set(key, 'asking')
  void fetch(`${API}/insights/path?from=${from}&to=${to}`)
    .then((r) => (r.ok ? r.json() : null))
    .then((answer: { path: Path | null } | null) => {
      linkCounts.set(key, answer?.path ? answer.path.links.length : null)
      registerCommands(PATH_COMMANDS)
    })
    .catch(() => linkCounts.delete(key))
  return null
}

const PATH_COMMANDS = [
  {
    id: 'map.path',
    title: (ctx: CommandContext) => {
      const ends = pathEnds(ctx)
      return ends ? `Path from ${ends.from.title} to ${ends.to.title}` : 'Path between two'
    },
    keywords: ['connected', 'connection', 'between', 'link', 'way'],
    icon: 'branch' as const,
    // The path's pill is the desktop map's until the phone's map tools
    // carry it (W11).
    when: (ctx: CommandContext) => pathEnds(ctx) != null && !onPhoneLayout(),
    detail: (ctx: CommandContext) => {
      const ends = pathEnds(ctx)
      const links = ends ? linksBetween(ends.from.id, ends.to.id) : null
      return links == null ? null : links === 1 ? '1 link' : `${links} links`
    },
    run: (ctx: CommandContext) => {
      const ends = pathEnds(ctx)
      if (!ends) return
      // It's drawn on the map, so it shows the map.
      if (ctx.viewMode !== 'map') ctx.actions.setViewMode('map')
      void showPath(ends.from.id, ends.to.id)
    },
  },
]

registerCommands(PATH_COMMANDS)
