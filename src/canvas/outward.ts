import { useEffect, useRef, useSyncExternalStore } from 'react'
import { API_BASE as API } from '../config/serverHost'
import { ROLE_OF } from '../panels/mapShow'
import { onPlaybackStop, type QueueSource, type TrackToPlay, type usePlayback } from '../playback/usePlayback'
import { registerCommands, type CommandContext } from '../search/commands'
import { useGraph } from './graphContext'
import type { GraphEdge, GraphNode } from './useGraphData'

/* Play outward from here (Legato v4, #640). DESIGN.md, "Legato v4" › Play
 * outward.
 *
 * A station that starts at a node and walks its links outward, over the
 * graph the client already holds:
 *
 *   step  from a track          from an album         from an artist           from a person
 *   1     the rest of its album its tracks            their tracks             tracks they're credited on
 *   2     the artist's other records (both)           bands they're in,        the artists they worked with
 *                                                     guests they've had
 *   3     bands the artist is in, guests, and the     the people they          those artists' other records
 *         people credited on step 1 (both)            worked with
 *   4…    one more link out each time, by breadth-first distance
 *
 * Within a step the tracks are shuffled, and anything played in the last
 * hour goes to the back. "reach" stops it after step 1 (album), 2 (artist),
 * 3 (their links, the default) or never (everything). It queues 20 tracks
 * ahead and, once fewer than 10 are left, tops back up to 20: each top-up
 * on the desktop app rebuilds its native queue, which re-decodes the
 * playing track (usePlayback's rebuildTauriQueueInPlace), so it's done once
 * per ten tracks rather than once per track. Starting it replaces the
 * queue, as playing an album does, and the queue's source is
 * { kind: 'outward' }. It ignores
 * the map's show chips: a step through a person the map hides still plays,
 * and simply isn't drawn.
 *
 * Everything here is a plain function or a hook, so the node card, the
 * details panel's more, search's command and the phone's hold menu (W11)
 * all start it the same way: startOutward(nodeId). The station itself runs
 * in useOutwardStation, which App.tsx mounts once, since it outlives the
 * map (the library view unmounts it). */

export type OutwardReach = 'album' | 'artist' | 'links' | 'everything'
export const OUTWARD_REACHES: readonly OutwardReach[] = ['album', 'artist', 'links', 'everything']
export const DEFAULT_REACH: OutwardReach = 'links'

/** The last step each reach plays. */
export const REACH_STEPS: Record<OutwardReach, number> = { album: 1, artist: 2, links: 3, everything: Infinity }

/** How many tracks it queues after the playing one. */
export const QUEUE_AHEAD = 20
/** It tops back up to QUEUE_AHEAD once fewer than this are left. */
export const REFILL_BELOW = 10
/** Played this recently, a track waits at the back of its step. */
export const RECENT_MS = 60 * 60 * 1000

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

const unique = (ids: Iterable<number>): Ids => [...new Set(ids)]

/** Ids by how often they come up, most first, then first seen. */
function byCount(ids: Iterable<number>): Ids {
  const counts = new Map<number, number>()
  for (const id of ids) counts.set(id, (counts.get(id) ?? 0) + 1)
  return [...counts].sort((a, b) => b[1] - a[1]).map(([id]) => id)
}

/** An album's artist: whoever performs most of its tracks. */
export function albumArtist(index: GraphIndex, album: number): number | null {
  return byCount(at(index.tracksOn, album).flatMap((t) => at(index.performersOf, t)))[0] ?? null
}

/** The tracks a node stands for: a track itself, an album's, an artist's
 * own (or, for someone only credited, the ones they're credited on), and a
 * person's. */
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

/** An artist's records: the albums their tracks are on. */
function albumsBy(index: GraphIndex, artist: number): Ids {
  return unique(at(index.tracksBy, artist).flatMap((t) => at(index.albumsOf, t)))
}

/** The artists an artist links to: the bands they're in, a band's members,
 * and their guests (featured on their tracks, sharing a track with them, or
 * having them as a guest), bands first. */
