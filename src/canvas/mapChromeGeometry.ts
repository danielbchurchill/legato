import { useLayoutEffect, useState } from 'react'
import type Sigma from 'sigma'
import { createNormalizationFunction } from 'sigma/utils'
import { CAPSULE_HEIGHT, INSET, PANEL_GAP, PLAYER_HEIGHT, idleContentWidth, panelOpen, type ShellLayout } from '../shell/layout'
import { IDLE_HEIGHT } from '../shell/playerGeometry'

/* Where the map's chrome sits and the mini-map's arithmetic (Legato v4,
 * #639, #675): the toolbar and the mini-map as one group at the bottom right
 * of the free space, the pills under the capsule, and the mini-map's frame,
 * its view, and what it reads from sigma. MapChrome.tsx and MiniMap.tsx draw
 * them. */

/** The pills' top: 12px under the capsule. */
export const PILL_TOP = INSET + CAPSULE_HEIGHT + INSET
const EDGE = 12

/** What the player's row draws right now (App.tsx says): the player, the
 * idle pill, or nothing at all, as while the map is still empty. */
export type PlayerRow = 'player' | 'idle' | 'none'

/* ---- The group: the mini-map beside the toolbar ---------------------------------------------- */

/** Glass's hairline border, which the toolbar and the mini-map draw inside. */
const GLASS_BORDER = 1
const TOOLBAR_BUTTON = 36
const TOOLBAR_PADDING = 4
const TOOLBAR_GAP = 2
/** The hairline between the modes and the rest: 1px, 4px either side. */
const TOOLBAR_HAIRLINE = 1 + 2 * 4
/** The toolbar's width: a 36px button, 4px either side, inside the border. */
export const TOOLBAR_WIDTH = GLASS_BORDER + TOOLBAR_PADDING + TOOLBAR_BUTTON + TOOLBAR_PADDING + GLASS_BORDER
/** Between the mini-map and the toolbar. */
export const GROUP_GAP = 8

/** The toolbar's height: its four buttons, or the four modes over a
 * hairline over them. */
export function toolbarHeight(modes: boolean): number {
  const buttons = modes ? 8 : 4
  const items = modes ? buttons + 1 : buttons
  return 2 * (GLASS_BORDER + TOOLBAR_PADDING) + buttons * TOOLBAR_BUTTON + (modes ? TOOLBAR_HAIRLINE : 0) + (items - 1) * TOOLBAR_GAP
}

/** What the player's row draws, in window px: the span it covers and its
 * top, or null for nothing. The idle pill hugs its content (layout.ts
 * counts it at the most it draws), so it's narrower than the player. */
export function playerRowBox(layout: ShellLayout, row: PlayerRow): { left: number; right: number; top: number } | null {
  if (row === 'none') return null
  const width = row === 'player' ? layout.playerWidth : Math.min(layout.playerWidth, idleContentWidth(layout.idleParts))
  const height = row === 'player' ? PLAYER_HEIGHT : IDLE_HEIGHT
  return { left: layout.playerCx - width / 2, right: layout.playerCx + width / 2, top: layout.height - INSET - height }
}

/** The group's right edge, from the window's: 12px in from the details
 * panel's own edge, or the window's. The panel's occupancy also takes the
 * 8px gap beside it, which put the toolbar 20px from it. */
export function chromeRight(layout: ShellLayout): number {
  return (panelOpen('right', layout) ? layout.rightOccupancy - PANEL_GAP : 0) + EDGE
}

/** A box in window px. */
export type Box = { left: number; right: number; top: number; bottom: number }

/** What the group is drawn with. */
export type ChromeParts = {
  /** Whether the mini-map is drawn beside the toolbar. */
  miniMap: boolean
  row: PlayerRow
  /** Whether the toolbar has the map's modes over its own four. */
  modes: boolean
}

export type ChromeGroup = {
  /** From the window's right edge and its bottom. */
  right: number
  bottom: number
  /** Where each part is, in window px. */
  toolbar: Box
  miniMap: Box | null
}

/** Where the group sits: 12px from the free space's right edge and from the
 * bottom, the mini-map immediately left of the toolbar with their bottoms
 * aligned. It lifts 12px clear of what the player's row draws only when that
 * comes within 12px of it across the window, so both always share one
 * baseline. */
