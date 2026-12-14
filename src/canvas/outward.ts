import { useEffect, useRef, useSyncExternalStore } from 'react'
import { API_BASE as API } from '../config/serverHost'
import { ROLE_OF } from '../panels/mapShow'
import { onPlaybackStop, type QueueSource, type TrackToPlay, type usePlayback } from '../playback/usePlayback'
import { registerCommands, type CommandContext } from '../search/commands'
import { useGraph } from './graphContext'
import type { GraphEdge, GraphNode } from './useGraphData'

/* Play outward from here (Legato v4, #640; scored since #677). DESIGN.md,
 * "Legato v4" › Play outward.
 *
 * A station that starts at a node and plays what's alike, nearest first.
 * The server picks (POST /outward, server/src/outward/): every track the
 * reach allows is a candidate, scored on its closeness on the map, its
 * genre, the year it first came out and its tempo, and they play best
 * first, never more than two in a row by one artist while anyone else is
 * left, with anything played in the last hour at the back. The reach takes
 * in circles around the start:
 *
 *   circle  from a track          from an album   from an artist           from a person
 *   1       the rest of its album its tracks      their own tracks         tracks they're credited on
 *   2       the artist's other records (both)     their bands and guests   the artists they worked with
 *   3       bands, guests, and the people         the people they          those artists' other records
 *           credited on circle 1 (both)           worked with
 *
 * "album" takes circle 1, "artist" 1 and 2, "their links" 1 to 3, and
 * "everything", the default, the whole library. The map rings and numbers
 * the circles inside the reach.
 *
 * It queues 20 tracks ahead and, once fewer than 10 are left, tops back up
 * to 20: each top-up on the desktop app rebuilds its native queue, which
 * re-decodes the playing track (usePlayback's rebuildTauriQueueInPlace),
 * so it's done once per ten tracks rather than once per track. The server
 * answers a page of PAGE at a time, and the station asks for the next once
 * it has queued the last. Starting it replaces the queue, as playing an
 * album does, and the queue's source is { kind: 'outward' }. It ignores the
 * map's show chips: a track through a person the map hides still plays, and
 * simply isn't drawn.
 *
 * Everything here is a plain function or a hook, so the node card, the
 * details panel's more, search's command and the phone's hold menu (W11)
 * all start it the same way: startOutward(nodeId). The station itself runs
 * in useOutwardStation, which App.tsx mounts once, since it outlives the
 * map (the library view unmounts it). */

export type OutwardReach = 'album' | 'artist' | 'links' | 'everything'
export const OUTWARD_REACHES: readonly OutwardReach[] = ['album', 'artist', 'links', 'everything']
/** "everything" since #677: scored, a station from anywhere plays the
 * album and the artist first and brings in what's alike from the rest of
 * the library, rather than ending once a library without credits runs out
 * of links. */
export const DEFAULT_REACH: OutwardReach = 'everything'

/** The last circle each reach takes in. */
export const REACH_STEPS: Record<OutwardReach, number> = { album: 1, artist: 2, links: 3, everything: Infinity }

/** How many tracks it queues after the playing one. */
export const QUEUE_AHEAD = 20
/** It tops back up to QUEUE_AHEAD once fewer than this are left. */
export const REFILL_BELOW = 10
/** How many tracks it asks the server for at a time. */
export const PAGE = 200

/* ---- The graph, indexed ------------------------------------------------------------ */

type Ids = number[]

/** The graph's lines, read both ways, by what they mean. Built once per
 * fetch of the graph and shared by the walk, the path and the selection. */
export type GraphIndex = {
  typeOf: ReadonlyMap<number, string>
  titleOf: (id: number) => string
  durationOf: (id: number) => number
  /** A track's albums, and an album's tracks (appears_on). */
  albumsOf: ReadonlyMap<number, Ids>
  tracksOn: ReadonlyMap<number, Ids>
  /** A track's artists, and an artist's tracks (performed_by). */
  performersOf: ReadonlyMap<number, Ids>
  tracksBy: ReadonlyMap<number, Ids>
  /** A track's guests, and the tracks an artist is a guest on. */
  guestsOf: ReadonlyMap<number, Ids>
  guestOn: ReadonlyMap<number, Ids>
  /** The bands an artist is in, and a band's members (member_of). */
  bandsOf: ReadonlyMap<number, Ids>
  membersOf: ReadonlyMap<number, Ids>
  /** The people credited on a track, and the tracks a person is credited on. */
  creditsOf: ReadonlyMap<number, Ids>
  creditedOn: ReadonlyMap<number, Ids>
  /** Every line, either way: what a node is joined to. */
  neighbours: ReadonlyMap<number, ReadonlySet<number>>
}