function linkedArtists(index: GraphIndex, artist: number): { bands: Ids; guests: Ids } {
  const tracks = at(index.tracksBy, artist)
  const bands = unique([...at(index.bandsOf, artist), ...at(index.membersOf, artist)])
  const guests = byCount([
    ...tracks.flatMap((t) => at(index.guestsOf, t)),
    ...tracks.flatMap((t) => at(index.performersOf, t)),
    ...at(index.guestOn, artist).flatMap((t) => at(index.performersOf, t)),
  ]).filter((id) => id !== artist && !bands.includes(id))
  return { bands: bands.filter((id) => id !== artist), guests }
}

/** The people credited on some tracks, the most credited first. */
function peopleOn(index: GraphIndex, tracks: Ids): Ids {
  return byCount(tracks.flatMap((t) => at(index.creditsOf, t)))
}

/** The artists and people a node is one link from, for the walk's fourth
 * step on: an artist's bands, guests and the people credited on their
 * tracks; a person's artists; an album's artist. */
function linkedTo(index: GraphIndex, id: number): Ids {
  const type = index.typeOf.get(id)
  if (type === 'artist') {
    const { bands, guests } = linkedArtists(index, id)
    return unique([...bands, ...guests, ...peopleOn(index, at(index.tracksBy, id))])
  }
  if (type === 'credit') return byCount(at(index.creditedOn, id).flatMap((t) => at(index.performersOf, t)))
  if (type === 'release') {
    const artist = albumArtist(index, id)
    return artist != null ? [artist] : NONE
  }
  return NONE
}

/* ---- The walk ------------------------------------------------------------------------- */

export type OutwardStep = {
  /** 1 on: the number its badge and its header carry. */
  step: number
  /** What up next's header says it is: "this album", "more from Bob Dylan". */
  words: string
  /** The node its numbered badge sits on, for steps 1 to 3. */
  anchor: number | null
  /** The nodes ringed on the map, for steps 1 to 3. */
  ringed: Ids
  /** Its tracks, in the order they play. */
  tracks: Ids
}

export type OutwardWalk = {
  origin: number
  /** A track started from plays first, ahead of its album. */
  lead: number | null
  steps: OutwardStep[]
  /** The links taken between the anchors, 1 to 2 (`from` 1) and 2 to 3
   * (`from` 2), each as the nodes the map's own lines run through
   * (linkRoute). */
  links: { from: number; nodes: Ids }[]
}

export type WalkOptions = {
  /** Tracks played in the last hour. */
  recent?: ReadonlySet<number>
  random?: () => number
}

/** A shuffle, anything recent moved to the back, still shuffled. */
export function shuffleStep(tracks: Ids, recent: ReadonlySet<number>, random: () => number): Ids {
  const list = [...tracks]
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[list[i], list[j]] = [list[j]!, list[i]!]
  }
  return [...list.filter((t) => !recent.has(t)), ...list.filter((t) => recent.has(t))]
}

/** The walk from a node, or null for a node it can't start from (a label,
 * a year, or one the graph doesn't have). `reach` doesn't shape it: every
 * step is worked out, and the station plays as far as its reach says. */