export function mapChromeGroup(layout: ShellLayout, parts: ChromeParts): ChromeGroup {
  const right = chromeRight(layout)
  const groupRight = layout.width - right
  const toolbarLeft = groupRight - TOOLBAR_WIDTH
  const groupLeft = parts.miniMap ? toolbarLeft - GROUP_GAP - MINI_MAP_CARD_WIDTH : toolbarLeft
  const drawn = playerRowBox(layout, parts.row)
  const lifted = drawn != null && drawn.left < groupRight + EDGE && drawn.right > groupLeft - EDGE
  const bottom = lifted ? layout.height - drawn.top + EDGE : EDGE
  const base = layout.height - bottom
  return {
    right,
    bottom,
    toolbar: { left: toolbarLeft, right: groupRight, top: base - toolbarHeight(parts.modes), bottom: base },
    miniMap: parts.miniMap ? { left: groupLeft, right: groupLeft + MINI_MAP_CARD_WIDTH, top: base - MINI_MAP_CARD_HEIGHT, bottom: base } : null,
  }
}

/** The largest part of `area` that keeps 12px clear of each box, by moving
 * its right edge left of the box or its bottom edge above it, whichever of
 * those leaves the most. Sigma frames into a rectangle, and the group sits
 * in the area's bottom right corner, so a rectangle is all it can be. */
export function clearOf(area: Box, boxes: readonly Box[]): Box {
  const inWay = boxes.filter((b) => b.left - EDGE < area.right && b.top - EDGE < area.bottom && b.right > area.left && b.bottom > area.top)
  let best: Box | null = null
  let bestSize = -1
  for (let mask = 0; mask < 1 << inWay.length; mask++) {
    let right = area.right
    let bottom = area.bottom
    inWay.forEach((b, i) => {
      if (mask & (1 << i)) bottom = Math.min(bottom, b.top - EDGE)
      else right = Math.min(right, b.left - EDGE)
    })
    const size = Math.max(0, right - area.left) * Math.max(0, bottom - area.top)
    if (size > bestSize) {
      best = { ...area, right, bottom }
      bestSize = size
    }
  }
  return best ?? area
}

/** Where the selection bar goes (#640, MapSelection.tsx): the lowest row,
 * from the player's row's top up, where it fits beside every part of the
 * group beside it, 24px in from the free space's left and 12px from the
 * group, as `left` and `right` edges in window px it centres between as
 * nearly as it can; else above the whole group, across the free space.
 * `height` is the bar's, `least` the narrowest it can be. */
export function selectionBarRoom(
  layout: ShellLayout,
  group: ChromeGroup | null,
  { height, least }: { height: number; least: number },
): { bottom: number; left: number; right: number } {
  const left = layout.leftOccupancy + 24
  const freeRight = layout.width - layout.rightOccupancy - 24
  const parts = group ? [group.toolbar, group.miniMap].filter((b): b is Box => b != null) : []
  // Its own row, then 12px over each part's top in turn.
  const rows = [layout.floatingBottom, ...parts.map((b) => layout.height - b.top + EDGE)]
    .filter((bottom) => bottom >= layout.floatingBottom)
    .sort((a, b) => a - b)
  for (const bottom of rows) {
    const barBottom = layout.height - bottom
    const beside = parts.filter((b) => b.top < barBottom + EDGE && b.bottom > barBottom - height - EDGE)
    const right = Math.min(freeRight, ...beside.map((b) => b.left - EDGE))
    if (right - left >= least) return { bottom, left, right }
  }
  return { bottom: rows[rows.length - 1], left, right: freeRight }
}

/* ---- The mini-map ------------------------------------------------------------------------ */

/** The map it draws: the board's 176 × 124, all of it inside the card's
 * border, which takes the card to 178 × 126. */
export const MINI_MAP_WIDTH = 176
export const MINI_MAP_HEIGHT = 124
export const MINI_MAP_CARD_WIDTH = MINI_MAP_WIDTH + 2 * GLASS_BORDER
export const MINI_MAP_CARD_HEIGHT = MINI_MAP_HEIGHT + 2 * GLASS_BORDER
/** Under this much free space it isn't drawn. */
export const MINI_MAP_MIN_FREE = 520
const PAD = 10
/** How long the map has to be still to count as at rest. */
const REST_MS = 150

