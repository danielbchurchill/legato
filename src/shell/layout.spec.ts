import { describe, expect, it } from 'vitest'
import tokensCss from '../styles/tokens.css?raw'
import {
  CAPSULE_MIN_WIDTH,
  DETAILS_WIDE,
  GRIP_WIDTH,
  INSET,
  PANEL_LIMITS,
  PLAYER_MIN_WIDTH,
  RIGHT_PANEL_WIDTH,
  STAGE_MIN,
  capsuleContentWidth,
  capsuleParts,
  computeShellLayout,
  drawnPanelWidths,
  idleContentWidth,
  idleParts,
  panelDragMax,
  panelOpen,
  playerContentWidth,
  playerParts,
  underPanel,
  type ShellLayout,
} from './layout'

describe('computeShellLayout', () => {
  it('centres on the window when only the rail is showing', () => {
    const layout = computeShellLayout(1440, 1024, { leftOpen: false, rightOpen: false })
    expect(layout.leftOccupancy).toBe(68)
    expect(layout.rightOccupancy).toBe(0)
    expect(layout.free).toBe(1372)
    expect(layout.cx).toBe(754)
    expect(layout.capsuleWidth).toBe(520)
    expect(layout.playerWidth).toBe(720)
    expect(layout.playerCx).toBe(754)
  })

  it('takes both panels out of the free space and centres between them', () => {
    const layout = computeShellLayout(1440, 1024, { leftOpen: true, rightOpen: true })
    expect(layout.leftOccupancy).toBe(396)
    expect(layout.rightOccupancy).toBe(380)
    expect(layout.free).toBe(664)
    expect(layout.cx).toBe((396 + 1060) / 2)
    // min(720, 664 - 48)
    expect(layout.playerWidth).toBe(616)
    expect(layout.playerParts.titleWidth).toBe(180)
  })

  it('never reports a negative width for a window narrower than its panels', () => {
    const layout = computeShellLayout(600, 600, { leftOpen: true, rightOpen: true })
    expect(layout.free).toBe(0)
    // Both hold at their narrowest instead: the player at the transport's
    // width (#293), the capsule at its icons (#308).
    expect(layout.capsuleWidth).toBe(CAPSULE_MIN_WIDTH)
    expect(layout.playerWidth).toBe(PLAYER_MIN_WIDTH)
  })

  // #288: the right panel runs to the bottom inset like the left one, so
  // what keeps it clear of the player is the player staying out of its
  // column, not the panel stopping short above it.
  it('lays the shell out the same whether or not a track is playing', () => {
    const idle = computeShellLayout(1440, 1024, { leftOpen: true, rightOpen: true })
    // @ts-expect-error playback isn't a layout input, so nothing can move when it starts or stops
    const playing = computeShellLayout(1440, 1024, { leftOpen: true, rightOpen: true, playerVisible: true })
    expect(playing).toEqual(idle)
    expect(idle).not.toHaveProperty('rightPanelBottom')
  })

  it('keeps the player 32px clear of the right panel at the narrowest desktop window', () => {
    // tauri.conf.json's minWidth, with both panels open: the tightest the app gets.
    const layout = computeShellLayout(1100, 700, { leftOpen: true, rightOpen: true })
    const panelLeft = 1100 - INSET - RIGHT_PANEL_WIDTH
    expect(layout.playerWidth).toBe(276)
    expect(panelLeft - (layout.playerCx + layout.playerWidth / 2)).toBe(32)
  })

  it('never puts the player under the right panel while the transport fits beside it', () => {
    for (const leftOpen of [false, true]) {
      const narrowest = computeShellLayout(0, 0, { leftOpen, rightOpen: true })
      // From the narrowest window whose free space holds the transport and its margins, up to a wide monitor.
      const first = narrowest.leftOccupancy + narrowest.rightOccupancy + 48 + PLAYER_MIN_WIDTH
      for (let width = first; width <= 3840; width += 2) {
        const layout = computeShellLayout(width, 900, { leftOpen, rightOpen: true })
        const playerRight = layout.playerCx + layout.playerWidth / 2
        const panelLeft = width - INSET - RIGHT_PANEL_WIDTH
        expect(playerRight, `width ${width}, left ${leftOpen ? 'open' : 'closed'}`).toBeLessThanOrEqual(panelLeft - 32)
      }
    }
  })
})