export function outwardWalk(
  index: GraphIndex,
  origin: number,
  { recent = new Set(), random = Math.random }: WalkOptions = {},
): OutwardWalk | null {
  const type = index.typeOf.get(origin)
  if (type !== 'recording' && type !== 'release' && type !== 'artist' && type !== 'credit') return null

  const seen = new Set<number>()
  const visited = new Set<number>([origin])
  const steps: OutwardStep[] = []
  const add = (step: number, words: string, anchor: number | null, ringed: Ids, candidates: Iterable<number>) => {
    const fresh: Ids = []
    for (const t of candidates) {
      if (seen.has(t)) continue
      seen.add(t)
      fresh.push(t)
    }
    steps.push({ step, words, anchor, ringed, tracks: shuffleStep(fresh, recent, random) })
  }
  const tracksOfAll = (ids: Ids) => ids.flatMap((id) => tracksOf(index, id))
  const name = (id: number | null) => (id != null ? index.titleOf(id) : '')

  let lead: number | null = null
  let frontier: Ids
  const anchors: (number | null)[] = []

  if (type === 'recording' || type === 'release') {
    const album = type === 'release' ? origin : (at(index.albumsOf, origin)[0] ?? null)
    if (type === 'recording') {
      lead = origin
      seen.add(origin)
    }
    const artist = type === 'recording' ? (at(index.performersOf, origin)[0] ?? null) : albumArtist(index, origin)
    const albumTracks = album != null ? at(index.tracksOn, album) : type === 'recording' ? [origin] : NONE
    if (album != null) visited.add(album)
    add(1, 'this album', origin, albumTracks, albumTracks)
    if (artist != null) {
      visited.add(artist)
      add(
        2,
        `more from ${name(artist)}`,
        artist,
        albumsBy(index, artist).filter((a) => a !== album),
        at(index.tracksBy, artist),
      )
    } else {
      add(2, 'more from the artist', null, NONE, NONE)
    }
    const { bands, guests } = artist != null ? linkedArtists(index, artist) : { bands: NONE, guests: NONE }
    const people = peopleOn(index, albumTracks)
    const third = unique([...bands, ...guests, ...people]).filter((id) => !visited.has(id))
    for (const id of third) visited.add(id)
    add(3, 'the bands and people they link to', third[0] ?? null, third, tracksOfAll(third))
    anchors.push(origin, artist, third[0] ?? null)
  } else if (type === 'artist') {
    const own = at(index.tracksBy, origin)
    add(1, 'their own tracks', origin, own, own)
    const { bands, guests } = linkedArtists(index, origin)
    const second = unique([...bands, ...guests]).filter((id) => !visited.has(id))
    for (const id of second) visited.add(id)
    add(2, 'their bands and guests', second[0] ?? null, second, tracksOfAll(second))
    const third = unique([...peopleOn(index, own), ...second.flatMap((id) => linkedTo(index, id))]).filter((id) => !visited.has(id))
    for (const id of third) visited.add(id)
    add(3, 'the people they worked with', third[0] ?? null, third, tracksOfAll(third))
    anchors.push(origin, second[0] ?? null, third[0] ?? null)
  } else {
    const credited = at(index.creditedOn, origin)
    add(1, "tracks they're credited on", origin, credited, credited)
    const artists = byCount(credited.flatMap((t) => at(index.performersOf, t))).filter((id) => id !== origin)
    for (const id of artists) visited.add(id)
    const records = unique(credited.flatMap((t) => at(index.albumsOf, t)))
    // The rest of the records they worked on, by those artists.
    const onRecords = records
      .flatMap((album) => at(index.tracksOn, album))
      .filter((t) => at(index.performersOf, t).some((a) => artists.includes(a)))
    add(2, 'the artists they worked with', artists[0] ?? null, records, onRecords)
    const otherRecords = unique(artists.flatMap((id) => albumsBy(index, id))).filter((album) => !records.includes(album))
    add(
      3,
      "those artists' other records",
      otherRecords[0] ?? null,
      otherRecords,
      artists.flatMap((id) => at(index.tracksBy, id)),
    )
    anchors.push(origin, artists[0] ?? null, otherRecords[0] ?? null)
  }

  // Step 4 on: one more link out each time, from everything the first
  // three reached (the people on the artist's other records are a link
  // from the artist). A step with nothing new to play takes no number, but
  // the walk goes on through it.
  frontier = [...visited]
  let number = 4
  while (frontier.length > 0) {
    const next = unique(frontier.flatMap((id) => linkedTo(index, id))).filter((id) => !visited.has(id))
    for (const id of next) visited.add(id)
    const tracks = tracksOfAll(next).filter((t) => !seen.has(t))
    if (tracks.length > 0) add(number++, 'further out', null, NONE, tracks)
    frontier = next
  }

  const links: OutwardWalk['links'] = []
  for (let i = 0; i < 2; i++) {
    const a = anchors[i]
    const b = anchors[i + 1]
    if (a == null || b == null || a === b) continue
    const route = linkRoute(index, a, b)
    if (route) links.push({ from: i + 1, nodes: route })
  }
  return { origin, lead, steps, links }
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

/** The tracks a walk plays at a reach, in order: a track it started from
 * first, then each step's. */
export function walkPlan(walk: OutwardWalk, reach: OutwardReach): Ids {
  const last = REACH_STEPS[reach]
  // Steps 1 to 3 keep their numbers; past them, a reach of everything
  // plays them all.
  const steps = walk.steps.filter((s) => (s.step <= 3 ? s.step <= last : last === Infinity))
  return [...(walk.lead != null ? [walk.lead] : []), ...steps.flatMap((s) => s.tracks)]
}

/** Which step each track of a walk is in. */
export function stepsByTrack(walk: OutwardWalk): Map<number, OutwardStep> {
  const map = new Map<number, OutwardStep>()
  for (const step of walk.steps) for (const t of step.tracks) map.set(t, step)
  return map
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
  walk: OutwardWalk
  stepOf: ReadonlyMap<number, OutwardStep>
  /** What's still to queue, in order, and how far it's been queued. */
  plan: Ids
  queuedTo: number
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
/** A queue change of the station's own in flight: nothing else tops up. */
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

/** The station, kept current: the map's pill and rings, up next's headers. */
export function useOutward(): OutwardStation | null {
  return useSyncExternalStore(subscribe, getOutwardStation, getOutwardStation)
}

/** The tracks played in the last hour, as the server's history has them. */
async function recentlyPlayed(now = Date.now()): Promise<Set<number>> {
  try {
    const history = (await fetch(`${API}/plays/history?scope=all&limit=100`).then((r) => r.json())) as {
      sessions?: { plays?: { recordingNodeId: number; startedAt: string }[] }[]
    }
    const recent = new Set<number>()
    for (const session of history.sessions ?? []) {
      for (const play of session.plays ?? []) if (now - Date.parse(play.startedAt) < RECENT_MS) recent.add(play.recordingNodeId)
    }
    return recent
  } catch {
    return new Set()
  }
}

const asTracks = (index: GraphIndex, ids: Ids): TrackToPlay[] => ids.map((id) => ({ id, title: index.titleOf(id) }))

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
  const recent = await recentlyPlayed()
  if (mine !== generation) return false
  const walk = outwardWalk(run.index, nodeId, { recent })
  if (!walk) return false
  const plan = walkPlan(walk, reach)
  if (plan.length === 0) return false
  const name = run.index.titleOf(nodeId)
  const first = plan.slice(0, QUEUE_AHEAD + 1)
  set({ origin: nodeId, name, reach, walk, stepOf: stepsByTrack(walk), plan, queuedTo: first.length, stopped: false, generation: mine })
  const source: QueueSource = { kind: 'outward', nodeId, name, reach }
  busy = true
  try {
    await run.playback.playTracks(asTracks(run.index, first), 0, source)
  } finally {
    busy = false
  }
  return true
}

/** The reach's control on the pill: what's queued past the playing track
 * is queued again from the same walk, as far as the new reach goes. */
export async function setOutwardReach(reach: OutwardReach): Promise<void> {
  const run = runner
  const now = station
  if (!run || !now || now.reach === reach) return
  const playing = run.playback.status.currentRecordingNodeId
  // What's been heard stays heard: everything it queued that isn't still
  // to come, and the playing track.
  const ahead = new Set(run.playback.upNext.map((e) => e.recordingNodeId))
  const heard = now.plan.slice(0, now.queuedTo).filter((t) => !ahead.has(t) || t === playing)
  const heardSet = new Set(heard)
  if (playing != null) heardSet.add(playing)
  const rest = walkPlan(now.walk, reach).filter((t) => !heardSet.has(t))
  const first = rest.slice(0, QUEUE_AHEAD)
  set({ ...now, reach, plan: [...heard, ...rest], queuedTo: heard.length + first.length, stopped: false })
  busy = true
  try {
    await run.playback.clearUpNext()
    // A stop while up next was clearing ended the station (#670): queueing
    // now would start the music again from an empty queue.
    if (first.length > 0 && station?.generation === now.generation) await run.playback.queueTracks(asTracks(run.index, first), 'end')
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
 * map stops drawing it. A start still waiting on the play history gives up,
 * so it doesn't start the music again after the stop. */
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
  for (const listener of listeners) listener()
}

/** The station's own part of the app: it holds what startOutward needs,
 * tops the queue back up to 20 ahead once fewer than 10 are left, and ends
 * the station once
 * the queue comes from somewhere else. App.tsx mounts it once, for the
 * desktop and the phone alike. */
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
    if (ahead >= REFILL_BELOW || current.queuedTo >= current.plan.length) return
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
    void playback.queueTracks(asTracks(index, more), 'end').finally(() => {
      busy = false
    })
  }, [current, source, upNext, playback, index])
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