export type GraphBox = { x: [number, number]; y: [number, number] }
export type Point = { x: number; y: number }

/** Graph space fitted into the card, `pad` in, centred. `flipY` when the
 * map draws larger y higher up, as sigma does. */
export function miniFrame(bounds: GraphBox, width: number, height: number, flipY: boolean, pad = PAD) {
  const w = Math.max(1e-9, bounds.x[1] - bounds.x[0])
  const h = Math.max(1e-9, bounds.y[1] - bounds.y[0])
  const scale = Math.min((width - 2 * pad) / w, (height - 2 * pad) / h)
  const ox = (width - w * scale) / 2
  const oy = (height - h * scale) / 2
  return {
    scale,
    toMini: (p: Point): Point => ({
      x: ox + (p.x - bounds.x[0]) * scale,
      y: flipY ? oy + (bounds.y[1] - p.y) * scale : oy + (p.y - bounds.y[0]) * scale,
    }),
    toGraph: (m: Point): Point => ({
      x: bounds.x[0] + (m.x - ox) / scale,
      y: flipY ? bounds.y[1] - (m.y - oy) / scale : bounds.y[0] + (m.y - oy) / scale,
    }),
  }
}

export type MiniFrame = ReturnType<typeof miniFrame>
export type Rect = { x: number; y: number; w: number; h: number }

/** The view, as the card draws it: kept 1px inside the card, so a view
 * wider than the map still shows its edges. */
export function miniViewRect(frame: MiniFrame, view: GraphBox, width: number, height: number): Rect {
  const a = frame.toMini({ x: view.x[0], y: view.y[0] })
  const b = frame.toMini({ x: view.x[1], y: view.y[1] })
  const x0 = Math.max(1, Math.min(a.x, b.x))
  const x1 = Math.min(width - 1, Math.max(a.x, b.x))
  const y0 = Math.max(1, Math.min(a.y, b.y))
  const y1 = Math.min(height - 1, Math.max(a.y, b.y))
  return { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) }
}

/** Whether the card is drawn at all. */
export function miniMapShown({ enabled, phone, free, fits }: { enabled: boolean; phone: boolean; free: number; fits: boolean }): boolean {
  return enabled && !phone && free >= MINI_MAP_MIN_FREE && !fits
}

/** What the card needs from the map. */
export type MiniMapSource = {
  /** Every dot the map draws that the card draws: artists, records, tracks. */
  forEachDot: (draw: (x: number, y: number, kind: 'artist' | 'release' | 'recording') => void) => void
  /** Each artist's glow: its colour, and how far its cluster reaches, in graph units. */
  glows: () => Iterable<{ x: number; y: number; reach: number; color: string }>
  /** The map's extent, as a fit frames it. */
  bounds: () => GraphBox | null
  /** The map left showing between the panels, in graph space. */
  view: () => GraphBox
  flipY: () => boolean
  playing: () => Point | null
  /** Whether the whole map is already in view. */
  fits: () => boolean
  centreOn: (graph: Point) => void
  zoomAbout: (graph: Point, factor: number) => void
  /** Calls `onRest` each time the map comes to rest. */
  onRest: (onRest: () => void) => () => void
}

/** Whether the whole map already fits in the view, checked each time the
 * map rests, so the card can come and go even while it isn't drawn. Only
 * while `active`; `layout` and `row` move the view it checks against. Until
 * the first check it counts as fitting, so the card fades in once it's
 * needed rather than showing for a frame on a map that fits. The first check
 * is made before the page is painted. */
export function useMiniMapFits(source: MiniMapSource | null, active: boolean, layout: ShellLayout, row: PlayerRow): boolean {
  const [fits, setFits] = useState(true)
  useLayoutEffect(() => {
    if (!source || !active) return
    const check = () => setFits(source.fits())
    check()
    return source.onRest(check)
  }, [source, active, layout, row])
  return fits
}

/** A wheel's notches as a zoom factor: a trackpad's many small deltas and
 * a mouse's few large ones zoom at the same rate per pixel. */
export function wheelFactor(deltaY: number, deltaMode: number): number {
  const pixels = deltaMode === 1 ? deltaY * 16 : deltaMode === 2 ? deltaY * 400 : deltaY
  return Math.pow(1.0025, Math.max(-200, Math.min(200, pixels)))
}