// #293: the bar narrows with the free space, and what it holds gives way in
// a fixed order, down to previous, play/pause and next. #670's stop goes
// after queue and volume, before the cover, so the desktop's narrowest
// window keeps the cover.
describe('the player as its bar narrows', () => {
  const full = { cover: true, titleWidth: 180, shuffleAndRepeat: true, stop: true, waveformBars: 56, queueAndVolume: true }
  const compact = { ...full, titleWidth: 112, waveformBars: 24 }
  const noTitle = { ...compact, titleWidth: 0 }
  const noQueueOrVolume = { ...noTitle, queueAndVolume: false }
  const noStop = { ...noQueueOrVolume, stop: false }
  const noCover = { ...noStop, cover: false }
  const transportOnly = { ...noCover, shuffleAndRepeat: false, waveformBars: 0 }

  // With both panels open, the bar is the window less 824px, so each part
  // drops out at a window width as well as a bar width.
  it.each([
    [1544, 720, full],
    [1438, 614, full],
    [1437, 613, compact],
    [1328, 504, compact],
    [1327, 503, noTitle],
    [1202, 378, noTitle],
    [1201, 377, noQueueOrVolume],
    [1122, 298, noQueueOrVolume],
    [1121, 297, noStop],
    [1100, 276, noStop],
    [1088, 264, noStop],
    [1087, 263, noCover],
    [1026, 202, noCover],
    [1025, 201, transportOnly],
    [958, 134, transportOnly],
  ])('a %ipx window with both panels open has a %ipx bar', (windowWidth, bar, parts) => {
    const layout = computeShellLayout(windowWidth, 900, { leftOpen: true, rightOpen: true })
    expect(layout.playerWidth).toBe(bar)
    expect(layout.playerParts).toEqual(parts)
  })

  it("counts stop in the transport's width, after next and before repeat", () => {
    // Shuffle 28, previous 30, play 34, next 30, stop 28 and repeat 28, 6px apart.
    const transport = 28 + 30 + 34 + 30 + 28 + 28 + 5 * 6
    // With 24 bars the transport is the middle column's wider half, so stop
    // costs its 28px and a gap; with 56 the scrubber is, and it costs nothing.
    expect(playerContentWidth(noQueueOrVolume) - playerContentWidth(noStop)).toBe(28 + 6)
    expect(playerContentWidth(noQueueOrVolume)).toBe(1 + 12 + 48 + 14 + transport + 14 + 1)
    expect(playerContentWidth(full)).toBe(playerContentWidth({ ...full, stop: false }))
  })

  it('fits everything it shows at every bar width', () => {
    for (let width = PLAYER_MIN_WIDTH; width <= 720; width++) {
      expect(playerContentWidth(playerParts(width)), `bar ${width}`).toBeLessThanOrEqual(width)
    }
  })

  it('stops narrowing at the transport, in the window, however narrow the window', () => {
    // Previous 30, play 34 and next 30, 6px apart, inside the bar's padding and border.
    expect(PLAYER_MIN_WIDTH).toBe(1 + 12 + 30 + 6 + 34 + 6 + 30 + 14 + 1)
    for (const leftOpen of [false, true]) {
      for (const rightOpen of [false, true]) {
        // From a small phone up to a wide monitor.
        for (let width = 320; width <= 3840; width += 2) {
          const layout = computeShellLayout(width, 900, { leftOpen, rightOpen })
          const label = `width ${width}, left ${leftOpen}, right ${rightOpen}`
          expect(layout.playerWidth, label).toBeGreaterThanOrEqual(PLAYER_MIN_WIDTH)
          expect(layout.playerCx - layout.playerWidth / 2, label).toBeGreaterThanOrEqual(INSET)
          expect(layout.playerCx + layout.playerWidth / 2, label).toBeLessThanOrEqual(width - INSET)
        }
      }
    }
  })

  it("holds at the transport's width in the issue's 900px browser window", () => {
    // Both panels open left 76px of bar before #293, and the transport was cut off.
    const layout = computeShellLayout(900, 700, { leftOpen: true, rightOpen: true })
    expect(layout.playerWidth).toBe(PLAYER_MIN_WIDTH)
    expect(layout.playerParts).toEqual(transportOnly)
  })
})