const NONE: Ids = []
const at = (map: ReadonlyMap<number, Ids>, id: number): Ids => map.get(id) ?? NONE

const indexes = new WeakMap<readonly GraphEdge[], { nodes: readonly GraphNode[]; index: GraphIndex }>()

export function indexGraph(nodes: readonly GraphNode[], edges: readonly GraphEdge[]): GraphIndex {
  const known = indexes.get(edges)
  if (known && known.nodes === nodes) return known.index
  const typeOf = new Map<number, string>()
  const byId = new Map<number, GraphNode>()
  for (const node of nodes) {
    typeOf.set(node.id, node.type)
    byId.set(node.id, node)
  }
  const maps = {
    albumsOf: new Map<number, Ids>(),
    tracksOn: new Map<number, Ids>(),
    performersOf: new Map<number, Ids>(),
    tracksBy: new Map<number, Ids>(),
    guestsOf: new Map<number, Ids>(),
    guestOn: new Map<number, Ids>(),
    bandsOf: new Map<number, Ids>(),
    membersOf: new Map<number, Ids>(),
    creditsOf: new Map<number, Ids>(),
    creditedOn: new Map<number, Ids>(),
  }
  const neighbours = new Map<number, Set<number>>()
  const push = (map: Map<number, Ids>, key: number, value: number) => {
    const list = map.get(key)
    if (list) list.push(value)
    else map.set(key, [value])
  }
  const join = (a: number, b: number) => {
    let set = neighbours.get(a)
    if (!set) neighbours.set(a, (set = new Set()))
    set.add(b)
  }
  for (const edge of edges) {
    const { from_node: from, to_node: to, type } = edge
    if (!typeOf.has(from) || !typeOf.has(to)) continue
    join(from, to)
    join(to, from)
    if (type === 'appears_on') {
      push(maps.albumsOf, from, to)
      push(maps.tracksOn, to, from)
    } else if (type === 'performed_by') {
      push(maps.performersOf, from, to)
      push(maps.tracksBy, to, from)
    } else if (type === 'featured_artist') {
      push(maps.guestsOf, from, to)
      push(maps.guestOn, to, from)
    } else if (type === 'member_of') {
      push(maps.bandsOf, from, to)
      push(maps.membersOf, to, from)
    } else if (ROLE_OF.has(type)) {
      push(maps.creditsOf, from, to)
      push(maps.creditedOn, to, from)
    }
  }
  const index: GraphIndex = {
    typeOf,
    titleOf: (id) => byId.get(id)?.title ?? '',
    durationOf: (id) => byId.get(id)?.canonical_duration_ms ?? 0,
    ...maps,
    neighbours,
  }
  indexes.set(edges, { nodes, index })
  return index
}

/** The index of the graph the app holds, kept until it's fetched again. */
export function useGraphIndex(): GraphIndex {
  const { nodes, edges } = useGraph()
  return indexGraph(nodes, edges)
}

/* ---- What a node stands for ------------------------------------------------------------ */

/** The tracks a node stands for: a track itself, an album's, an artist's
 * own (or, for someone only credited, the ones they're credited on), and a
 * person's. The lasso's selection counts by it. */
export function tracksOf(index: GraphIndex, id: number): Ids {
  switch (index.typeOf.get(id)) {
    case 'recording':
      return [id]
    case 'release':
      return at(index.tracksOn, id)
    case 'artist': {
      const own = at(index.tracksBy, id)
      return own.length > 0 ? own : at(index.creditedOn, id)
    }
    case 'credit':
      return at(index.creditedOn, id)
    default:
      return NONE
  }
}

/* ---- The walk ------------------------------------------------------------------------- */

/** One of the circles around the start, as the map draws it. */
export type OutwardStep = {
  /** 1 to 3: the number its badge carries. */
  step: number
  /** What it is: "this album", "more from Bob Dylan". */
  words: string
  /** The node its numbered badge sits on. */
  anchor: number | null
  /** The nodes ringed on the map. */
  ringed: Ids
}

