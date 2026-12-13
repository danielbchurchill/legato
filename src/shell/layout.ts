import { createContext, useContext, useEffect, useState } from 'react'
import {
  CAPSULE_BORDER,
  CAPSULE_DIVIDER_WIDTH,
  CAPSULE_GAP,
  CAPSULE_LIBRARY_LABEL_WIDTH,
  CAPSULE_MAP_LABEL_WIDTH,
  CAPSULE_PADDING_LEFT,
  CAPSULE_PADDING_RIGHT,
  CAPSULE_PLACEHOLDER_WIDTH,
  CAPSULE_SEARCH_GAP,
  CAPSULE_SEARCH_ICON_SIZE,
  CAPSULE_SEARCH_PADDING_RIGHT,
  CAPSULE_SEARCH_WORD_WIDTH,
  CAPSULE_SHORTCUT_TEXT_WIDTH,
} from './capsuleGeometry'
import {
  BUTTON_ICON_GAP,
  BUTTON_ICON_SIZE,
  BUTTON_MD_HEIGHT,
  BUTTON_PADDING_LEFT,
  BUTTON_PADDING_RIGHT,
  KBD_BORDER,
  KBD_PADDING,
  TABS_ICON_GAP,
  TABS_LG_ICON_SIZE,
  TABS_LG_PADDING,
  TABS_LG_SQUARE,
  TABS_SEGMENT_GAP,
  TABS_WELL_PADDING,
} from './controlGeometry'
import {
  IDLE_BUTTON_LABEL_WIDTH,
  IDLE_GAP,
  IDLE_HEIGHT,
  IDLE_PADDING,
  IDLE_PADDING_TEXT,
  IDLE_SENTENCE_WIDTH,
  IDLE_SHORTCUT_TEXT_WIDTH,
  PLAYER_BAR_GAP,
  PLAYER_BAR_MIN_WIDTH,
  PLAYER_BORDER,
  PLAYER_COLUMN_GAP,
  PLAYER_COVER_SIZE,
  PLAYER_PADDING_LEFT,
  PLAYER_PADDING_RIGHT,
  PLAYER_PLAY_SIZE,
  PLAYER_QUEUE_SIZE,
  PLAYER_QUEUE_VOLUME_GAP,
  PLAYER_REPEAT_SIZE,
  PLAYER_SCRUBBER_GAP,
  PLAYER_SHUFFLE_SIZE,
  PLAYER_SKIP_SIZE,
  PLAYER_STOP_SIZE,
  PLAYER_TIME_WIDTH,
  PLAYER_TRANSPORT_GAP,
  PLAYER_VOLUME_SIZE,
} from './playerGeometry'
import { NODE_CARD_OFFSET, NODE_CARD_WIDTH_PX } from '../canvas/nodeCardGeometry'

/* The shell's geometry, as arithmetic rather than CSS, because three things
 * outside CSS need the same answers: the map's camera (which has to keep
 * nodes out from under the glass), the map's card (clamped to the free
 * space), and the search palette (opened over the capsule).
 *
 * Everything floats 12px (INSET) in from the window. The rail is always
 * there; the left and right panels come and go, and each one that's open
 * takes its width out of the free space. The capsule, player and palette
 * centre on the middle of what's left, not the middle of the window, so
 * opening a panel slides them rather than covering them.
 *
 * Both panels run the full height. The player is never wider than the free
 * space less 48px, so it can't reach under the right panel, and whether one
 * is showing changes no geometry here: the right panel used to stop above
 * the player, which bought no room and made it jump 84px whenever playback
 * started or stopped (#288). The one exception is a window too narrow for
 * the transport between the panels, which only a browser reaches: there the
 * player holds at the transport's width and floats over the panels' inner
 * edges, still inside the window, because play/pause can't be the thing
 * that goes (#293). The capsule does the same at the top, holding at its two
 * controls' icons, and the idle pill fits inside the player's width at the
 * player's centre, so neither covers a panel the player wouldn't (#308).
 *
 * v4 (#634): both panels resize by their inner edge. What's stored is what
 * each was dragged to (panelWidths.ts); what's drawn is that, held narrower
 * by a window that can't give the stage between them STAGE_MIN, and
 * everything here takes the drawn widths. */

export const INSET = 12
export const RAIL_WIDTH = 56
/* The panels' default widths, which is all anyone who never drags sees. */
export const LEFT_PANEL_WIDTH = 320
export const RIGHT_PANEL_WIDTH = 360
export const PLAYER_HEIGHT = 72
export const CAPSULE_HEIGHT = 48
/* The gap between the rail and the left panel, and beside each panel's
 * inner edge. The grip is centred on it. */
