import { describe, expect, it } from 'vitest'
import { BALANCED_FORCE_SETTINGS, MAP_PRESETS, matchPreset, forceSettingsFromSettings } from '../canvas/mapPresets'
import { NODE_TYPES, nodeSizeSettingKey, resolveNodeSizeMultipliers } from '../canvas/nodeTypes'
import { resolveEdgeWidthScale } from '../canvas/edgeWidth'
import {
  MAP_LINES,
  MAP_SLIDERS,
  MAP_SWITCHES,
  drawnLines,
  isSharedMapSetting,
  lineEnds,
  mapLineColour,
  mapOptionDefaults,
  mapSwitchOn,
} from './mapOptionSettings'
import { edgeTypes } from '../canvas/edgeTypes'
import { PEOPLE, ROLE_OF, isOn, mapDraws, personRoles } from './mapShow'

const slider = (label: string) => MAP_SLIDERS.find((s) => s.label === label)!

describe('the map options (#467)', () => {
  it('puts producer labels beside artist labels, on by default as they always were', () => {
    const keys = MAP_SWITCHES.map((s) => s.key)
    expect(keys.indexOf('showCreditLabels')).toBe(keys.indexOf('showArtistLabels') + 1)
    expect(isOn({}, 'showCreditLabels', MAP_SWITCHES[1].defaultOn)).toBe(true)
  })

  it('has a slider for gravity, node size and line width beside the two forces', () => {
    expect(MAP_SLIDERS.map((s) => s.label)).toEqual(['spacing', 'pull of related music', 'gravity', 'dot size', 'line width'])
  })

  it('reads and writes gravity as the center force, in the steps the presets write', () => {
    const gravity = slider('gravity')
    expect(gravity.value({})).toBe(BALANCED_FORCE_SETTINGS.forceCenterStrength)
    expect(gravity.write(0.12)).toEqual({ forceCenterStrength: '0.12' })
    expect(gravity.value({ forceCenterStrength: '0.12' })).toBe(0.12)
    // Every preset's gravity is a stop on the slider.
    for (const preset of Object.values(MAP_PRESETS)) {
      const stops = Math.round((preset.forceCenterStrength - gravity.min) / gravity.step)
      expect(gravity.min + stops * gravity.step).toBeCloseTo(preset.forceCenterStrength)
    }
  })

  it('moves gravity off a preset leaving no preset selected, as the other two forces do', () => {
    expect(matchPreset(forceSettingsFromSettings({}))).toBe('balanced')
    expect(matchPreset(forceSettingsFromSettings(slider('gravity').write(0.1)))).toBeNull()
  })

  it('sizes every kind of node with one slider', () => {
    const written = slider('dot size').write(1.4)
    expect(Object.values(resolveNodeSizeMultipliers(written))).toEqual(NODE_TYPES.map(() => 1.4))
    expect(slider('dot size').value(written)).toBeCloseTo(1.4)
  })

  it('scales the line width with its own setting', () => {
    const written = slider('line width').write(2.25)
    expect(resolveEdgeWidthScale(written)).toBe(2.25)
    expect(slider('line width').value(written)).toBe(2.25)
  })

  it('starts every slider inside its range', () => {
    for (const s of MAP_SLIDERS) {
      const value = s.value({})
      expect(value).toBeGreaterThanOrEqual(s.min)
      expect(value).toBeLessThanOrEqual(s.max)
    }
  })

  it('restores the defaults of all four new options with everything else, in one write', () => {
    const changed = {
      ...slider('gravity').write(0.15),
      ...slider('dot size').write(1.8),
      ...slider('line width').write(2.5),
      showCreditLabels: 'false',
      forceRepelStrength: '20',
    }
    const restored = { ...changed, ...mapOptionDefaults() }
    expect(slider('gravity').value(restored)).toBe(BALANCED_FORCE_SETTINGS.forceCenterStrength)
    expect(slider('dot size').value(restored)).toBe(1)
    expect(slider('line width').value(restored)).toBe(1)
    expect(isOn(restored, 'showCreditLabels', true)).toBe(true)
    expect(matchPreset(forceSettingsFromSettings(restored))).toBe('balanced')
    expect(restored).toMatchObject({
      showArtists: 'true',
      showProducers: 'false',
      showPlayers: 'false',
      showArtistLabels: 'true',
      colourEdgesByType: 'true',
      nodePositionsLocked: 'false',
    })
    // Every role goes back off with the rest, in the same write (#592), and
    // so do labels (#679).
    for (const role of PEOPLE) expect(mapOptionDefaults()[role.key], role.key).toBe('false')
    expect(mapOptionDefaults().showLabels).toBe('false')
    expect(isSharedMapSetting('showLabels')).toBe(true)
    expect(isSharedMapSetting(nodeSizeSettingKey('label'))).toBe(true)
    expect(mapOptionDefaults()).not.toHaveProperty('showCreditNodes')
  })

  // #592: a first map shows the library's own music, in colour, and no
  // people until a role chip is turned on. Lines stay coloured by kind.
  it('draws no people and colours the lines until someone changes either', () => {
    const quinn = { id: 75, type: 'credit' }
    const roles = personRoles([{ to_node: 75, type: 'produced_by' }])
    expect(mapDraws({}, quinn, roles)).toBe(false)
    expect(mapDraws({}, { id: 1, type: 'artist' }, roles)).toBe(true)
    expect(mapSwitchOn({}, 'colourEdgesByType')).toBe(true)
    expect(mapDraws({ showProducers: 'true' }, quinn, roles)).toBe(true)
    expect(mapSwitchOn({ colourEdgesByType: 'false' }, 'colourEdgesByType')).toBe(false)
    expect(mapSwitchOn({}, 'nodePositionsLocked')).toBe(false)
  })

  it('keys every line colour the map draws, and follows a colour the library saved', () => {
    expect(MAP_LINES.map((line) => line.label)).toEqual(['artist', 'album', 'guest or bandmate', 'producer', 'engineer', 'label', 'mixer or player'])
    const producer = MAP_LINES.find((line) => line.type === 'produced_by')!
    expect(mapLineColour({}, producer)).toBe('var(--color-edge-produced-by)')
    expect(mapLineColour({ 'edgeColor:produced_by': '#7766ea' }, producer)).toBe('#7766ea')
    // Every curated colour the map can draw has a row: the link to a year
    // aside, which it never draws. A label's is drawn since #679.
    const keyed = new Set<string>(MAP_LINES.flatMap((line) => (line.type ? [line.type] : [])))
    for (const { type } of edgeTypes()) {
      if (type === 'released_in') continue
      expect(keyed.has(type), type).toBe(true)
    }
    // And every credit line is in a row, the ones without a colour of their
    // own in the grey one.
    const rowed = new Set<string>(MAP_LINES.flatMap((line) => line.types))
    for (const type of ROLE_OF.keys()) expect(rowed.has(type), type).toBe(true)
  })

  // Legato v4 (#633): "Keep lines clear" is the library's, like the other
  // switches, so both layouts list it, Restore defaults turns it back on,
  // and another device's change reaches this one live.
  it('lists Keep lines clear after Colour lines by type, on by default and shared like the rest', () => {
    const keys = MAP_SWITCHES.map((s) => s.key)
    expect(keys).toEqual(['showArtistLabels', 'showCreditLabels', 'colourEdgesByType', 'keepLinesClear', 'nodePositionsLocked'])
    expect(MAP_SWITCHES.find((s) => s.key === 'keepLinesClear')?.label).toBe('Keep lines clear')
    expect(mapSwitchOn({}, 'keepLinesClear')).toBe(true)
    expect(mapSwitchOn({ keepLinesClear: 'false' }, 'keepLinesClear')).toBe(false)
    expect(mapOptionDefaults().keepLinesClear).toBe('true')
    expect({ keepLinesClear: 'false', ...mapOptionDefaults() }.keepLinesClear).toBe('true')
    expect(isSharedMapSetting('keepLinesClear')).toBe(true)
  })

  it("shares the map's settings live, and nothing else", () => {
    for (const key of Object.keys(mapOptionDefaults())) expect(isSharedMapSetting(key)).toBe(true)
    expect(isSharedMapSetting(nodeSizeSettingKey('credit'))).toBe(true)
    expect(isSharedMapSetting('edgeColor:produced_by')).toBe(true)
    for (const key of ['viewMode', 'repeatMode', 'audioDevice', 'replaygainMode', 'enrichmentEnabled', 'reducedMotionForced']) {
      expect(isSharedMapSetting(key)).toBe(false)
    }
  })
})