/** What the map draws of a station: the circles inside its reach, and the
 * links taken between their anchors. */
export type OutwardWalk = {
  origin: number
  /** A track started from plays first. */
  lead: number | null
  steps: OutwardStep[]
  /** The links taken between the anchors, 1 to 2 (`from` 1) and 2 to 3
   * (`from` 2), each as the nodes the map's own lines run through
   * (linkRoute). */
  links: { from: number; nodes: Ids }[]
}

/** What POST /outward answers. */
export type OutwardAnswer = {
  origin: number
  name: string
  reach: OutwardReach
  lead: number | null
  circles: OutwardStep[]
  tracks: { id: number; title: string; circle: number; score: number }[]
  more: boolean
}

/** The circles a reach takes in, and the links between their anchors
 * along the map's own lines. */
export function walkOf(answer: Pick<OutwardAnswer, 'origin' | 'lead' | 'circles'>, reach: OutwardReach, index: GraphIndex): OutwardWalk {
  const steps = answer.circles.filter((c) => c.step <= REACH_STEPS[reach])
  const links: OutwardWalk['links'] = []
  for (let i = 0; i + 1 < steps.length; i++) {
    const a = steps[i]!.anchor
    const b = steps[i + 1]!.anchor
    if (a == null || b == null || a === b) continue
    const route = linkRoute(index, a, b)
    if (route) links.push({ from: steps[i]!.step, nodes: route })
  }
  return { origin: answer.origin, lead: answer.lead, steps, links }
}

/** The map's own lines from one node to another, at most two of them: a
 * line between them, or the track both are joined to (an album and its
 * artist meet at one of its tracks). Null when neither joins them, so
 * nothing is drawn that isn't a line on the map. */
export function linkRoute(index: GraphIndex, a: number, b: number): Ids | null {
  const near = index.neighbours.get(a)
  if (!near) return null
  if (near.has(b)) return [a, b]
  const far = index.neighbours.get(b)
  if (!far) return null
  const [small, large] = near.size <= far.size ? [near, far] : [far, near]
  for (const middle of small) if (large.has(middle) && index.typeOf.get(middle) === 'recording') return [a, middle, b]
  return null
}

/* ---- On the map ------------------------------------------------------------------------ */

/** Each of the first three steps' rings: 1.5px accent, 3px out at 90% for
 * step 1, 4px out at 55% for step 2 and at 35% for step 3. Further steps
 * get none. */
export const OUTWARD_RINGS: readonly { alpha: number; out: number }[] = [
  { alpha: 0.9, out: 3 },
  { alpha: 0.55, out: 4 },
  { alpha: 0.35, out: 4 },
]
const RING_WIDTH = 1.5
/** The links taken between anchors, in the accent over their own line:
 * 2px, at 90% from 1 to 2 and 50% from 2 to 3. */
export const OUTWARD_LINK_ALPHA: Readonly<Record<number, number>> = { 1: 0.9, 2: 0.5 }
const LINK_WIDTH = 2
/** The numbered badges: 16px accent discs, mono 10. */
const BADGE_RADIUS = 8

type Spot = { x: number; y: number }

/** What the map draws of a station, by node key: rings, badges and links. */
export type OutwardMarks = {
  rings: { key: string; alpha: number; out: number }[]
  badges: { key: string; step: number }[]
  links: { keys: string[]; alpha: number }[]
}

export function outwardMarks(walk: OutwardWalk, key: (id: number) => string): OutwardMarks {
  const marks: OutwardMarks = { rings: [], badges: [], links: [] }
  for (const step of walk.steps) {
    const ring = OUTWARD_RINGS[step.step - 1]
    if (!ring || step.step > 3) continue
    for (const id of step.ringed) marks.rings.push({ key: key(id), ...ring })
    if (step.anchor != null) marks.badges.push({ key: key(step.anchor), step: step.step })
  }
  for (const link of walk.links) marks.links.push({ keys: link.nodes.map(key), alpha: OUTWARD_LINK_ALPHA[link.from] ?? 0.5 })
  return marks
}

