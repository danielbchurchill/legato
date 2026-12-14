import { useMemo } from 'react'
import type { Settings } from '../hooks/useSettings'
import { useGraph } from '../canvas/graphContext'
import {
  BALANCED_FORCE_SETTINGS,
  MAP_PRESET_IDS,
  MAP_PRESET_LABELS,
  forceSettingsFromSettings,
  forceSettingsToPartialSettings,
} from '../canvas/mapPresets'
import { nodeSizeScale, nodeSizeSettings } from '../canvas/nodeTypes'
import { EDGE_WIDTH_SCALE_DEFAULT, EDGE_WIDTH_SCALE_KEY, resolveEdgeWidthScale } from '../canvas/edgeWidth'
import { EDGE_COLOR_SETTING_PREFIX } from '../canvas/edgeTypes'
import { PEOPLE, SHOW, isOn, personRoles, shownRoles, type PeopleKey } from './mapShow'

/* What the map options hold, apart from how they're drawn: the desktop's
 * popover (MapOptions.tsx) and the phone's sheet (phone/MapOptionsSheet.tsx)
 * both lay these out, so the two can't offer different maps (#467).
 *
 * Everything here is a server setting, per library rather than per device,
 * and useSettings applies another device's change to them as it happens
 * (isSharedMapSetting), so a phone can tune the map a desktop shows. */

/** The layout presets, as the segmented control's options. */
export const MAP_LAYOUTS = MAP_PRESET_IDS.map((id) => ({ value: id, label: MAP_PRESET_LABELS[id] }))

export const MAP_SWITCHES = [
  // #668: "names", not "labels", so that "labels" on the screen only ever
  // means record labels (#679).
  { key: 'showArtistLabels', label: 'Artist names', defaultOn: true },
  // #467: credits' dots with their names off. On by default, as their
  // names always were.
  { key: 'showCreditLabels', label: 'Credit names', defaultOn: true },
  // On by default: without it every line is the same faint grey until
  // something is selected, and a first map doesn't show what joins what.
  { key: 'colourEdgesByType', label: 'Colour lines by type', defaultOn: true },
  // Legato v4 (#633): a line never passes through a dot or a label it
  // doesn't connect (DESIGN.md, "Lines keep clear"). Off turns the three
  // steps that keep it so off. The map reads it from W05 on; until then it
  // only round-trips.
  { key: 'keepLinesClear', label: 'Keep lines clear', defaultOn: true },
  { key: 'nodePositionsLocked', label: 'Lock layout', defaultOn: false },
] as const

export type MapSwitchKey = (typeof MAP_SWITCHES)[number]['key']

/** A map switch's saved value, or its default before it's ever been set. */
export function mapSwitchOn(settings: Settings, key: MapSwitchKey): boolean {
  return isOn(settings, key, MAP_SWITCHES.find((item) => item.key === key)!.defaultOn)
}

/* What each line colour on the map means, for the key in the map options.
 * Nothing else says: the colours are on the map from the first visit, and
 * a selected cluster's lines take them even with the switch off.
 *
 * One row per colour the map draws, not per link type. A band member's
 * line borrows a guest's green, and mixers, mastering engineers, session
 * players and the rest have no colour of their own yet, so they all draw in
 * the fallback (Canvas.tsx's FOCUS_EDGE_TOKEN and edgeHue). A track's line
 * to its record label draws in its own colour while the labels chip is on
 * (#679). Links to years aren't here: the map has no dot for one, so it
 * never draws them.
 *
 * `token` is the CSS colour, so the key follows the theme. `type` is the
 * link whose saved colour, from the old map settings' picker, wins over it,
 * as it does on the map. `types` are the lines the row stands for. */
export const MAP_LINES = [
  { type: 'performed_by', types: ['performed_by'], label: 'artist', token: '--color-edge-performed-by' },
  { type: 'appears_on', types: ['appears_on'], label: 'album', token: '--color-edge-appears-on' },
  { type: 'featured_artist', types: ['featured_artist', 'member_of'], label: 'guest or bandmate', token: '--color-edge-featured-artist' },
  { type: 'produced_by', types: ['produced_by'], label: 'producer', token: '--color-edge-produced-by' },
  { type: 'engineered_by', types: ['engineered_by'], label: 'engineer', token: '--color-edge-engineered-by' },
  { type: 'released_on', types: ['released_on'], label: 'label', token: '--color-edge-released-on' },
  // The map draws these in its faint fallback, which a swatch this small
  // couldn't show. The key's grey says "no colour of its own". The row
  // names the ones the map is drawing (FALLBACK_NOUNS).
  {
    type: null,
    types: ['mixed_by', 'mastered_by', 'performed_credit', 'arranged_by', 'conducted_by', 'remixed_by', 'dj_mixed_by'],
    label: 'mixer or player',
    token: '--color-ink-3',
  },
] as const