export const PANEL_GAP = 8
/* What the capsule and the player leave of the free space: 24px each side. */
const FREE_MARGINS = 48

export type PanelSide = 'left' | 'right'
export type PanelWidths = { left: number; right: number }

/* How narrow and how wide a drag can make each panel (tokens.css's
 * --left-panel-min and the rest). */
export const PANEL_LIMITS: Record<PanelSide, { min: number; default: number; max: number }> = {
  left: { min: 280, default: LEFT_PANEL_WIDTH, max: 480 },
  right: { min: 320, default: RIGHT_PANEL_WIDTH, max: 560 },
}
export const DEFAULT_PANEL_WIDTHS: PanelWidths = { left: LEFT_PANEL_WIDTH, right: RIGHT_PANEL_WIDTH }
/* The least free space a drag may leave between the panels (--stage-min). */
export const STAGE_MIN = 420
/* From here the details panel takes its wide layout (--details-wide). */
export const DETAILS_WIDE = 440
/* The resize strip over a panel's inner edge (--grip-width). */
export const GRIP_WIDTH = 12

/* Left occupancy: inset + rail, plus the gap and panel when it's open.
 * Right occupancy: the panel and its inset plus a gap, or nothing. A
 * panel's chrome is the rest of its side's occupancy besides its width. */
const LEFT_OCCUPANCY_CLOSED = INSET + RAIL_WIDTH // 68
const PANEL_CHROME: Record<PanelSide, number> = { left: LEFT_OCCUPANCY_CLOSED + PANEL_GAP, right: INSET + PANEL_GAP }
const OCCUPANCY_CLOSED: Record<PanelSide, number> = { left: LEFT_OCCUPANCY_CLOSED, right: 0 }

function occupancy(side: PanelSide, open: boolean, panelWidth: number): number {
  return open ? PANEL_CHROME[side] + panelWidth : OCCUPANCY_CLOSED[side]
}

type PanelsOpen = { left: boolean; right: boolean }

/* The widths the open panels draw at. Each draws at its stored width while
 * the stage keeps STAGE_MIN. When it can't, the panels give back what they
 * have over their defaults: the wider one first, down to its default, then
 * the other. Neither is ever drawn under its default, or under its stored
 * width where that's narrower, so at the desktop app's narrowest window,
 * 1100 with both open, both are at their defaults as before v4, and the
 * stage is what it always was there. A tie gives way on the left, so the
 * details panel keeps its wide layout. Nothing here changes what's stored:
 * the window widening gives it back. */
function fitPanels(width: number, stored: PanelWidths, open: PanelsOpen): PanelWidths {
  const floor = { left: Math.min(stored.left, LEFT_PANEL_WIDTH), right: Math.min(stored.right, RIGHT_PANEL_WIDTH) }
  const over = { left: open.left ? stored.left - floor.left : 0, right: open.right ? stored.right - floor.right : 0 }
  const room = Math.max(0, width - STAGE_MIN - occupancy('left', open.left, floor.left) - occupancy('right', open.right, floor.right))
  if (over.left + over.right <= room) return stored
  const first: PanelSide = stored.left >= stored.right ? 'left' : 'right'
  const second: PanelSide = first === 'left' ? 'right' : 'left'
  const keeps = { [second]: Math.min(over[second], room) } as Record<PanelSide, number>
  keeps[first] = Math.min(over[first], room - keeps[second])
  return { left: floor.left + keeps.left, right: floor.right + keeps.right }
}

/** The width each panel draws at in a window this wide. A closed panel's is
 * the width it would open at, beside the other as it is. */
export function drawnPanelWidths(width: number, stored: PanelWidths, open: PanelsOpen): PanelWidths {
  return {
    left: fitPanels(width, stored, { left: true, right: open.right }).left,
    right: fitPanels(width, stored, { left: open.left, right: true }).right,
  }
}

/** Whether a side's panel is open in this layout. */
export function panelOpen(side: PanelSide, layout: ShellLayout): boolean {
  return side === 'left' ? layout.leftOccupancy > LEFT_OCCUPANCY_CLOSED : layout.rightOccupancy > 0
}

/** The widest a drag can take a panel now: its max, or what leaves the
 * stage STAGE_MIN beside the other side as it's drawn, but never less than
 * its default, which the narrowest window always has room for. */