const PANELS = [
  { leftOpen: false, rightOpen: false },
  { leftOpen: true, rightOpen: false },
  { leftOpen: false, rightOpen: true },
  { leftOpen: true, rightOpen: true },
]

/* The glass either side of the free space: the rail or the left panel, and
 * the right panel or the window's inset edge. */
function panelEdges(layout: ShellLayout, rightOpen: boolean) {
  return { left: layout.leftOccupancy, right: layout.width - INSET - (rightOpen ? RIGHT_PANEL_WIDTH : 0) }
}

// #308: the capsule gives way the way the player does, down to the switch's
// icons and the magnifier.
describe('the capsule as it narrows', () => {
  const full = { switchLabels: true, searchLabel: 'full', searchShortcut: true }
  const short = { ...full, searchLabel: 'short' }
  const noShortcut = { ...short, searchShortcut: false }
  const magnifier = { ...noShortcut, searchLabel: null }
  const icons = { ...magnifier, switchLabels: false }

  // With both panels open the capsule is the window less 824px, up to 520.
  it.each([
    [1440, 520, full],
    [1314, 490, full],
    [1313, 489, short],
    [1188, 364, short],
    [1187, 363, noShortcut],
    [1127, 303, noShortcut],
    [1126, 302, magnifier],
    [1100, 276, magnifier],
    [1071, 247, magnifier],
    [1070, 246, icons],
    [959, 135, icons],
    [900, 135, icons],
  ])('a %ipx window with both panels open has a %ipx capsule', (windowWidth, capsule, parts) => {
    const layout = computeShellLayout(windowWidth, 900, { leftOpen: true, rightOpen: true })
    expect(layout.capsuleWidth).toBe(capsule)
    expect(layout.capsuleParts).toEqual(parts)
  })

  it('fits everything it shows at every capsule width', () => {
    for (let width = CAPSULE_MIN_WIDTH; width <= 520; width++) {
      expect(capsuleContentWidth(capsuleParts(width)), `capsule ${width}`).toBeLessThanOrEqual(width)
    }
  })

  it("adds the labelled switch up from Tabs' sizes, with room to spare for its text", () => {
    // Each segment is 14px either side of an 18px icon, 6px from its label ("map" 28, "library" 41), in the 2px well.
    const labelledSwitch = 2 + (14 + 18 + 6 + 28 + 14) + 2 + (14 + 18 + 6 + 41 + 14) + 2
    expect(capsuleContentWidth(magnifier)).toBe(1 + 6 + labelledSwitch + 10 + 1 + 10 + (18 + 10) + 8 + 1 + 3)
  })

  it('stops narrowing at its icons, in the window, however narrow the window', () => {
    // Two 32px segments in the switch's well, the divider, the magnifier, and the padding, gaps and border around them.
    // No text, so no slack for it.
    expect(CAPSULE_MIN_WIDTH).toBe(1 + 6 + (2 + 32 + 2 + 32 + 2) + 10 + 1 + 10 + (18 + 10) + 8 + 1)
    for (const panels of PANELS) {
      for (let width = 320; width <= 3840; width += 2) {
        const layout = computeShellLayout(width, 900, panels)
        const label = `width ${width}, ${JSON.stringify(panels)}`
        expect(layout.capsuleWidth, label).toBeGreaterThanOrEqual(CAPSULE_MIN_WIDTH)
        expect(layout.capsuleCx - layout.capsuleWidth / 2, label).toBeGreaterThanOrEqual(INSET)
        expect(layout.capsuleCx + layout.capsuleWidth / 2, label).toBeLessThanOrEqual(width - INSET)
      }
    }
  })

  it('never covers a panel at the desktop minimum or wider', () => {
    for (const panels of PANELS) {
      for (let width = 1100; width <= 3840; width += 2) {
        const layout = computeShellLayout(width, 900, panels)
        const edges = panelEdges(layout, panels.rightOpen)
        const label = `width ${width}, ${JSON.stringify(panels)}`
        expect(layout.capsuleCx - layout.capsuleWidth / 2, label).toBeGreaterThanOrEqual(edges.left)
        expect(layout.capsuleCx + layout.capsuleWidth / 2, label).toBeLessThanOrEqual(edges.right)
      }
    }
  })
})