/* ---- The source, from sigma ---------------------------------------------------------------- */

type Area = { left: number; right: number; top: number; bottom: number }

/** What the card reads from the live map. */
export function sigmaMiniMapSource(
  renderer: Sigma,
  deps: {
    /** The map the shell leaves showing: where a fit lands. */
    visibleArea: () => Area
    /** The free space between the panels, the window's full height: the view. */
    viewArea: () => Area
    bounds: () => GraphBox | null
    glowColors: () => ReadonlyMap<number, string>
    clusterMembers: () => ReadonlyMap<number, readonly string[]>
    playingKey: () => string | null
  },
): MiniMapSource {
  const graph = renderer.getGraph()
  const camera = renderer.getCamera()
  const position = (key: string): Point | null =>
    graph.hasNode(key) ? { x: graph.getNodeAttribute(key, 'x') as number, y: graph.getNodeAttribute(key, 'y') as number } : null
  return {
    forEachDot(draw) {
      graph.forEachNode((key, attrs) => {
        const kind = attrs.nodeType as string
        if (kind !== 'artist' && kind !== 'release' && kind !== 'recording') return
        if (renderer.getNodeDisplayData(key)?.hidden) return
        draw(attrs.x as number, attrs.y as number, kind)
      })
    },
    *glows() {
      const members = deps.clusterMembers()
      for (const [artistId, color] of deps.glowColors()) {
        const centre = position(String(artistId))
        if (!centre) continue
        let reach = 0
        for (const member of members.get(artistId) ?? []) {
          const p = position(member)
          if (p) reach = Math.max(reach, Math.hypot(p.x - centre.x, p.y - centre.y))
        }
        yield { ...centre, reach, color }
      }
    },
    bounds: deps.bounds,
    view() {
      const area = deps.viewArea()
      const a = renderer.viewportToGraph({ x: area.left, y: area.top })
      const b = renderer.viewportToGraph({ x: area.right, y: area.bottom })
      return { x: [Math.min(a.x, b.x), Math.max(a.x, b.x)], y: [Math.min(a.y, b.y), Math.max(a.y, b.y)] }
    },
    flipY() {
      const { height } = renderer.getDimensions()
      return renderer.viewportToGraph({ x: 0, y: 0 }).y > renderer.viewportToGraph({ x: 0, y: height }).y
    },
    playing() {
      const key = deps.playingKey()
      if (key == null || renderer.getNodeDisplayData(key)?.hidden) return null
      return position(key)
    },
    fits() {
      const bounds = deps.bounds()
      if (!bounds) return true
      const area = deps.visibleArea()
      const corners = [
        renderer.graphToViewport({ x: bounds.x[0], y: bounds.y[0] }),
        renderer.graphToViewport({ x: bounds.x[1], y: bounds.y[1] }),
      ]
      const slack = 4
      return corners.every((c) => c.x >= area.left - slack && c.x <= area.right + slack && c.y >= area.top - slack && c.y <= area.bottom + slack)
    },
    centreOn(point) {
      const area = deps.viewArea()
      const landing = { x: (area.left + area.right) / 2, y: (area.top + area.bottom) / 2 }
      const framed = createNormalizationFunction(renderer.getCustomBBox() ?? renderer.getBBox())(point)
      const state = camera.getState()
      const atLanding = renderer.viewportToFramedGraph(landing, { cameraState: { ...state, x: framed.x, y: framed.y } })
      camera.setState({ x: 2 * framed.x - atLanding.x, y: 2 * framed.y - atLanding.y })
    },
    zoomAbout(point, factor) {
      const ratio = camera.getBoundedRatio(camera.getState().ratio * factor)
      camera.setState(renderer.getViewportZoomedState(renderer.graphToViewport(point), ratio))
    },
    onRest(onRest) {
      let timer: ReturnType<typeof setTimeout> | null = null
      const rendered = () => {
        if (timer != null) clearTimeout(timer)
        timer = setTimeout(() => {
          timer = null
          onRest()
        }, REST_MS)
      }
      renderer.on('afterRender', rendered)
      return () => {
        if (timer != null) clearTimeout(timer)
        renderer.off('afterRender', rendered)
      }
    },
  }
}