export function panelDragMax(side: PanelSide, layout: ShellLayout): number {
  const { default: fallback, max } = PANEL_LIMITS[side]
  const other = side === 'left' ? layout.rightOccupancy : layout.leftOccupancy
  return Math.min(max, Math.max(fallback, layout.width - other - PANEL_CHROME[side] - STAGE_MIN))
}

/** Whether a node drawn at `point` (viewport px) is under a side panel's
 * glass: on the screen, but left of the free space, or right of it, or with
 * the card that opens to its right reaching under the right panel. The map
 * flies to it once when a resize leaves it there (#634). */
export function underPanel(point: { x: number; y: number }, layout: ShellLayout): boolean {
  if (point.x < 0 || point.x > layout.width || point.y < 0 || point.y > layout.height) return false
  if (point.x < layout.leftOccupancy) return true
  const right = layout.width - layout.rightOccupancy
  if (point.x > right) return true
  return layout.rightOccupancy > 0 && point.x + NODE_CARD_OFFSET.x + NODE_CARD_WIDTH_PX > right
}

/* The capsule's and the idle pill's text widths are Chromium's
 * (capsuleGeometry.ts, playerGeometry.ts). Another engine, or a fallback
 * font before Rubik loads, can draw a label a few px wider, so a set of
 * parts that shows any text keeps this much to spare. Both pills also clip
 * to their own width, so text wider still is cut off at the edge rather than
 * spilling out (#308). */
const TEXT_SLACK = 3

/* A row of parts with a gap between each. A width of 0 is a part that isn't
 * shown, so it takes no gap either. */
function sumWithGaps(widths: number[], gap: number): number {
  const shown = widths.filter((w) => w > 0)
  return shown.reduce((sum, w) => sum + w, 0) + gap * Math.max(0, shown.length - 1)
}

/* Each set of parts a piece of the shell can show, beside the width it
 * needs. The sizes never change, so these are worked out once, when the
 * module loads, rather than on every resize. */
type Stage<Parts> = { parts: Parts; width: number }

function stagesOf<Parts>(sets: Parts[], contentWidth: (parts: Parts) => number): Stage<Parts>[] {
  return sets.map((parts) => ({ parts, width: contentWidth(parts) }))
}

/* The widest set that fits, or else the last, the narrowest the piece gets. */
function pickStage<Parts>(stages: Stage<Parts>[], width: number): Parts {
  return (stages.find((stage) => stage.width <= width) ?? stages[stages.length - 1]).parts
}

/* cx, unless a box that wide centred there would cross the window's inset. */
export function clampCentre(cx: number, boxWidth: number, width: number): number {
  return Math.min(Math.max(cx, INSET + boxWidth / 2), width - INSET - boxWidth / 2)
}

/* A keycap: Kbd's border and padding either side of the key's name. */
function keycapWidth(textWidth: number): number {
  return KBD_BORDER + KBD_PADDING + textWidth + KBD_PADDING + KBD_BORDER
}

/* What the player shows. A dropped title stays for screen readers; the rest
 * isn't drawn at all. */
export type PlayerParts = {
  cover: boolean
  /** The title column's width, or 0 when it's dropped. */
  titleWidth: number
  shuffleAndRepeat: boolean
  /** Stop, between next and repeat (#670). */
  stop: boolean
  /** Bars in the waveform, or 0 when the scrubber's dropped. */
  waveformBars: number
  queueAndVolume: boolean
}

/* As the bar narrows, the player's parts give way in a fixed order, each at
 * the width where it stops fitting (DESIGN.md, Shell). The narrowest bar
 * each set fits, widest first:
 *
 *   614  everything: a 180px title column and 56 waveform bars
 *   504  compact: a 112px title column and 24 bars
 *   378  no title column; the cover still says what's playing
 *   298  no queue or volume
 *   264  no stop (the desktop minimum, 276, lands here), which the palette
 *        and the media keys still have (#670)
 *   202  no cover
 *   134  previous, play/pause and next alone: no shuffle, repeat or scrubber
 *
 * Those three never go, and the bar doesn't get narrower than they are. The
 * handoff puts the compact switch at 600, but 56 bars at their 1px minimum
 * with 2px gaps only fit from 614; between the two, the waveform ran 6px
 * into the duration. Stop made every stage with 24 bars 34px wider, since
 * the transport is the middle column's wider half there, and none with 56,
 * where the scrubber is. */