// #308: with nothing loaded, the idle pill takes the bar's width as its
// limit and the bar's centre as its own, so it gives way where the bar does.
describe('the idle player as the bar narrows', () => {
  const full = { sentence: true, buttonLabel: true, shortcut: true }
  const noShortcut = { ...full, shortcut: false }
  const buttonAlone = { ...noShortcut, sentence: false }
  const iconAlone = { ...buttonAlone, buttonLabel: false }

  it.each([
    [1440, 616, full],
    [1152, 328, full],
    [1151, 327, noShortcut],
    [1100, 276, noShortcut],
    [1096, 272, noShortcut],
    [1095, 271, buttonAlone],
    [980, 156, buttonAlone],
    [979, 155, iconAlone],
    [900, 134, iconAlone],
  ])('a %ipx window with both panels open gives it a %ipx bar', (windowWidth, bar, parts) => {
    const layout = computeShellLayout(windowWidth, 900, { leftOpen: true, rightOpen: true })
    expect(layout.playerWidth).toBe(bar)
    expect(layout.idleParts).toEqual(parts)
  })

  it('fits everything it shows at every bar width', () => {
    for (let width = PLAYER_MIN_WIDTH; width <= 720; width++) {
      expect(idleContentWidth(idleParts(width)), `bar ${width}`).toBeLessThanOrEqual(width)
    }
  })

  it("adds the button up from Button's sizes, with room to spare for its text", () => {
    // 10px, the 16px icon, 6px, "Shuffle library" (89) and 14px, inside the pill's 8px padding and border.
    expect(idleContentWidth(buttonAlone)).toBe(1 + 8 + (10 + 16 + 6 + 89 + 14) + 8 + 1 + 3)
    // The space keycap: Kbd's border and 5px either side of "space" (32).
    expect(idleContentWidth(full) - idleContentWidth(noShortcut)).toBe(12 + (1 + 5 + 32 + 5 + 1))
  })

  it("stays inside the bar's box, so in the window, however narrow the window", () => {
    // The button's icon in a circle as wide as the pill is tall.
    expect(idleContentWidth(iconAlone)).toBe(52)
    for (const panels of PANELS) {
      for (let width = 320; width <= 3840; width += 2) {
        const layout = computeShellLayout(width, 900, panels)
        const half = idleContentWidth(layout.idleParts) / 2
        const label = `width ${width}, ${JSON.stringify(panels)}`
        expect(layout.playerCx - half, label).toBeGreaterThanOrEqual(layout.playerCx - layout.playerWidth / 2)
        expect(layout.playerCx + half, label).toBeLessThanOrEqual(layout.playerCx + layout.playerWidth / 2)
        expect(layout.playerCx - half, label).toBeGreaterThanOrEqual(INSET)
        expect(layout.playerCx + half, label).toBeLessThanOrEqual(width - INSET)
      }
    }
  })

  it('never overlaps a panel at the desktop minimum or wider', () => {
    // Before #308 it was a fixed 324px on cx, and at 1100 with both panels open it touched the left panel.
    for (const panels of PANELS) {
      for (let width = 1100; width <= 3840; width += 2) {
        const layout = computeShellLayout(width, 900, panels)
        const edges = panelEdges(layout, panels.rightOpen)
        const half = idleContentWidth(layout.idleParts) / 2
        const label = `width ${width}, ${JSON.stringify(panels)}`
        expect(layout.playerCx - half, label).toBeGreaterThanOrEqual(edges.left)
        expect(layout.playerCx + half, label).toBeLessThanOrEqual(edges.right)
      }
    }
  })
})