/** The links taken, on the layer under the dots. */
export function drawOutwardLinks(ctx: CanvasRenderingContext2D, links: readonly { alpha: number; points: Spot[] }[], accent: string): void {
  ctx.save()
  ctx.strokeStyle = accent
  ctx.lineWidth = LINK_WIDTH
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'
  for (const link of links) {
    if (link.points.length < 2) continue
    ctx.globalAlpha = link.alpha
    ctx.beginPath()
    link.points.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)))
    ctx.stroke()
  }
  ctx.restore()
}

/** The rings and numbered badges, on the layer over the dots. A badge
 * takes its dot's place, as the route's do. */
export function drawOutwardMarks(
  ctx: CanvasRenderingContext2D,
  rings: readonly (Spot & { radius: number; alpha: number; out: number })[],
  badges: readonly (Spot & { step: number })[],
  colors: { accent: string; onAccent: string },
): void {
  ctx.save()
  ctx.strokeStyle = colors.accent
  ctx.lineWidth = RING_WIDTH
  for (const ring of rings) {
    ctx.globalAlpha = ring.alpha
    ctx.beginPath()
    ctx.arc(ring.x, ring.y, ring.radius + ring.out, 0, Math.PI * 2)
    ctx.stroke()
  }
  ctx.globalAlpha = 1
  ctx.font = "500 10px 'Sometype Mono Variable', ui-monospace, monospace"
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  for (const badge of badges) {
    ctx.fillStyle = colors.accent
    ctx.beginPath()
    ctx.arc(badge.x, badge.y, BADGE_RADIUS, 0, Math.PI * 2)
    ctx.fill()
    ctx.fillStyle = colors.onAccent
    ctx.fillText(String(badge.step), badge.x, badge.y + 0.5)
  }
  ctx.restore()
}

/* ---- The station ------------------------------------------------------------------------- */

export type OutwardStation = {
  origin: number
  name: string
  reach: OutwardReach
  /** What the map draws: the circles inside the reach. */
  walk: OutwardWalk
  /** What's still to queue, in order, and how far it's been queued. */
  plan: Ids
  queuedTo: number
  /** Whether the server has more after the plan. */
  more: boolean
  /** Fixes the server's order across the station's pages. */
  seed: number
  /** The plan's titles, as the server named them. */
  titles: ReadonlyMap<number, string>
  /** The close on its pill: the queue stays and stops growing, and the
   * map stops drawing it. */
  stopped: boolean
  /** Bumped by each start, so an old start's answer can't land on a new one. */
  generation: number
}

type Playback = ReturnType<typeof usePlayback>
type Runner = {
  playback: Pick<Playback, 'playTracks' | 'queueTracks' | 'clearUpNext' | 'upNext' | 'status'>
  index: GraphIndex
}

let station: OutwardStation | null = null
let runner: Runner | null = null
let generation = 0
/** A queue change or a page of the station's own in flight: nothing else
 * tops up. */
let busy = false
const listeners = new Set<() => void>()

function set(next: OutwardStation | null): void {
  station = next
  for (const listener of listeners) listener()
}

export function getOutwardStation(): OutwardStation | null {
  return station
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The station, kept current: the map's pill and rings, up next's line. */
export function useOutward(): OutwardStation | null {
  return useSyncExternalStore(subscribe, getOutwardStation, getOutwardStation)
}

/** A page of a station from the server, or null when it couldn't say: a
 * node it can't start from, or no answer. */
async function fetchOutward(body: { nodeId: number; reach: OutwardReach; seed: number; exclude?: Ids }): Promise<OutwardAnswer | null> {
  try {
    const res = await fetch(`${API}/outward`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, limit: PAGE }),
    })
    // The route isn't there: a server from before #677. One that can't
    // start from the node answers 422.
    if (res.status === 404) lastFailure = 'too-old'
    if (!res.ok) return null
    return (await res.json()) as OutwardAnswer
  } catch {
    return null
  }
}

/** The release that first answers POST /outward: #677 is one of 0.7.0's
 * fixes. */
export const OUTWARD_SINCE = '0.7.0'

/** Why the last start couldn't start: the server's too old for it, or
 * there's nothing to play (or no answer). */
let lastFailure: 'too-old' | 'nothing' = 'nothing'

/** What a toast says when startOutward resolved false. A server from before
 * #677 has no POST /outward, so it says the server needs updating, as the
 * out-of-date notice does (#193); anything else is nothing to play. */