const PLAYER_STAGES = stagesOf<PlayerParts>(
  [
    { cover: true, titleWidth: 180, shuffleAndRepeat: true, stop: true, waveformBars: 56, queueAndVolume: true },
    { cover: true, titleWidth: 112, shuffleAndRepeat: true, stop: true, waveformBars: 24, queueAndVolume: true },
    { cover: true, titleWidth: 0, shuffleAndRepeat: true, stop: true, waveformBars: 24, queueAndVolume: true },
    { cover: true, titleWidth: 0, shuffleAndRepeat: true, stop: true, waveformBars: 24, queueAndVolume: false },
    { cover: true, titleWidth: 0, shuffleAndRepeat: true, stop: false, waveformBars: 24, queueAndVolume: false },
    { cover: false, titleWidth: 0, shuffleAndRepeat: true, stop: false, waveformBars: 24, queueAndVolume: false },
    { cover: false, titleWidth: 0, shuffleAndRepeat: false, stop: false, waveformBars: 0, queueAndVolume: false },
  ],
  playerContentWidth,
)

/* The width a set of parts needs, from the sizes Player.tsx draws them at
 * (playerGeometry.ts). The transport sits over the scrubber, so the middle
 * column is the wider of the two. */
export function playerContentWidth(parts: PlayerParts): number {
  const shuffle = parts.shuffleAndRepeat ? PLAYER_SHUFFLE_SIZE : 0
  const repeat = parts.shuffleAndRepeat ? PLAYER_REPEAT_SIZE : 0
  const stop = parts.stop ? PLAYER_STOP_SIZE : 0
  const transport = sumWithGaps([shuffle, PLAYER_SKIP_SIZE, PLAYER_PLAY_SIZE, PLAYER_SKIP_SIZE, stop, repeat], PLAYER_TRANSPORT_GAP)
  const bars = parts.waveformBars
  const waveform = bars * PLAYER_BAR_MIN_WIDTH + (bars - 1) * PLAYER_BAR_GAP
  const scrubber = bars > 0 ? sumWithGaps([PLAYER_TIME_WIDTH, waveform, PLAYER_TIME_WIDTH], PLAYER_SCRUBBER_GAP) : 0
  const queueAndVolume = parts.queueAndVolume ? sumWithGaps([PLAYER_QUEUE_SIZE, PLAYER_VOLUME_SIZE], PLAYER_QUEUE_VOLUME_GAP) : 0
  const content = sumWithGaps(
    [parts.cover ? PLAYER_COVER_SIZE : 0, parts.titleWidth, Math.max(transport, scrubber), queueAndVolume],
    PLAYER_COLUMN_GAP,
  )
  return PLAYER_BORDER + PLAYER_PADDING_LEFT + content + PLAYER_PADDING_RIGHT + PLAYER_BORDER
}

export function playerParts(playerWidth: number): PlayerParts {
  return pickStage(PLAYER_STAGES, playerWidth)
}

/* The transport alone: the narrowest the player gets. */
export const PLAYER_MIN_WIDTH = PLAYER_STAGES[PLAYER_STAGES.length - 1].width

/* What the idle pill shows, with nothing loaded. The button is always
 * there; without its label it's named for screen readers and in a tooltip. */
export type IdleParts = {
  /** "Nothing playing". */
  sentence: boolean
  /** "Shuffle library" beside the button's icon. */
  buttonLabel: boolean
  /** The space keycap. */
  shortcut: boolean
}

/* The idle pill takes the bar's width as its limit and gives way in its own
 * order (DESIGN.md, Shell). The narrowest bar each set fits:
 *
 *   328  everything
 *   272  no space keycap: the button's tooltip carries it instead
 *   156  no "Nothing playing": the button alone says it
 *    52  the button's icon alone, in a round pill
 *
 * The last is under the bar's 134px floor, so the pill always fits. */
const IDLE_STAGES = stagesOf<IdleParts>(
  [
    { sentence: true, buttonLabel: true, shortcut: true },
    { sentence: true, buttonLabel: true, shortcut: false },
    { sentence: false, buttonLabel: true, shortcut: false },
    { sentence: false, buttonLabel: false, shortcut: false },
  ],
  idleContentWidth,
)

/* The width a set of idle parts needs: the most the pill draws, since it
 * hugs its content and the text widths are rounded up, plus the slack for
 * text. Alone, the button's icon sits in a circle as wide as the pill is
 * tall. */
