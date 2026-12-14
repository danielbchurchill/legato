import { useCallback, useMemo } from 'react'
import { useGraph } from '../canvas/graphContext'
import type { Settings } from '../hooks/useSettings'

/* Which kinds of node the map shows, as saved settings. The map options'
 * "show" chips toggle them, and so do the phone's chips over the map
 * (#389).
 *
 * People are the producers, engineers, mixers, players and the rest
 * credited on your records who aren't artists of yours. The app calls them
 * people: Insights, search and the map options' heading over their chips.
 * Since #592 the map shows them by role, a chip for each (PEOPLE), and draws
 * a person when any role they hold is on. Someone who is also an artist of
 * yours is one artist node (#273) and follows the artists chip. Hiding a
 * person takes them out of the physics as well (Canvas.tsx's syncGraph),
 * which the three kinds' chips don't.
 *
 * Decided 2026-12-02 (#592), from a tester's feedback: a chip per role, the
 * same on the phone, and a new map starts with artists, albums and tracks on
 * and every role off. That reverses #549, which turned the one people chip
 * on for a first map because people join one artist's cluster to another's
 * and Insights lights them up. A first map now opens on the library's own
 * music, and each kind of person is a chip away. A map that existed before
 * keeps what it showed: migration 0061 turns people on into producers and
 * engineers on, the only people the map drew until then, and people off
 * into every role off.
 *
 * Record labels joined them in #679, off by default, on a library new or
 * old (migration 0070). Like a person, a hidden label is out of the graph
 * and its physics, since a label's lines reach across every artist it put
 * out and would pull their clusters together on a map that doesn't draw it.
 * So its chip is one of the chips that decide what's in the graph (GraphChip,
 * useShownRoles), not one the reducers hide by. */
export const SHOW = [
  { key: 'showArtists', label: 'artists', defaultOn: true, kind: 'artist' },
  { key: 'showReleases', label: 'albums', defaultOn: true, kind: 'release' },
  { key: 'showTracks', label: 'tracks', defaultOn: true, kind: 'recording' },
  { key: 'showLabels', label: 'labels', defaultOn: false, kind: 'label' },
] as const

/* The role chips, and the credit lines each one covers (the server's
 * creditRoles.ts, which mapShow.spec.ts holds this to). Each is its own
 * saved setting, off until someone turns it on. */
export const PEOPLE = [
  { key: 'showProducers', label: 'producers', defaultOn: false, edges: ['produced_by'] },
  { key: 'showEngineers', label: 'engineers', defaultOn: false, edges: ['engineered_by'] },
  { key: 'showMixers', label: 'mixers', defaultOn: false, edges: ['mixed_by'] },
  { key: 'showMastering', label: 'mastering', defaultOn: false, edges: ['mastered_by'] },
  { key: 'showPlayers', label: 'players', defaultOn: false, edges: ['performed_credit'] },
  { key: 'showOtherPeople', label: 'others', defaultOn: false, edges: ['arranged_by', 'conducted_by', 'remixed_by', 'dj_mixed_by'] },
] as const

export type ShowKey = (typeof SHOW)[number]['key']
export type PeopleKey = (typeof PEOPLE)[number]['key']
/** The chips that decide which nodes are in the map's graph at all: the
 * role chips, and labels (#679). */
export type GraphChip = PeopleKey | 'showLabels'

/** A map switch's saved value, or its default before it's ever been set. */
export function isOn(settings: Settings, key: string, defaultOn: boolean): boolean {
  const raw = settings[key]
  return raw == null ? defaultOn : raw === 'true'
}

/** The role chip a credit line belongs to, by edge type. */
export const ROLE_OF: ReadonlyMap<string, PeopleKey> = new Map(PEOPLE.flatMap((role) => role.edges.map((edge) => [edge, role.key] as const)))

/** Each person's roles, as the chips that cover them, keyed by node id. */
export type PersonRoles = ReadonlyMap<number, ReadonlySet<PeopleKey>>

const rolesByEdges = new WeakMap<readonly object[], PersonRoles>()

/** Every person's roles, read from the lines that credit them (#592). The
 * graph's one GET /edges carries all of them, so this needs no request of
 * its own. Worked out once per fetch of the graph and shared: the map, the
 * map options' key and Insights all ask. */
export function personRoles(edges: readonly { to_node: number; type: string }[]): PersonRoles {
  const known = rolesByEdges.get(edges)
  if (known) return known
  const roles = new Map<number, Set<PeopleKey>>()
  for (const edge of edges) {
    const role = ROLE_OF.get(edge.type)
    if (!role) continue
    let held = roles.get(edge.to_node)
    if (!held) roles.set(edge.to_node, (held = new Set()))
    held.add(role)
  }
  rolesByEdges.set(edges, roles)
  return roles
}

/** The role chips that are on. */
export function shownRoles(settings: Settings): ReadonlySet<PeopleKey> {
  return new Set(PEOPLE.filter((role) => isOn(settings, role.key, role.defaultOn)).map((role) => role.key))
}

/** The graph's chips that are on: the role chips, and labels while their
 * chip is on (#679). */
export function shownInGraph(settings: Settings): ReadonlySet<GraphChip> {
  const shown = new Set<GraphChip>(shownRoles(settings))
  if (isOn(settings, 'showLabels', false)) shown.add('showLabels')
  return shown
}

/** The graph's chips that are on (shownInGraph), kept as one set until one
 * of them changes, so the map can depend on it without syncing on every
 * settings write. The map reads a person's roles from it, and whether it
 * takes labels in. */
export function useShownRoles(settings: Settings): ReadonlySet<GraphChip> {
  const key = [...shownInGraph(settings)].join(',')
  return useMemo(() => new Set(key === '' ? [] : (key.split(',') as GraphChip[])), [key])
}

/** Whether the map draws a person: any role they hold is on. Someone with
 * no role the map knows of is never drawn. */
export function drawsPerson(roles: ReadonlySet<PeopleKey> | undefined, shown: ReadonlySet<GraphChip>): boolean {
  if (!roles) return false
  for (const role of roles) if (shown.has(role)) return true
  return false
}

/** Whether the show chips let the map draw a node (#482). A person is drawn
 * while a role of theirs is on (#592), and a label while its chip is (#679).
 * Years and works have no chip: the map never has a place for them, so
 * they're left off by not being in the graph at all. */
export function mapDraws(settings: Settings, node: { id: number; type: string }, roles: PersonRoles): boolean {
  if (node.type === 'credit') return drawsPerson(roles.get(node.id), shownRoles(settings))
  const show = SHOW.find((item) => item.kind === node.type)
  return show ? isOn(settings, show.key, show.defaultOn) : true
}

/** mapDraws for the graph the app has loaded, for Insights. */
export function useMapDraws(settings: Settings): (node: { id: number; type: string }) => boolean {
  const { edges } = useGraph()
  const roles = personRoles(edges)
  return useCallback((node: { id: number; type: string }) => mapDraws(settings, node, roles), [settings, roles])
}