// #592: the key names only the lines the map can draw.
describe("the key to the line colours (#592)", () => {
  // Harbour Lights (1) has track 11 on album 21. Mara Quinn (75) produced
  // it and mixed track 12, Leo Park (92) plays on it, and Velvet Signals (2),
  // an artist of yours, produced track 12 and is in a band with Harbour
  // Lights.
  const nodes = new Map(
    [
      [1, 'artist'],
      [2, 'artist'],
      [11, 'recording'],
      [12, 'recording'],
      [21, 'release'],
      [75, 'credit'],
      [92, 'credit'],
      [81, 'label'],
    ].map(([id, type]) => [id as number, { type: type as string }]),
  )
  const edges = [
    [11, 1, 'performed_by'],
    [12, 1, 'performed_by'],
    [11, 21, 'appears_on'],
    [11, 75, 'produced_by'],
    [12, 75, 'mixed_by'],
    [11, 92, 'performed_credit'],
    [12, 2, 'produced_by'],
    [2, 1, 'member_of'],
    [11, 81, 'released_on'],
  ].map(([from, to, type]) => ({ from_node: from as number, to_node: to as number, type: type as string }))
  const ends = lineEnds(nodes, edges)
  const rows = (settings: Record<string, string>) => drawnLines(settings, ends).map((row) => row.label)

  it("names no person's line on a first map, but a producer who is an artist of yours draws one", () => {
    // Velvet Signals' producer line is drawn with every role off (#273).
    expect(rows({})).toEqual(['artist', 'album', 'guest or bandmate', 'producer'])
    expect(rows({ showArtists: 'false' })).toEqual(['album'])
  })

  it('names the grey lines by the roles drawing them, and a role the person holds beside a shown one', () => {
    expect(rows({ showPlayers: 'true' })).toEqual(['artist', 'album', 'guest or bandmate', 'producer', 'player'])
    // Mara Quinn is drawn as a producer, and her mixing line with her.
    expect(rows({ showProducers: 'true', showPlayers: 'true' }).at(-1)).toBe('mixer or player')
    expect(rows({ showMixers: 'true' }).at(-1)).toBe('mixer')
  })

  it('names nothing for lines whose tracks are hidden, and nothing at all when no line can be drawn', () => {
    expect(rows({ showTracks: 'false', showProducers: 'true', showPlayers: 'true' })).toEqual(['guest or bandmate'])
    expect(rows({ showTracks: 'false', showArtists: 'false' })).toEqual([])
  })

  // #679: a track's line to its record label, once the labels chip is on.
  it("names a label's line while labels are shown", () => {
    expect(rows({ showLabels: 'true' })).toEqual(['artist', 'album', 'guest or bandmate', 'producer', 'label'])
    expect(rows({ showLabels: 'true', showTracks: 'false' })).not.toContain('label')
  })

  it('works the ends out once per fetch of the graph', () => {
    expect(lineEnds(nodes, edges)).toBe(ends)
    expect(lineEnds(new Map(nodes), edges)).not.toBe(ends)
  })
})