export function idleContentWidth(parts: IdleParts): number {
  const button = parts.buttonLabel
    ? BUTTON_PADDING_LEFT + sumWithGaps([BUTTON_ICON_SIZE, IDLE_BUTTON_LABEL_WIDTH], BUTTON_ICON_GAP) + BUTTON_PADDING_RIGHT
    : BUTTON_MD_HEIGHT
  const content = sumWithGaps(
    [parts.sentence ? IDLE_SENTENCE_WIDTH : 0, button, parts.shortcut ? keycapWidth(IDLE_SHORTCUT_TEXT_WIDTH) : 0],
    IDLE_GAP,
  )
  const paddingLeft = parts.sentence ? IDLE_PADDING_TEXT : IDLE_PADDING
  const slack = parts.sentence || parts.buttonLabel || parts.shortcut ? TEXT_SLACK : 0
  return Math.max(IDLE_HEIGHT, PLAYER_BORDER + paddingLeft + content + IDLE_PADDING + PLAYER_BORDER + slack)
}

export function idleParts(playerWidth: number): IdleParts {
  return pickStage(IDLE_STAGES, playerWidth)
}

/* What the capsule shows. A dropped label stays for screen readers, and
 * both controls, the map/library switch and the search field, stay. */
export type CapsuleParts = {
  /** "map" and "library" beside the switch's icons. */
  switchLabels: boolean
  /** The search field's placeholder: the sentence, "Search", or nothing
   * beside the magnifier. */
  searchLabel: 'full' | 'short' | null
  /** The ⌘K / Ctrl K keycap. */
  searchShortcut: boolean
}

/* The capsule gives way the same way (#308), at the capsule width where each
 * set stops fitting, widest first:
 *
 *   490  everything
 *   364  the placeholder shortens to "Search"
 *   303  no keycap; ⌘K and / still open search
 *   247  no "Search": the magnifier alone
 *   135  the switch's icons alone, its labels in tooltips and for screen readers
 *
 * It doesn't get narrower than the last. The words go before the switch's
 * labels because a magnifier needs no caption and the map and library icons
 * are Legato's own. */
const CAPSULE_STAGES = stagesOf<CapsuleParts>(
  [
    { switchLabels: true, searchLabel: 'full', searchShortcut: true },
    { switchLabels: true, searchLabel: 'short', searchShortcut: true },
    { switchLabels: true, searchLabel: 'short', searchShortcut: false },
    { switchLabels: true, searchLabel: null, searchShortcut: false },
    { switchLabels: false, searchLabel: null, searchShortcut: false },
  ],
  capsuleContentWidth,
)

/* The width a set of capsule parts needs, from capsuleGeometry.ts and the
 * switch's and keycap's sizes in controlGeometry.ts, plus the slack for
 * text. */
export function capsuleContentWidth(parts: CapsuleParts): number {
  const segment = (labelWidth: number) => TABS_LG_PADDING + sumWithGaps([TABS_LG_ICON_SIZE, labelWidth], TABS_ICON_GAP) + TABS_LG_PADDING
  const segments = parts.switchLabels
    ? [segment(CAPSULE_MAP_LABEL_WIDTH), segment(CAPSULE_LIBRARY_LABEL_WIDTH)]
    : [TABS_LG_SQUARE, TABS_LG_SQUARE]
  const switchWidth = TABS_WELL_PADDING + sumWithGaps(segments, TABS_SEGMENT_GAP) + TABS_WELL_PADDING
  const label = parts.searchLabel === 'full' ? CAPSULE_PLACEHOLDER_WIDTH : parts.searchLabel === 'short' ? CAPSULE_SEARCH_WORD_WIDTH : 0
  const shortcut = parts.searchShortcut ? keycapWidth(CAPSULE_SHORTCUT_TEXT_WIDTH) : 0
  const search = sumWithGaps([CAPSULE_SEARCH_ICON_SIZE, label, shortcut], CAPSULE_SEARCH_GAP) + CAPSULE_SEARCH_PADDING_RIGHT
  const content = sumWithGaps([switchWidth, CAPSULE_DIVIDER_WIDTH, search], CAPSULE_GAP)
  const slack = parts.switchLabels || parts.searchLabel != null || parts.searchShortcut ? TEXT_SLACK : 0
  return CAPSULE_BORDER + CAPSULE_PADDING_LEFT + content + CAPSULE_PADDING_RIGHT + CAPSULE_BORDER + slack
}

export function capsuleParts(capsuleWidth: number): CapsuleParts {
  return pickStage(CAPSULE_STAGES, capsuleWidth)
}