export function outwardFailure(title: string): { title: string; description: string } {
  return {
    title: "couldn't play outward",
    description:
      lastFailure === 'too-old'
        ? `Play outward needs this server updated to ${OUTWARD_SINCE}.`
        : `Nothing links out from ${title} to play.`,
  }
}

function titlesWith(titles: ReadonlyMap<number, string>, answer: OutwardAnswer): Map<number, string> {
  const out = new Map(titles)
  for (const track of answer.tracks) out.set(track.id, track.title)
  return out
}

const asTracks = (titles: ReadonlyMap<number, string>, ids: Ids): TrackToPlay[] => ids.map((id) => ({ id, title: titles.get(id) ?? '' }))

/** Whether a node is one play outward can start from. */
export function canPlayOutward(node: { type: string } | null | undefined): boolean {
  return node != null && ['recording', 'release', 'artist', 'credit'].includes(node.type)
}

/** Starts play outward from a node, replacing the queue. Resolves false
 * when it couldn't: nothing to start from, or nothing to play. */
export async function startOutward(nodeId: number, reach: OutwardReach = DEFAULT_REACH): Promise<boolean> {
  const run = runner
  if (!run) return false
  const mine = ++generation
  lastFailure = 'nothing'
  const seed = Math.floor(Math.random() * 2 ** 31)
  const answer = await fetchOutward({ nodeId, reach, seed })
  // A stop, or another start, while the server was answering (#670).
  if (mine !== generation) return false
  if (!answer || answer.tracks.length === 0) return false
  const plan = answer.tracks.map((t) => t.id)
  const titles = titlesWith(new Map(), answer)
  const first = plan.slice(0, QUEUE_AHEAD + 1)
  set({
    origin: nodeId,
    name: answer.name,
    reach,
    walk: walkOf(answer, reach, run.index),
    plan,
    queuedTo: first.length,
    more: answer.more,
    seed,
    titles,
    stopped: false,
    generation: mine,
  })
  const source: QueueSource = { kind: 'outward', nodeId, name: answer.name, reach }
  busy = true
  try {
    await run.playback.playTracks(asTracks(titles, first), 0, source)
  } finally {
    busy = false
  }
  return true
}

/** The reach's control on the pill: what's queued past the playing track
 * is asked for again at the new reach, leaving out what's been heard. */
export async function setOutwardReach(reach: OutwardReach): Promise<void> {
  const run = runner
  const now = station
  if (!run || !now || now.reach === reach) return
  const playing = run.playback.status.currentRecordingNodeId
  // What's been heard stays heard: everything it queued that isn't still
  // to come, and the playing track.
  const ahead = new Set(run.playback.upNext.map((e) => e.recordingNodeId))
  const heard = now.plan.slice(0, now.queuedTo).filter((t) => !ahead.has(t) || t === playing)
  if (playing != null && !heard.includes(playing)) heard.push(playing)
  busy = true
  try {
    const answer = await fetchOutward({ nodeId: now.origin, reach, seed: now.seed, exclude: heard })
    // A stop, or a new start, while the server answered (#670).
    const still = station
    if (!answer || still?.generation !== now.generation) return
    const rest = answer.tracks.map((t) => t.id)
    const first = rest.slice(0, QUEUE_AHEAD)
    const titles = titlesWith(still.titles, answer)
    set({
      ...still,
      reach,
      walk: walkOf(answer, reach, run.index),
      plan: [...heard, ...rest],
      queuedTo: heard.length + first.length,
      more: answer.more,
      titles,
      stopped: false,
    })
    await run.playback.clearUpNext()
    // A stop while up next was clearing ended the station (#670): queueing
    // now would start the music again from an empty queue.
    if (first.length > 0 && station?.generation === now.generation) await run.playback.queueTracks(asTracks(titles, first), 'end')
  } finally {
    busy = false
  }
}

/** The close on the pill: no more topping up, and the map stops drawing
 * it. The queue stays as it is. */
export function stopOutward(): void {
  if (station && !station.stopped) set({ ...station, stopped: true })
}

/** A stop (#670): the station ends with the queue it was filling, and the
 * map stops drawing it. A start still waiting on the server gives up, so it
 * doesn't start the music again after the stop. */