// #308: the capsule's centre can leave cx to keep it in the window, and the
// palette opens over the capsule, wherever that puts it.
describe('the search palette', () => {
  it('opens over the capsule, inside the window, in every panel state', () => {
    for (const panels of PANELS) {
      for (let width = 320; width <= 3840; width += 2) {
        const layout = computeShellLayout(width, 900, panels)
        const label = `width ${width}, ${JSON.stringify(panels)}`
        const half = layout.paletteWidth / 2
        expect(layout.paletteCx - half, label).toBeGreaterThanOrEqual(INSET)
        expect(layout.paletteCx + half, label).toBeLessThanOrEqual(width - INSET)
        // It covers the capsule, and centres on it whenever the window has the room.
        expect(layout.paletteCx - half, label).toBeLessThanOrEqual(layout.capsuleCx - layout.capsuleWidth / 2)
        expect(layout.paletteCx + half, label).toBeGreaterThanOrEqual(layout.capsuleCx + layout.capsuleWidth / 2)
        if (layout.capsuleCx - half >= INSET && layout.capsuleCx + half <= width - INSET) {
          expect(layout.paletteCx, label).toBe(layout.capsuleCx)
        }
      }
    }
  })

  // Legato v4 (#641): one column, at most 640px, as DeskSearch draws it.
  it('is at most 640px wide, and the window less its insets under that', () => {
    expect(computeShellLayout(1440, 900, { leftOpen: true, rightOpen: true }).paletteWidth).toBe(640)
    expect(computeShellLayout(664, 900, { leftOpen: false, rightOpen: false }).paletteWidth).toBe(640)
    expect(computeShellLayout(600, 900, { leftOpen: false, rightOpen: false }).paletteWidth).toBe(600 - 2 * INSET)
  })

  it("follows the capsule where the capsule leaves the free space's centre", () => {
    // Only the left panel open: under 555px the capsule's floor would leave the window on cx.
    const layout = computeShellLayout(500, 900, { leftOpen: true, rightOpen: false })
    expect(layout.capsuleCx).toBeLessThan(layout.cx)
    expect(layout.paletteWidth).toBe(500 - 2 * INSET)
    expect(layout.paletteCx).toBe(250)
  })
})

// #424: the out-of-date notice and the release pill hang under the capsule.
// A panel draws over anything that reaches under it, which cut the notice
// off at the desktop app's narrowest window with both panels open.
describe('what hangs under the capsule', () => {
  it('stays off the panels, inside the window and no wider than the palette, and is never narrower than the capsule', () => {
    for (const panels of PANELS) {
      for (let width = 320; width <= 3840; width += 2) {
        const layout = computeShellLayout(width, 900, panels)
        const label = `width ${width}, ${JSON.stringify(panels)}`
        const half = layout.underCapsuleWidth / 2
        expect(layout.underCapsuleWidth, label).toBeGreaterThanOrEqual(layout.capsuleWidth)
        expect(layout.underCapsuleWidth, label).toBeLessThanOrEqual(layout.paletteWidth)
        expect(layout.capsuleCx - half, label).toBeGreaterThanOrEqual(INSET)
        expect(layout.capsuleCx + half, label).toBeLessThanOrEqual(width - INSET)
        // Off the panels wherever the capsule is.
        if (layout.capsuleWidth > CAPSULE_MIN_WIDTH) {
          expect(layout.capsuleCx - half, label).toBeGreaterThanOrEqual(layout.leftOccupancy)
          expect(layout.capsuleCx + half, label).toBeLessThanOrEqual(width - layout.rightOccupancy)
        }
      }
    }
  })

  it("is the capsule's width at the desktop app's narrowest window with both panels open", () => {
    const layout = computeShellLayout(1100, 700, { leftOpen: true, rightOpen: true })
    expect(layout.underCapsuleWidth).toBe(layout.capsuleWidth)
    expect(layout.underCapsuleWidth).toBe(layout.free - 48)
  })

  it('is as wide as the palette when the panels leave room, and the free space allows otherwise', () => {
    for (const panels of PANELS.slice(0, 3)) {
      expect(computeShellLayout(1440, 900, panels).underCapsuleWidth).toBe(640)
    }
    // Both open: 1440 - 396 - 380 = 664 of free space.
    expect(computeShellLayout(1440, 900, { leftOpen: true, rightOpen: true }).underCapsuleWidth).toBe(616)
  })
})