/* The switch's icons and the magnifier: the narrowest the capsule gets. */
export const CAPSULE_MIN_WIDTH = CAPSULE_STAGES[CAPSULE_STAGES.length - 1].width

export type ShellLayout = {
  width: number
  height: number
  leftOccupancy: number
  rightOccupancy: number
  /** The width the left panel draws at, or would open at. */
  leftPanelWidth: number
  /** The width the details panel draws at, or would open at. */
  rightPanelWidth: number
  /** The details panel takes its wide layout: rightPanelWidth ≥ DETAILS_WIDE. */
  wide: boolean
  /** Width between the two occupancies. */
  free: number
  /** Horizontal centre of the free space. */
  cx: number
  capsuleWidth: number
  /** The capsule's centre: cx, unless that would push it off the window. */
  capsuleCx: number
  capsuleParts: CapsuleParts
  playerWidth: number
  /** The player's centre: cx, unless that would push the bar off the window. */
  playerCx: number
  playerParts: PlayerParts
  /** What the idle pill shows. It centres on playerCx. */
  idleParts: IdleParts
  /** The search palette's width, and its centre: the capsule's, so it opens
   * over it, unless that would push the wider palette off the window. */
  paletteWidth: number
  paletteCx: number
  /** How wide what hangs under the capsule may be (UnderCapsule.tsx): the
   * free space less the capsule's margins, so it stays off the panels, but
   * never narrower than the capsule, nor wider than the palette or than
   * fits around the capsule's centre inside the window. */
  underCapsuleWidth: number
  /** Where the map's toolbar and legend sit: above the player's row. */
  floatingBottom: number
  /** The phone's map only: where the controls floating over its top end.
   * The desktop's map keeps clear of the capsule instead. */
  mapTop?: number
}

export function computeShellLayout(
  width: number,
  height: number,
  {
    leftOpen,
    rightOpen,
    panelWidths = DEFAULT_PANEL_WIDTHS,
  }: {
    leftOpen: boolean
    rightOpen: boolean
    /** What each panel was dragged to (panelWidths.ts); the defaults if not. */
    panelWidths?: PanelWidths
  },
): ShellLayout {
  const drawn = drawnPanelWidths(width, panelWidths, { left: leftOpen, right: rightOpen })
  const leftOccupancy = occupancy('left', leftOpen, drawn.left)
  const rightOccupancy = occupancy('right', rightOpen, drawn.right)
  const free = Math.max(0, width - leftOccupancy - rightOccupancy)
  const cx = (leftOccupancy + (width - rightOccupancy)) / 2
  const capsuleWidth = Math.max(CAPSULE_MIN_WIDTH, Math.min(520, free - FREE_MARGINS))
  const capsuleCx = clampCentre(cx, capsuleWidth, width)
  const playerWidth = Math.max(PLAYER_MIN_WIDTH, Math.min(720, free - FREE_MARGINS))
  const paletteWidth = Math.min(640, width - 2 * INSET)
  return {
    width,
    height,
    leftOccupancy,
    rightOccupancy,
    leftPanelWidth: drawn.left,
    rightPanelWidth: drawn.right,
    wide: drawn.right >= DETAILS_WIDE,
    free,
    cx,
    capsuleWidth,
    capsuleCx,
    capsuleParts: capsuleParts(capsuleWidth),
    playerWidth,
    playerCx: clampCentre(cx, playerWidth, width),
    playerParts: playerParts(playerWidth),
    idleParts: idleParts(playerWidth),
    paletteWidth,
    paletteCx: clampCentre(capsuleCx, paletteWidth, width),
    underCapsuleWidth: Math.min(
      paletteWidth,
      2 * (Math.min(capsuleCx, width - capsuleCx) - INSET),
      Math.max(capsuleWidth, free - FREE_MARGINS),
    ),
    floatingBottom: INSET + PLAYER_HEIGHT + INSET,
  }
}

const FALLBACK = computeShellLayout(1440, 1024, { leftOpen: false, rightOpen: false })

export const ShellLayoutContext = createContext<ShellLayout>(FALLBACK)

export function useShellLayout(): ShellLayout {
  return useContext(ShellLayoutContext)
}

export function useWindowSize(): { width: number; height: number } {
  const [size, setSize] = useState(() => ({ width: window.innerWidth, height: window.innerHeight }))
  useEffect(() => {
    const onResize = () => setSize({ width: window.innerWidth, height: window.innerHeight })
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  return size
}