export type MapLine = (typeof MAP_LINES)[number]

/* What someone at the end of a fallback line is to the track, in the key's
 * grey row: "a track's lines lead to its mixer or player". */
const FALLBACK_NOUNS: Record<string, string> = {
  mixed_by: 'mixer',
  mastered_by: 'mastering engineer',
  performed_credit: 'player',
  arranged_by: 'arranger',
  conducted_by: 'conductor',
  remixed_by: 'remixer',
  dj_mixed_by: 'DJ mixer',
}

/** The colour of one row of the key: the library's own, if it has one. */
export function mapLineColour(settings: Settings, line: MapLine): string {
  const saved = line.type === null ? undefined : settings[`${EDGE_COLOR_SETTING_PREFIX}${line.type}`]
  return saved ?? `var(${line.token})`
}

/* #592: the key names only the lines the map can draw. A first map shows
 * no people, so it names none of their lines, but an artist of yours who
 * produced a record is an artist node (#273), and that line is drawn with
 * every role off. So the rows come from the graph itself: each kind of line
 * there is, by what's at its two ends, worked out once per fetch. An end is
 * a kind of node, or a person by the roles they hold, since a producer who
 * also mixed draws their mixing lines while producers are shown. */
export type LineEnds = ReadonlyMap<string, readonly (readonly [string, string])[]>

const KEYED_TYPES: ReadonlySet<string> = new Set(MAP_LINES.flatMap((line) => line.types))
const endsByEdges = new WeakMap<readonly object[], { byId: ReadonlyMap<number, { type: string }>; ends: LineEnds }>()

/** Each kind of line the key could name, with the pairs of ends it has. */
export function lineEnds(
  byId: ReadonlyMap<number, { type: string }>,
  edges: readonly { from_node: number; to_node: number; type: string }[],
): LineEnds {
  const known = endsByEdges.get(edges)
  if (known && known.byId === byId) return known.ends
  const roles = personRoles(edges)
  const end = (id: number): string | null => {
    const node = byId.get(id)
    if (!node) return null
    return node.type === 'credit' ? `credit:${[...(roles.get(id) ?? [])].join(',')}` : node.type
  }
  const pairs = new Map<string, Map<string, readonly [string, string]>>()
  for (const edge of edges) {
    if (!KEYED_TYPES.has(edge.type)) continue
    const from = end(edge.from_node)
    const to = end(edge.to_node)
    if (from == null || to == null) continue
    let seen = pairs.get(edge.type)
    if (!seen) pairs.set(edge.type, (seen = new Map()))
    seen.set(`${from}>${to}`, [from, to])
  }
  const ends: LineEnds = new Map([...pairs].map(([type, seen]) => [type, [...seen.values()]]))
  endsByEdges.set(edges, { byId, ends })
  return ends
}

/** The rows of the key for the map the settings draw: a row for each colour
 * with a line both of whose ends are drawn, and the grey row naming the
 * roles it stands for just now. */
export function drawnLines(settings: Settings, ends: LineEnds): { line: MapLine; label: string }[] {
  const shown = shownRoles(settings)
  const drawn = (end: string) => {
    if (end.startsWith('credit:')) return end.slice('credit:'.length).split(',').some((role) => shown.has(role as PeopleKey))
    const show = SHOW.find((item) => item.kind === end)
    return show ? isOn(settings, show.key, show.defaultOn) : true
  }
  const lineDrawn = (type: string) => (ends.get(type) ?? []).some(([from, to]) => drawn(from) && drawn(to))
  const rows: { line: MapLine; label: string }[] = []
  for (const line of MAP_LINES) {
    const types = line.types.filter(lineDrawn)
    if (types.length === 0) continue
    rows.push({ line, label: line.type === null ? orList(types.map((type) => FALLBACK_NOUNS[type]!)) : line.label })
  }
  return rows
}