// #634: both side panels resize by their inner edge (DESIGN.md "Legato v4" ›
// Panels). The layout takes the widths they were dragged to and draws them
// as wide as the window allows.
describe('resizable panels', () => {
  const both = { leftOpen: true, rightOpen: true }

  function token(name: string): number {
    const value = tokensCss.match(new RegExp(`\\s${name}:\\s*(\\d+)px;`))?.[1]
    if (value == null) throw new Error(`tokens.css has no ${name}`)
    return Number(value)
  }

  it('has the limits tokens.css names', () => {
    expect(PANEL_LIMITS.left).toEqual({
      min: token('--left-panel-min'),
      default: token('--left-panel-width'),
      max: token('--left-panel-max'),
    })
    expect(PANEL_LIMITS.right).toEqual({
      min: token('--right-panel-min'),
      default: token('--right-panel-width'),
      max: token('--right-panel-max'),
    })
    expect(PANEL_LIMITS).toEqual({ left: { min: 280, default: 320, max: 480 }, right: { min: 320, default: 360, max: 560 } })
    expect(STAGE_MIN).toBe(token('--stage-min'))
    expect(DETAILS_WIDE).toBe(token('--details-wide'))
    expect(GRIP_WIDTH).toBe(token('--grip-width'))
  })

  it('changes nothing for someone who never drags', () => {
    for (const panels of PANELS) {
      for (const width of [1100, 1280, 1440, 2560]) {
        const layout = computeShellLayout(width, 900, panels)
        expect(computeShellLayout(width, 900, { ...panels, panelWidths: { left: 320, right: 360 } })).toEqual(layout)
        expect(layout.leftPanelWidth).toBe(320)
        expect(layout.rightPanelWidth).toBe(360)
        expect(layout.wide).toBe(false)
      }
    }
    expect(computeShellLayout(1440, 900, both).leftOccupancy).toBe(396)
    expect(computeShellLayout(1440, 900, both).rightOccupancy).toBe(380)
  })

  it('takes the drawn widths out of the free space and centres between them', () => {
    const layout = computeShellLayout(1920, 1080, { ...both, panelWidths: { left: 392, right: 440 } })
    expect(layout.leftPanelWidth).toBe(392)
    expect(layout.rightPanelWidth).toBe(440)
    expect(layout.leftOccupancy).toBe(68 + 8 + 392)
    expect(layout.rightOccupancy).toBe(440 + 12 + 8)
    expect(layout.free).toBe(1920 - 468 - 460)
    expect(layout.cx).toBe((468 + 1920 - 460) / 2)
    expect(layout.playerCx).toBe(layout.cx)
    expect(layout.capsuleCx).toBe(layout.cx)
    // The player's parts give way by the same stages as ever.
    expect(layout.playerParts).toEqual(playerParts(layout.playerWidth))
  })

  it('is wide from 440', () => {
    expect(computeShellLayout(1920, 900, { ...both, panelWidths: { left: 320, right: 439 } }).wide).toBe(false)
    expect(computeShellLayout(1920, 900, { ...both, panelWidths: { left: 320, right: 440 } }).wide).toBe(true)
  })

  it('lets a drag go no wider than leaves the stage 420px, nor past the max', () => {
    // 1280, both at their defaults: the left panel may take 1280 - 380 - 76
    // - 420, the details panel 1280 - 396 - 20 - 420.
    const layout = computeShellLayout(1280, 800, both)
    expect(panelDragMax('left', layout)).toBe(404)
    expect(panelDragMax('right', layout)).toBe(444)
    const dragged = computeShellLayout(1280, 800, { ...both, panelWidths: { left: 320, right: 444 } })
    expect(dragged.rightPanelWidth).toBe(444)
    expect(dragged.free).toBe(STAGE_MIN)
    // At 1440 both reach their max first.
    expect(panelDragMax('left', computeShellLayout(1440, 900, both))).toBe(480)
    expect(panelDragMax('right', computeShellLayout(1440, 900, both))).toBe(560)
    // Only the rail beside it: the max is the limit.
    expect(panelDragMax('right', computeShellLayout(1440, 900, { leftOpen: false, rightOpen: true }))).toBe(560)
  })

  it('never takes a panel under its default at the narrowest window, so a drag there changes nothing', () => {
    const layout = computeShellLayout(1100, 700, both)
    expect(panelDragMax('left', layout)).toBe(320)
    expect(panelDragMax('right', layout)).toBe(360)
  })

  it('draws both at their defaults at 1100 with both open, whatever they were dragged to', () => {
    const reference = computeShellLayout(1100, 700, both)
    for (const panelWidths of [
      { left: 480, right: 560 },
      { left: 480, right: 360 },
      { left: 320, right: 560 },
      { left: 400, right: 400 },
    ]) {
      const layout = computeShellLayout(1100, 700, { ...both, panelWidths })
      expect(layout.leftPanelWidth).toBe(320)
      expect(layout.rightPanelWidth).toBe(360)
      expect(layout).toEqual({ ...reference })
    }
  })

  it('keeps a panel dragged under its default there', () => {
    const layout = computeShellLayout(1100, 700, { ...both, panelWidths: { left: 280, right: 320 } })
    expect(layout.leftPanelWidth).toBe(280)
    expect(layout.rightPanelWidth).toBe(320)
  })

  it('draws a stored 480 left panel narrower at 1280 beside the details panel, and gives it back at 1440', () => {
    const panelWidths = { left: 480, right: 360 }
    const narrow = computeShellLayout(1280, 800, { ...both, panelWidths })
    // 1280 - 380 - 76 - 420
    expect(narrow.leftPanelWidth).toBe(404)
    expect(narrow.free).toBe(STAGE_MIN)
    expect(computeShellLayout(1440, 900, { ...both, panelWidths }).leftPanelWidth).toBe(480)
    // The details panel closing gives it back too.
    expect(computeShellLayout(1280, 800, { leftOpen: true, rightOpen: false, panelWidths }).leftPanelWidth).toBe(480)
  })

  it('narrows the wider panel first, down to its default, then the other', () => {
    const panelWidths = { left: 400, right: 500 }
    // Room over the defaults: width - 396 - 380 - 420. The left keeps its
    // 80 over until the details panel has given back all 140 of its own.
    expect(drawnPanelWidths(1416, panelWidths, { left: true, right: true })).toEqual({ left: 400, right: 500 })
    expect(drawnPanelWidths(1376, panelWidths, { left: true, right: true })).toEqual({ left: 400, right: 460 })
    expect(drawnPanelWidths(1300, panelWidths, { left: true, right: true })).toEqual({ left: 400, right: 384 })
    expect(drawnPanelWidths(1276, panelWidths, { left: true, right: true })).toEqual({ left: 400, right: 360 })
    expect(drawnPanelWidths(1250, panelWidths, { left: true, right: true })).toEqual({ left: 374, right: 360 })
    expect(drawnPanelWidths(1196, panelWidths, { left: true, right: true })).toEqual({ left: 320, right: 360 })
    expect(drawnPanelWidths(1100, panelWidths, { left: true, right: true })).toEqual({ left: 320, right: 360 })
    // The left wider: it goes first.
    expect(drawnPanelWidths(1300, { left: 470, right: 380 }, { left: true, right: true })).toEqual({ left: 404, right: 380 })
    // A tie: the left goes first, so the details panel keeps its wide layout.
    expect(drawnPanelWidths(1300, { left: 450, right: 450 }, { left: true, right: true })).toEqual({ left: 334, right: 450 })
  })

  it('never leaves the stage under 420 while either panel is over its default', () => {
    const stored = [
      { left: 480, right: 560 },
      { left: 280, right: 560 },
      { left: 480, right: 320 },
      { left: 440, right: 440 },
    ]
    for (const panelWidths of stored) {
      for (const panels of PANELS) {
        for (let width = 1100; width <= 2560; width += 4) {
          const layout = computeShellLayout(width, 900, { ...panels, panelWidths })
          const label = `${width}, ${JSON.stringify(panels)}, ${JSON.stringify(panelWidths)}`
          expect(layout.leftPanelWidth, label).toBeLessThanOrEqual(panelWidths.left)
          expect(layout.rightPanelWidth, label).toBeLessThanOrEqual(panelWidths.right)
          expect(layout.leftPanelWidth, label).toBeGreaterThanOrEqual(Math.min(panelWidths.left, 320))
          expect(layout.rightPanelWidth, label).toBeGreaterThanOrEqual(Math.min(panelWidths.right, 360))
          const over = (panels.leftOpen && layout.leftPanelWidth > 320) || (panels.rightOpen && layout.rightPanelWidth > 360)
          if (over) expect(layout.free, label).toBeGreaterThanOrEqual(STAGE_MIN)
          // Whatever a drag could reach from here is a width it draws at.
          if (panels.leftOpen) expect(layout.leftPanelWidth, label).toBeLessThanOrEqual(panelDragMax('left', layout))
          if (panels.rightOpen) expect(layout.rightPanelWidth, label).toBeLessThanOrEqual(panelDragMax('right', layout))
        }
      }
    }
  })

  it('reports a closed panel at the width it would open at', () => {
    const layout = computeShellLayout(1280, 800, { leftOpen: false, rightOpen: true, panelWidths: { left: 480, right: 360 } })
    expect(layout.leftOccupancy).toBe(68)
    expect(layout.leftPanelWidth).toBe(404)
    expect(panelOpen('left', layout)).toBe(false)
    expect(panelOpen('right', layout)).toBe(true)
  })

  it('keeps the player clear of a dragged details panel while the transport fits beside it', () => {
    for (const right of [320, 400, 480, 560]) {
      for (let width = 1100; width <= 2560; width += 2) {
        const layout = computeShellLayout(width, 900, { leftOpen: true, rightOpen: true, panelWidths: { left: 320, right } })
        const panelLeft = width - INSET - layout.rightPanelWidth
        expect(layout.playerCx + layout.playerWidth / 2, `${width}, ${right}`).toBeLessThanOrEqual(panelLeft - 32)
      }
    }
  })
})

