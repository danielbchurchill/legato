// Where the map's toolbar and mini-map sit (#675): one group at the bottom
// right of the free space, on one baseline, lifting only for what the
// player's row draws, and only where it reaches them; the part of the map a
// fit or a flight frames clear of them.
import { describe, expect, it } from 'vitest'
import { computeShellLayout, idleContentWidth } from '../shell/layout'
import {
  GROUP_GAP,
  MINI_MAP_CARD_HEIGHT,
  MINI_MAP_CARD_WIDTH,
  MINI_MAP_HEIGHT,
  MINI_MAP_WIDTH,
  TOOLBAR_WIDTH,
  chromeRight,
  clearOf,
  mapChromeGroup,
  playerRowBox,
  toolbarHeight,
  type ChromeParts,
} from './mapChromeGeometry'

const at = (width: number, leftOpen: boolean, rightOpen: boolean, height = 1024) => computeShellLayout(width, height, { leftOpen, rightOpen })
const parts = (patch: Partial<ChromeParts> = {}): ChromeParts => ({ miniMap: true, row: 'player', modes: true, ...patch })

describe('the parts', () => {
  it('draws the toolbar’s 36px buttons and the mini-map’s 176 × 124 inside their 1px borders', () => {
    expect(TOOLBAR_WIDTH).toBe(1 + 4 + 36 + 4 + 1)
    expect([MINI_MAP_CARD_WIDTH, MINI_MAP_CARD_HEIGHT]).toEqual([MINI_MAP_WIDTH + 2, MINI_MAP_HEIGHT + 2])
    expect([MINI_MAP_WIDTH, MINI_MAP_HEIGHT]).toEqual([176, 124])
  })

  it('knows how tall the toolbar is, with the modes and without', () => {
    // Eight buttons and the hairline 2px apart, 4px in, inside the border.
    expect(toolbarHeight(true)).toBe(2 + 8 + 8 * 36 + 9 + 8 * 2)
    expect(toolbarHeight(false)).toBe(2 + 8 + 4 * 36 + 3 * 2)
  })

  it('takes the idle pill at its own width, narrower than the player, and its own height', () => {
    const layout = at(1440, false, false)
    const idle = playerRowBox(layout, 'idle')!
    expect(idle.right - idle.left).toBe(idleContentWidth(layout.idleParts))
    expect(idle.right - idle.left).toBeLessThan(layout.playerWidth)
    expect(layout.height - idle.top).toBe(12 + 52)
    expect(layout.height - playerRowBox(layout, 'player')!.top).toBe(12 + 72)
    expect(playerRowBox(layout, 'none')).toBeNull()
  })
})

describe('the group', () => {
  it('sits 12px from the window’s right edge and the bottom, the mini-map immediately left of the toolbar', () => {
    // 1440 with nothing open: the player is 394–1114, well clear.
    const layout = at(1440, false, false)
    const group = mapChromeGroup(layout, parts())
    expect([group.right, group.bottom]).toEqual([12, 12])
    expect(group.toolbar).toEqual({ left: 1440 - 12 - 46, right: 1428, top: 1012 - toolbarHeight(true), bottom: 1012 })
    expect(group.miniMap).toEqual({ left: 1382 - GROUP_GAP - 178, right: 1382 - GROUP_GAP, top: 1012 - 126, bottom: 1012 })
  })

  it('sits 12px from the details panel’s own edge, not from the gap beside it', () => {
    const layout = at(1440, false, true)
    const panelEdge = 1440 - 12 - layout.rightPanelWidth
    expect(chromeRight(layout)).toBe(1440 - panelEdge + 12)
    expect(mapChromeGroup(layout, parts()).toolbar.right).toBe(panelEdge - 12)
  })

  it('lifts clear of the player only where the player reaches it, both parts on one baseline', () => {
    // The details panel open at 1440: the player (204–924) reaches the
    // mini-map (824–1002), so the group lifts 12px over the player's 72.
    const layout = at(1440, false, true)
    const lifted = mapChromeGroup(layout, parts())
    expect(lifted.bottom).toBe(12 + 72 + 12)
    expect(lifted.miniMap!.bottom).toBe(lifted.toolbar.bottom)
    // Without the mini-map the toolbar alone is clear of it.
    expect(mapChromeGroup(layout, parts({ miniMap: false })).bottom).toBe(12)
  })

  it('lifts for the idle pill by just enough, and not where the pill doesn’t reach', () => {
    // Details open at 1440: the idle pill is about 330 wide at the player's
    // centre, 160px short of the group.
    expect(mapChromeGroup(at(1440, false, true), parts({ row: 'idle' })).bottom).toBe(12)
    // Both panels open at 1440: it reaches the mini-map, and the group sits
    // 12px over its 52px.
    expect(mapChromeGroup(at(1440, true, true), parts({ row: 'idle' })).bottom).toBe(12 + 52 + 12)
  })

  it('never lifts with nothing in the player’s row', () => {
    for (const [left, right] of [
      [false, false],
      [true, false],
      [false, true],
      [true, true],
    ] as const) {
      expect(mapChromeGroup(at(1100, left, right), parts({ row: 'none' })).bottom).toBe(12)
    }
  })

  it('lifts when the player comes within 12px of it, not only when they overlap', () => {
    const layout = at(1440, false, false)
    const player = playerRowBox(layout, 'player')!
    const group = mapChromeGroup(layout, parts())
    // Push the window until the group is 11px, then 12px, from the player.
    const within = { ...layout, width: player.right + 11 + (1440 - group.miniMap!.left) }
    const clear = { ...layout, width: player.right + 12 + (1440 - group.miniMap!.left) }
    expect(mapChromeGroup(within, parts()).bottom).toBe(96)
    expect(mapChromeGroup(clear, parts()).bottom).toBe(12)
  })
})

describe('the map framed clear of it', () => {
  const area = { left: 68, right: 1440, top: 72, bottom: 1024 - 96 }

  it('leaves the area alone when nothing is in its way', () => {
    expect(clearOf(area, [{ left: 1500, right: 1600, top: 0, bottom: 100 }])).toEqual(area)
    expect(clearOf(area, [])).toEqual(area)
  })

  it('moves its right edge left of a tall part and its bottom over a wide one, 12px clear, whichever leaves more', () => {
    const group = mapChromeGroup(at(1440, false, false), parts())
    const clear = clearOf(area, [group.toolbar, group.miniMap!])
    // The toolbar by its left, the mini-map by its top.
    expect(clear).toEqual({ ...area, right: group.toolbar.left - 12, bottom: group.miniMap!.top - 12 })
  })

  it('moves only its right edge for the toolbar alone', () => {
    const group = mapChromeGroup(at(1440, false, false), parts({ miniMap: false }))
    expect(clearOf(area, [group.toolbar])).toEqual({ ...area, right: group.toolbar.left - 12 })
  })

  it('takes the whole group by its left where that leaves more', () => {
    // A tall, narrow part over a short bottom margin: cutting the bottom
    // would cost far more than the width.
    const tall = { left: 1300, right: 1400, top: 100, bottom: 1000 }
    const short = { left: 1200, right: 1290, top: 800, bottom: 1000 }
    expect(clearOf(area, [tall, short])).toEqual({ ...area, right: 1188 })
  })
})