const orList = (words: string[]) => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} or ${words[words.length - 1]}`)

/** The key's rows for the graph the app has loaded. */
export function useMapLines(settings: Settings): { line: MapLine; label: string }[] {
  const { byId, edges } = useGraph()
  return useMemo(() => drawnLines(settings, lineEnds(byId, edges)), [settings, byId, edges])
}

export type MapSlider = {
  key: string
  label: string
  min: number
  max: number
  step: number
  value: (settings: Settings) => number
  /** The settings a move to `value` writes, formatted as the slider steps. */
  write: (value: number) => Settings
  /** The thumb's readout, when the plain value doesn't say it. */
  format?: (value: number) => string
}

const times = (value: number) => `${value.toFixed(2)}×`

/* Spacing and the pull of related music are the presets' own axes (repel
 * and link strength). Gravity is the pull toward the middle of the map:
 * every preset holds it at balanced's 0.03, so moving it off that leaves no
 * preset selected, as the other two do. Its top is well past where the
 * map starts to crowd in on itself. Node size and line width only change
 * what's drawn, so a move never starts the physics. */
export const MAP_SLIDERS: readonly MapSlider[] = [
  {
    key: 'forceRepelStrength',
    label: 'spacing',
    min: 0,
    max: 200,
    step: 1,
    value: (s) => forceSettingsFromSettings(s).forceRepelStrength,
    write: (v) => ({ forceRepelStrength: v.toFixed(0) }),
  },
  {
    key: 'forceLinkStrength',
    label: 'pull of related music',
    min: 0,
    max: 1,
    step: 0.01,
    value: (s) => forceSettingsFromSettings(s).forceLinkStrength,
    write: (v) => ({ forceLinkStrength: v.toFixed(2) }),
  },
  {
    key: 'forceCenterStrength',
    label: 'gravity',
    min: 0,
    max: 0.2,
    step: 0.01,
    value: (s) => forceSettingsFromSettings(s).forceCenterStrength,
    write: (v) => ({ forceCenterStrength: v.toFixed(2) }),
  },
  {
    key: 'nodeSize',
    label: 'dot size',
    min: 0.5,
    max: 2,
    step: 0.05,
    value: nodeSizeScale,
    write: nodeSizeSettings,
    format: times,
  },
  {
    key: EDGE_WIDTH_SCALE_KEY,
    label: 'line width',
    min: 0.5,
    max: 3,
    step: 0.05,
    value: resolveEdgeWidthScale,
    write: (v) => ({ [EDGE_WIDTH_SCALE_KEY]: v.toFixed(2) }),
    format: times,
  },
]

/** Restore defaults: the balanced layout, the default show chips (every
 * role off, #592) and switches, and every slider back where a new library
 * starts. One write, so another device sees it land at once. */
export function mapOptionDefaults(): Settings {
  const defaults: Settings = { ...forceSettingsToPartialSettings(BALANCED_FORCE_SETTINGS) }
  for (const item of [...SHOW, ...PEOPLE, ...MAP_SWITCHES]) defaults[item.key] = String(item.defaultOn)
  Object.assign(defaults, nodeSizeSettings(1))
  defaults[EDGE_WIDTH_SCALE_KEY] = EDGE_WIDTH_SCALE_DEFAULT.toFixed(2)
  return defaults
}

const SHARED_KEYS: ReadonlySet<string> = new Set([
  ...SHOW.map((item) => item.key),
  ...PEOPLE.map((item) => item.key),
  ...MAP_SWITCHES.map((item) => item.key),
  ...Object.keys(forceSettingsToPartialSettings(BALANCED_FORCE_SETTINGS)),
  EDGE_WIDTH_SCALE_KEY,
])

/** Whether a setting is one of the map's, which another device's change
 * reaches live (useSettings). The rest wait for a reload as they always
 * have: the map/library switch, repeat or an output device changing on
 * this screen because someone moved it on another would be a surprise. */
export function isSharedMapSetting(key: string): boolean {
  return SHARED_KEYS.has(key) || key.startsWith('nodeSize:') || key.startsWith(EDGE_COLOR_SETTING_PREFIX)
}