export function endOutward(): void {
  generation += 1
  if (station) set(null)
}

/** For specs: a station as if it had started. */
export function setOutwardForTest(next: OutwardStation | null): void {
  set(next)
}

/** For specs. */
export function resetOutwardForTest(): void {
  station = null
  runner = null
  busy = false
  generation = 0
  lastFailure = 'nothing'
  for (const listener of listeners) listener()
}

/** The next page, once the plan's been queued to its end: added to the
 * plan, naming everything the station already has so nothing comes twice. */
async function nextPage(now: OutwardStation): Promise<void> {
  busy = true
  try {
    const answer = await fetchOutward({ nodeId: now.origin, reach: now.reach, seed: now.seed, exclude: now.plan })
    const still = station
    if (still?.generation !== now.generation || still.reach !== now.reach) return
    // No answer: it stops asking, and plays out what it has.
    if (!answer) return set({ ...still, more: false })
    const known = new Set(still.plan)
    const fresh = answer.tracks.map((t) => t.id).filter((id) => !known.has(id))
    set({ ...still, plan: [...still.plan, ...fresh], more: answer.more && fresh.length > 0, titles: titlesWith(still.titles, answer) })
  } finally {
    busy = false
  }
}

/** The station's own part of the app: it holds what startOutward needs,
 * tops the queue back up to 20 ahead once fewer than 10 are left, asks the
 * server for the next page once the plan's been queued to its end, and ends
 * the station once the queue comes from somewhere else. App.tsx mounts it
 * once, for the desktop and the phone alike. */
export function useOutwardStation(playback: Playback): void {
  const graph = useGraph()
  const index = indexGraph(graph.nodes, graph.edges)
  useEffect(() => {
    runner = { playback, index }
  })
  const current = useOutward()
  const source = playback.queueSource
  const confirmed = useRef<number | null>(null)
  const upNext = playback.upNext

  // A stop ends the station at the press (#670), not once the stop has had
  // its turn in the queue and the source has gone.
  useEffect(() => onPlaybackStop(endOutward), [])

  useEffect(() => {
    if (!current) {
      confirmed.current = null
      return
    }
    const ours = source?.kind === 'outward' && source.nodeId === current.origin
    if (ours) confirmed.current = current.generation
    // Something else took the queue over, once this station had it.
    else if (confirmed.current === current.generation && !busy) {
      set(null)
      return
    }
    // A station a stop has ended since this render isn't topped up (#670).
    if (!ours || current.stopped || busy || station !== current) return
    const ahead = upNext.length
    if (ahead >= REFILL_BELOW) return
    if (current.queuedTo >= current.plan.length) {
      if (current.more) void nextPage(current)
      return
    }
    const queued = new Set(upNext.map((e) => e.recordingNodeId))
    const more: Ids = []
    let to = current.queuedTo
    while (to < current.plan.length && more.length < QUEUE_AHEAD - ahead) {
      const t = current.plan[to++]!
      if (!queued.has(t)) more.push(t)
    }
    set({ ...current, queuedTo: to })
    if (more.length === 0) return
    busy = true
    void playback.queueTracks(asTracks(current.titles, more), 'end').finally(() => {
      busy = false
    })
  }, [current, source, upNext, playback])
}

/* ---- Search's command (#641) ------------------------------------------------------------- */

/** What "Play outward from …" is about: the top result, else the selected
 * node, else the playing track. */
export function outwardSubject(ctx: Pick<CommandContext, 'topResult' | 'selectedNode' | 'playingNode'>): GraphNode | null {
  for (const node of [ctx.topResult, ctx.selectedNode, ctx.playingNode]) if (canPlayOutward(node)) return node
  return null
}

registerCommands([
  {
    id: 'map.outward',
    title: (ctx) => {
      const subject = outwardSubject(ctx)
      if (!subject) return 'Play outward'
      return subject === ctx.playingNode && subject !== ctx.topResult && subject !== ctx.selectedNode
        ? 'Play outward from the playing track'
        : `Play outward from ${subject.title}`
    },
    keywords: ['station', 'radio', 'links', 'walk'],
    icon: 'pulse',
    when: (ctx) => outwardSubject(ctx) != null,
    run: (ctx) => {
      const subject = outwardSubject(ctx)
      if (subject) void startOutward(subject.id)
    },
  },
])