// #634: on release, the map flies to the selection only if a panel now
// covers it or its card.
describe('underPanel', () => {
  const layout = computeShellLayout(1440, 900, { leftOpen: true, rightOpen: true, panelWidths: { left: 392, right: 360 } })
  const freeRight = 1440 - layout.rightOccupancy

  it('is false in the free space, with room for the card', () => {
    expect(underPanel({ x: layout.leftOccupancy + 1, y: 400 }, layout)).toBe(false)
    expect(underPanel({ x: freeRight - 358, y: 400 }, layout)).toBe(false)
  })

  it('is true under the left panel', () => {
    expect(underPanel({ x: layout.leftOccupancy - 1, y: 400 }, layout)).toBe(true)
    expect(underPanel({ x: 100, y: 400 }, layout)).toBe(true)
  })

  it('is true under the details panel, or with the card reaching under it', () => {
    expect(underPanel({ x: freeRight + 1, y: 400 }, layout)).toBe(true)
    // The card opens 18px right of the node and is 340 wide.
    expect(underPanel({ x: freeRight - 357, y: 400 }, layout)).toBe(true)
  })

  it("is false off the screen, where it was the person's own pan that took it", () => {
    expect(underPanel({ x: -10, y: 400 }, layout)).toBe(false)
    expect(underPanel({ x: 1500, y: 400 }, layout)).toBe(false)
    expect(underPanel({ x: 100, y: -5 }, layout)).toBe(false)
    expect(underPanel({ x: 100, y: 950 }, layout)).toBe(false)
  })

  it('lets the card reach the window edge with no details panel open', () => {
    const open = computeShellLayout(1440, 900, { leftOpen: true, rightOpen: false })
    expect(underPanel({ x: 1300, y: 400 }, open)).toBe(false)
  })
})
