import type Sigma from 'sigma'
import { createNormalizationFunction } from 'sigma/utils'
import { CAPSULE_HEIGHT, INSET, type ShellLayout } from '../shell/layout'

/* Where the map's chrome sits and the mini-map's arithmetic (Legato v4,
 * #639): the toolbar and the mini-map either side of the player, the pills
 * under the capsule, and the mini-map's frame, its view, and what it reads
 * from sigma. MapChrome.tsx and MiniMap.tsx draw them. */

/** Under this gap beside the player, the toolbar lifts clear of it. */
export const TOOLBAR_LIFT_GAP = 68
/** The pills' top: 12px under the capsule. */
export const PILL_TOP = INSET + CAPSULE_HEIGHT + INSET
const EDGE = 12

/** The room either side of the player, between it and the panels: where
 * the toolbar and the mini-map sit. The idle pill is never wider than the
 * player, so this holds for it too. */
export function playerGaps(layout: ShellLayout): { left: number; right: number } {
  const half = layout.playerWidth / 2
  return {
    left: layout.playerCx - half - layout.leftOccupancy,
    right: layout.width - layout.rightOccupancy - (layout.playerCx + half),
  }
}

/** The toolbar's distance from the bottom: 12px in, or lifted to the
 * player's row's top when the gap beside the player is too narrow for it. */
export function toolbarBottom(layout: ShellLayout): number {
  return playerGaps(layout).right < TOOLBAR_LIFT_GAP ? layout.floatingBottom : EDGE
}

/* ---- The mini-map ------------------------------------------------------------------------ */

export const MINI_MAP_WIDTH = 176
export const MINI_MAP_HEIGHT = 124
/** Under this much free space it isn't drawn. */
export const MINI_MAP_MIN_FREE = 520
/** Under this gap beside the player it lifts clear of it. */
export const MINI_MAP_LIFT_GAP = 200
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

/** Where the card sits in the window. */
export function miniMapPlacement(layout: ShellLayout): { left: number; bottom: number } {
  return { left: layout.leftOccupancy + EDGE, bottom: playerGaps(layout).left < MINI_MAP_LIFT_GAP ? layout.floatingBottom : EDGE }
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
