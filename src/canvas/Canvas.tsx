import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import Graph from 'graphology'
import Sigma from 'sigma'
import { createNormalizationFunction } from 'sigma/utils'
import type { NodeLabelDrawingFunction } from 'sigma/rendering'
import EdgeCurveProgram from '@sigma/edge-curve'
import { saveSettledPositions, type GraphEdge, type GraphNode } from './useGraphData'
import { movedSince, savedSpot, startingPositions, type Point } from './savedLayout'
import { useGraph } from './graphContext'
import { EDGE_COLOR } from './edgeTypes'
import { edgeWidthPx } from './edgeWidth'
import { computeClusters } from './clusters'
import { boxOf, drawnKeys, hiddenByShow, inGraph } from './drawnNodes'
import { drawsPerson, personRoles, type GraphChip } from '../panels/mapShow'
import { createForceSimulation, type ForceSimulationHandle, type SimNodeInput } from './forceSimulation'
import { useScanStatus } from '../hooks/useScanStatus'
import { FOLLOW_EASE_PER_TICK, FOLLOW_TARGET_EVERY_TICKS, cameraMoved, easeBBoxToward, type BBox } from './followBuild'
import { useLoadingWait } from '../library/useLoadingWait'
import { NodeCard } from './NodeCard'
import { NODE_CARD_OFFSET, NODE_CARD_WIDTH_PX } from './nodeCardGeometry'
import { NodeHoverPlate } from './NodeHoverPlate'
import { NodePlayingHalo } from './NodePlayingHalo'
import { SelectionRing } from './SelectionRing'
import { MapPills, MapToolbar } from './MapChrome'
import { createFollowAlong, followAfter, type FollowTarget, type FollowTravel } from './followAlong'
import { HALO_CLEARANCE_PX, drawTravelDot, linePoints, placeAt, pointAlong, routePath, travelOnward, travelRoute, type LineOf, type TravelLeg } from './followTravel'
import { badgeAt, createOverlayCanvas, drawRouteLine, drawRouteMarks, getRouteHover, playUpNext, routeNumbered, routeStops, setRouteHover, setRouteShown, subscribeRouteHover, type DrawnStop } from './MapRoute'
import { LINES_UNDER_TRAIL, drawTrailLine, drawTrailRings, trailNodes, trailSummary, useTrailSessions, type TrailPoint } from './MapTrail'
import { drawOutwardLinks, drawOutwardMarks, indexGraph, outwardMarks, useOutward, type GraphIndex, type OutwardMarks } from './outward'
import {
  cancelPathPick,
  chainSteps,
  clearPath,
  drawPathChain,
  drawPathRings,
  getPath,
  getPathPick,
  showPath,
  STOP_RING_OUT,
  usePath,
  usePathPick,
} from './pathBetween'
import {
  addToSelection,
  clearSelection,
  drawSelectionRings,
  extendLasso,
  getSelection,
  lassoPath,
  nodeClick,
  nodesInLasso,
  setSelection,
  toggleSelected,
  useEscapeFirst,
  useSelection,
  type LassoPoint,
} from './lasso'
import { LassoOutline, SelectionBar } from './MapSelection'
import { OutwardPill, PathPill } from './MapPath'
import {
  clearOf,
  mapChromeGroup,
  miniMapShown,
  sigmaMiniMapSource,
  useMiniMapFits,
  type Box,
  type ChromeParts,
  type PlayerRow,
} from './mapChromeGeometry'
import { FirstScanCard, MapNotice } from './MapStates'
import { averageColors, hashCoverUrl, sampleCoverColor } from '../ui/coverColor'
import { ErrorBoundary, RenderError } from '../ui/ErrorBoundary'
import { useShellLayout, type ShellLayout, INSET, CAPSULE_HEIGHT, underPanel } from '../shell/layout'
import { choosePhoneLabelPlaces, labelSpots, phoneLabelSize, placeLabels as placeLabelsInSpots, type LabelBox } from './labelDensity'
import { createEdgeRouter, type EdgeRouter } from './edgeRouting'
import { createTrailingRedraw, crossfadeColor, crossfadeWidth } from './focusFade'
import { placeNodes, usePlacementEvents, usePlacements } from './placed'
import { PlacedPin } from './PlacedPin'
import { HoldGuard, TapGuard, isStylusTouch, isTouchEvent, pinchCameraState, type CameraState, type Point as ScreenPoint } from './touchGestures'
import { pickMouseTarget, pickTapTarget, type TapCandidate } from './tapPick'
import { usePhoneLayout } from '../phone/phoneLayout'
import type { usePlayback } from '../playback/usePlayback'
import type { ResolvedTheme } from '../hooks/useTheme'
import type { MapMode } from '../shell/panels'

/* Node radii, in sigma's screen-referenced units (a size of 4 is a 4px
 * radius at camera ratio 1, growing with the square root of zoom).
 *
 * v2 draws the map as dots, not covers. Covers at node size were the main
 * reason the map was hard to read: a thousand 44px pictures is a mosaic, not
 * a graph. A dot's size and tone now say what it is — an artist is the
 * largest and brightest, its records smaller, its tracks smallest and
 * quietest — and cover colour comes back as each cluster's glow. An artist
 * grows a little with its number of records, capped so a box set doesn't
 * swallow its neighbours. */
const RELEASE_SIZE = 2.6
const RECORDING_SIZE = 1.5
const CREDIT_SIZE = 2.4
/* A record label (#679), the size of a credit: like a person it joins
 * clusters rather than heading one. */
const LABEL_SIZE = 2.4
const OTHER_SIZE = 2
const ARTIST_BASE_SIZE = 3.5
const ARTIST_SIZE_PER_RELEASE = 0.6
const ARTIST_SIZE_MAX_RELEASES = 10

function artistSize(releaseCount: number): number {
  return ARTIST_BASE_SIZE + Math.min(releaseCount, ARTIST_SIZE_MAX_RELEASES) * ARTIST_SIZE_PER_RELEASE
}

/* Edges are hairlines whose on-screen width follows the zoom (edgeWidth.ts):
 * steady from the overview in, thinner zoomed out. A focused cluster's edges
 * draw a third wider than the rest at the same zoom. */
const FOCUSED_EDGE_WIDTH = 4 / 3
/* While something is focused: its cluster's edges in their type colours at
 * 85%; every other edge drops to 60% of its usual (already faint) alpha.
 * Out-of-focus nodes sit at 30%, their labels at 45%. */
const FOCUSED_EDGE_ALPHA = 0.85
const UNFOCUSED_EDGE_ALPHA = 0.6
const UNFOCUSED_NODE_ALPHA = 0.3
const UNFOCUSED_LABEL_ALPHA = 0.45
const UNFOCUSED_GLOW_ALPHA = 0.35
/* "Colour edges by type" off-focus: type hue, but quiet enough that the
 * clusters still read as shapes rather than as a tangle of colour. */
const TYPED_EDGE_ALPHA = 0.35

/* Which focused edges get a type colour, and which hue: the four
 * relationships v2's map names. member_of borrows featured-artist's green. */
const FOCUS_EDGE_TOKEN: Record<string, string> = {
  performed_by: 'performed_by',
  appears_on: 'appears_on',
  produced_by: 'produced_by',
  member_of: 'featured_artist',
}

/* Every colour sigma draws, resolved once per theme from tokens.css (sigma
 * renders to WebGL and never sees CSS), cached in a ref and read by the
 * reducers and the label and glow layers every frame. */
type ThemeColors = {
  node: Record<string, string>
  edgeType: Record<string, string>
  edge: string
  edgeFallback: string
  canvas: string
  ink: string
  ink2: string
  ink3: string
  halo: string
  glowAlpha: number
  accent: string
  onAccent: string
}

const DEFAULT_THEME_COLORS: ThemeColors = {
  node: { artist: '#f2efe9', release: '#b8bcbe', recording: '#6c7174', credit: '#8fd3bd', label: '#74797c', year: '#74797c', work: '#74797c' },
  edgeType: EDGE_COLOR,
  edge: 'rgba(255,255,255,0.075)',
  edgeFallback: 'rgba(255,255,255,0.12)',
  canvas: '#0f1214',
  ink: '#f2efe9',
  ink2: '#a9adaf',
  ink3: '#7e8386',
  halo: '#0f1214',
  glowAlpha: 0.16,
  accent: '#bf68eb',
  onAccent: '#15111c',
}

/* Sigma's colour parser reads hex and comma rgb()/rgba(), not CSS4's
 * space-separated rgb(r g b / a), which is how a browser serialises the
 * translucent tokens. Normalise whatever getComputedStyle hands back. */
function toSigmaColor(css: string, fallback: string): string {
  const value = css.trim()
  if (!value) return fallback
  if (value.startsWith('#')) return value
  const nums = value.match(/[\d.]+%?/g)
  if (!nums || nums.length < 3) return fallback
  const [r, g, b] = nums.slice(0, 3).map(Number)
  if (nums.length < 4) return `rgb(${r},${g},${b})`
  const a = nums[3].endsWith('%') ? Number(nums[3].slice(0, -1)) / 100 : Number(nums[3])
  return `rgba(${r},${g},${b},${a})`
}

function resolveThemeColors(): ThemeColors {
  if (typeof document === 'undefined') return DEFAULT_THEME_COLORS
  const style = getComputedStyle(document.documentElement)
  const read = (name: string, fallback: string) => toSigmaColor(style.getPropertyValue(name), fallback)
  const node: Record<string, string> = {}
  for (const type of Object.keys(DEFAULT_THEME_COLORS.node)) {
    node[type] = read(`--color-node-${type}`, DEFAULT_THEME_COLORS.node[type])
  }
  const edgeType: Record<string, string> = {}
  for (const type of Object.keys(EDGE_COLOR)) {
    edgeType[type] = read(`--color-edge-${type.replace(/_/g, '-')}`, EDGE_COLOR[type])
  }
  const glow = Number.parseFloat(style.getPropertyValue('--map-glow'))
  return {
    node,
    edgeType,
    edge: read('--color-edge', DEFAULT_THEME_COLORS.edge),
    edgeFallback: read('--color-edge-fallback', DEFAULT_THEME_COLORS.edgeFallback),
    canvas: read('--color-canvas', DEFAULT_THEME_COLORS.canvas),
    ink: read('--color-ink', DEFAULT_THEME_COLORS.ink),
    ink2: read('--color-ink-2', DEFAULT_THEME_COLORS.ink2),
    ink3: read('--color-ink-3', DEFAULT_THEME_COLORS.ink3),
    halo: read('--color-halo', DEFAULT_THEME_COLORS.halo),
    glowAlpha: Number.isFinite(glow) ? glow : DEFAULT_THEME_COLORS.glowAlpha,
    accent: read('--color-accent', DEFAULT_THEME_COLORS.accent),
    onAccent: read('--color-on-accent', DEFAULT_THEME_COLORS.onAccent),
  }
}

/* How far in a selection flies. The camera frames the selected node's whole
 * cluster — the point of selecting is to see a record among its siblings,
 * not to stare at one dot — at no more than FOCUS_FILL of the free space,
 * and never deeper than MIN_FOCUS_RATIO (a lone single would otherwise fill
 * the screen) or shallower than the overview. */
const FOCUS_FILL = 0.55
const MIN_FOCUS_RATIO = 0.04
const MAX_FOCUS_RATIO = 1

/* MO-7: a flat fly duration makes a forty-pixel hop crawl and a jump across
 * the whole library feel abrupt. Sub-linear (sqrt) so a merely-far target
 * doesn't take proportionally forever, clamped to the range the punch list
 * measured against the live app — DESIGN.md's original 120-200ms estimate
 * for this behavior only really covers the short end. Distance is measured
 * in on-screen pixels at the moment the fly starts (see flyToNode), not
 * graph units, so it means the same thing at every zoom level. */
const FLY_TO_DURATION_MIN_MS = 180
const FLY_TO_DURATION_MAX_MS = 420
const FLY_TO_DISTANCE_REFERENCE_PX = 2000 // distance at which duration reaches the max

function flyToDurationForDistance(distancePx: number): number {
  const t = Math.min(1, distancePx / FLY_TO_DISTANCE_REFERENCE_PX)
  return FLY_TO_DURATION_MIN_MS + (FLY_TO_DURATION_MAX_MS - FLY_TO_DURATION_MIN_MS) * Math.sqrt(t)
}

/* #56: duration for the one-time settle refit (`end.initialFit` below). A
 * plain constant rather than flyTo's distance-scaled range — this always
 * reframes the whole graph by roughly the same relative amount (seed spread
 * to settled equilibrium), not a variable hop to one node, so there's no
 * distance to scale against. Above DESIGN.md's headline 120-200ms: it's
 * animating every node's screen position at once (see animateBBox), not one
 * element moving, and needs a beat longer to read as a deliberate reframe
 * rather than a fast blur. */
const SETTLE_REFIT_DURATION_MS = 320

/* Hover dwell + dim crossfade (MO-6). Engaging the dim only after a short
 * dwell keeps a cursor merely passing over a dense cluster from strobing
 * enterNode/leaveNode dozens of times; crossfading it in and out keeps
 * leaving a node from snapping the whole canvas back at once. */
/* How far the pointer has to travel between mousedown and mouseup for the
 * gesture to be a drag rather than a click. Four pixels is below the smallest
 * deliberate drag and above the jitter a hand produces holding still on a
 * button. */
const DRAG_THRESHOLD_PX = 4

const HOVER_DWELL_MS = 90 // was --motion-instant's value before the gpui-kit port zeroed that token; a debounce threshold, not a transition, so it keeps its own number
/* How long the map has to be still under a resting pointer before hover is
 * picked again (#450). Long enough that a fly or a zoom doesn't hover every
 * node it passes under the pointer, short enough to land before a hand
 * that's waiting for the map to stop clicks. */
const HOVER_REPICK_MS = 100
const DIM_CROSSFADE_MS = 120 // --motion-exit

function osPrefersReducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/* The only two things in this file that can't be CSS — WebGL has no
 * transitions of its own. One scalar, one rAF loop, terminates on reaching
 * its target: not an ongoing animation, so it doesn't fall foul of "nothing
 * animates on a loop". Snaps straight to the target when reduced motion
 * applies — the OS preference, or the app's own force-on override (see the
 * Settings "reduced motion" toggle). Returns a cancel function so a new
 * animation can interrupt one in flight without it fighting over the same
 * value. */
function animateScalar(
  from: number,
  to: number,
  durationMs: number,
  onFrame: (value: number) => void,
  reducedMotion: boolean,
  onDone?: () => void,
): () => void {
  if (reducedMotion) {
    onFrame(to)
    onDone?.()
    return () => {}
  }
  const start = performance.now()
  let raf = requestAnimationFrame(function step(now) {
    const t = Math.min(1, (now - start) / durationMs)
    // Approximates --ease-out (cubic-bezier(0.2, 0, 0, 1)) closely enough for
    // a canvas scalar: starts fast, decelerates into place.
    const eased = 1 - (1 - t) ** 3
    onFrame(from + (to - from) * eased)
    if (t < 1) {
      raf = requestAnimationFrame(step)
    } else {
      onDone?.()
    }
  })
  return () => cancelAnimationFrame(raf)
}

/* #56: the settle-time camera refit (see `end.initialFit` below) used to call
 * setCustomBBox once, straight to the settled bbox. Every node's on-screen
 * position is a function of the *current* bbox — Sigma renormalizes every
 * node's coordinate against it on the next process(), not just the camera —
 * so a single hard swap moved every node on screen in the same frame. That
 * read as the whole graph jittering, not as a camera move. Interpolating the
 * bbox itself, frame by frame, keeps the same renormalization but spreads it
 * across a short ease instead of one jump, matching how flyTo above already
 * treats a programmatic reframe (DESIGN.md's Motion section: "camera moves to
 * a searched node" are eased, unlike direct-manipulation pan/zoom/drag). */
function animateBBox(
  renderer: Sigma,
  from: { x: [number, number]; y: [number, number] },
  to: { x: [number, number]; y: [number, number] },
  durationMs: number,
  reducedMotion: boolean,
): () => void {
  if (reducedMotion) {
    renderer.setCustomBBox(to)
    renderer.refresh()
    return () => {}
  }
  const start = performance.now()
  const lerp = (a: number, b: number, t: number) => a + (b - a) * t
  let raf = requestAnimationFrame(function step(now) {
    const t = Math.min(1, (now - start) / durationMs)
    // Same --ease-out approximation as animateScalar above.
    const eased = 1 - (1 - t) ** 3
    renderer.setCustomBBox({
      x: [lerp(from.x[0], to.x[0], eased), lerp(from.x[1], to.x[1], eased)],
      y: [lerp(from.y[0], to.y[0], eased), lerp(from.y[1], to.y[1], eased)],
    })
    renderer.refresh()
    if (t < 1) raf = requestAnimationFrame(step)
  })
  return () => cancelAnimationFrame(raf)
}


function parseColorChannels(color: string): [number, number, number, number] {
  if (color.startsWith('#')) {
    const n = Number.parseInt(color.slice(1, 7), 16)
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 1]
  }
  const m = color.match(/[\d.]+/g)
  return m ? [Number(m[0]), Number(m[1]), Number(m[2]), m[3] != null ? Number(m[3]) : 1] : [255, 255, 255, 1]
}

/* Mixes toward another colour as `t` goes 0 -> 1, always resolving to an
 * opaque rgb(). Nodes recede this way rather than by alpha: sigma's node
 * program draws a translucent fill as solid, so "30% opacity" is a mix
 * toward the canvas. */
function mixToward(color: string, toward: string, t: number): string {
  if (t <= 0) return color
  const [ar, ag, ab] = parseColorChannels(color)
  const [br, bg, bb] = parseColorChannels(toward)
  const k = Math.min(1, t)
  return `rgb(${Math.round(ar + (br - ar) * k)},${Math.round(ag + (bg - ag) * k)},${Math.round(ab + (bb - ab) * k)})`
}

/* An edge's emphasis is its colour's own alpha, scaled here. The result
 * still has to go through premultiplied() before sigma draws it. */
function withAlphaFactor(color: string, factor: number, baseAlpha?: number): string {
  const [r, g, b, a] = parseColorChannels(color)
  return `rgba(${r},${g},${b},${(baseAlpha ?? a) * factor})`
}

/* Sigma blends with gl.ONE, gl.ONE_MINUS_SRC_ALPHA, the premultiplied-alpha
 * equation, but its line shader writes a colour's channels as given. So a
 * translucent edge colour has to arrive already multiplied by its alpha;
 * otherwise its full-strength rgb is added over whatever is beneath. The
 * paper theme's dark 11% hairlines came out lighter than the canvas and
 * vanished, and the dark theme's 7.5% white ones drew as solid white. */
function premultiplied(color: string): string {
  const [r, g, b, a] = parseColorChannels(color)
  return `rgba(${Math.round(r * a)},${Math.round(g * a)},${Math.round(b * a)},${a})`
}

/* The hue an edge of this type shows when it's coloured at all: the user's
 * own override from the old map settings first, then the curated palette. */
function edgeHue(type: string, overrides: Record<string, string>, colors: ThemeColors): string {
  const token = FOCUS_EDGE_TOKEN[type] ?? type
  return overrides[type] ?? colors.edgeType[token] ?? colors.edgeFallback
}

function nodeKey(id: number): string {
  return String(id)
}

function quantile(sorted: number[], q: number): number {
  const index = Math.min(sorted.length - 1, Math.max(0, Math.round((sorted.length - 1) * q)))
  return sorted[index]
}

/* The viewport sigma normalises against.
 *
 * Sigma fits the graph's full extent by default, which makes the whole canvas
 * hostage to a single far-flung node: drag one album to the far left and every
 * other node collapses into an unreadable clump. That is not hypothetical —
 * it was the state of the real library, where one dragged node sat ~78,000
 * units from the other 397 and squeezed them into ~6% of the viewport.
 *
 * A node dropped far from the pack doesn't necessarily drift back on its
 * own — forceLink's spring is deliberately weak, so a single
 * far-flung node can sit there for a while, or indefinitely if nothing pulls
 * on it. The fix belongs here rather than in the physics: frame the bulk of
 * the graph and let outliers sit off-screen until the user pans to them. */
function robustBBox(graph: Graph): { x: [number, number]; y: [number, number] } | null {
  if (graph.order === 0) return null

  const xs: number[] = []
  const ys: number[] = []
  graph.forEachNode((_key, attrs) => {
    xs.push(attrs.x as number)
    ys.push(attrs.y as number)
  })
  xs.sort((a, b) => a - b)
  ys.sort((a, b) => a - b)

  // Too few nodes for percentiles to mean anything — show everything.
  const [lo, hi] = graph.order < 20 ? [0, 1] : [0.01, 0.99]

  const pad = (min: number, max: number): [number, number] => {
    const span = max - min
    const margin = span === 0 ? 1 : span * 0.08
    return [min - margin, max + margin]
  }

  return {
    x: pad(quantile(xs, lo), quantile(xs, hi)),
    y: pad(quantile(ys, lo), quantile(ys, hi)),
  }
}


type Area = { left: number; right: number; top: number; bottom: number }

/** On a phone, how much of the top and bottom of the screen the shell's
 * floating chrome and its sheet cover, in px. */
export type MapInsets = { top: number; bottom: number }

/* The rectangle of the window the shell leaves uncovered, in viewport px:
 * between the left and right occupancy, below the capsule, above the
 * player's row, and clear of the map's toolbar and mini-map (#675). The
 * camera has to know it — sigma has no idea the glass is there, and a node
 * fitted under a panel is visible but unreachable.
 *
 * Read from the live shell layout (through a ref), so opening a panel moves
 * where the next fit or fly lands without rebuilding the renderer. */
function freeArea(renderer: Sigma, layout: ShellLayout, chrome: ChromeParts | null): Area {
  const dims = renderer.getDimensions()
  const area = {
    left: layout.leftOccupancy,
    right: dims.width - layout.rightOccupancy,
    top: INSET + CAPSULE_HEIGHT + INSET,
    bottom: dims.height - layout.floatingBottom,
  }
  if (!chrome) return area
  const group = mapChromeGroup(layout, chrome)
  return clearOf(area, [group.toolbar, group.miniMap].filter((part): part is Box => part != null))
}

/* A phone's map runs edge to edge, under the status bar, the floating
 * search and the sheet (Legato Mobile v2). There's no rail or panel beside
 * it: what's uncovered is the full width, between the insets the shell says
 * its chrome covers. */
function phoneArea(renderer: Sigma, insets: MapInsets): Area {
  const dims = renderer.getDimensions()
  return { left: 0, right: dims.width, top: insets.top, bottom: dims.height - insets.bottom }
}

function phoneInsets(layout: ShellLayout): MapInsets {
  return { top: layout.mapTop ?? 0, bottom: layout.floatingBottom }
}

function centreOf(area: Area): { x: number; y: number } {
  return { x: (area.left + area.right) / 2, y: (area.top + area.bottom) / 2 }
}

/* Where a selected node should land: placed so the node and its card,
 * which opens NODE_CARD_OFFSET to the node's right and above it, sit
 * together in the middle of the free space. Clamped left when the free
 * strip is narrower than the pair. */
function flyLandingPoint(area: Area): { x: number; y: number } {
  const pairWidth = NODE_CARD_OFFSET.x + NODE_CARD_WIDTH_PX
  const freeWidth = area.right - area.left
  const x = freeWidth >= pairWidth + 80 ? area.left + (freeWidth - pairWidth) / 2 : area.left + 40
  // The card rises NODE_CARD_OFFSET.y above the node and hangs about 140px
  // below it; centre that span, not the node.
  return { x, y: (area.top + area.bottom) / 2 - 50 }
}

/* The camera ratio that fits a set of nodes into FOCUS_FILL of the free
 * area. Sigma frames graph coordinates into a unit square, and at ratio r
 * one framed unit spans k/r viewport pixels — k measured here by asking
 * sigma to convert two points at ratio 1, so it stays right through sigma's
 * own padding and aspect handling. */
function ratioToFit(renderer: Sigma, graph: Graph, keys: Iterable<string>, area: Area): number {
  const box = boxOf(graph, keys, createNormalizationFunction(renderer.getCustomBBox() ?? renderer.getBBox()))
  if (!box) return MAX_FOCUS_RATIO
  const { minX, minY, maxX, maxY } = box
  const unit = { cameraState: { x: 0.5, y: 0.5, ratio: 1, angle: 0 } }
  const a = renderer.viewportToFramedGraph({ x: 0, y: 0 }, unit)
  const b = renderer.viewportToFramedGraph({ x: 100, y: 100 }, unit)
  const pxPerUnitX = 100 / Math.max(1e-9, Math.abs(b.x - a.x))
  const pxPerUnitY = 100 / Math.max(1e-9, Math.abs(b.y - a.y))
  const needed = Math.max(
    ((maxX - minX) * pxPerUnitX) / (FOCUS_FILL * Math.max(1, area.right - area.left)),
    ((maxY - minY) * pxPerUnitY) / (FOCUS_FILL * Math.max(1, area.bottom - area.top)),
  )
  return Math.min(MAX_FOCUS_RATIO, Math.max(MIN_FOCUS_RATIO, needed))
}

/* The initial fit and the "re-center" reframe pad the graph's bbox so that,
 * fitted edge to edge, its content lands inside the free area instead. A
 * rectangle, because sigma's bbox fit only understands one. */
function insetForShell(
  renderer: Sigma,
  bbox: { x: [number, number]; y: [number, number] },
  area: Area,
): { x: [number, number]; y: [number, number] } {
  const dims = renderer.getDimensions()
  const innerW = area.right - area.left
  const innerH = area.bottom - area.top
  if (innerW <= 0 || innerH <= 0) return bbox

  const bw = bbox.x[1] - bbox.x[0]
  const bh = bbox.y[1] - bbox.y[0]
  const padXLeft = (area.left / innerW) * bw
  const padXRight = ((dims.width - area.right) / innerW) * bw
  const padForScreenTop = (area.top / innerH) * bh
  const padForScreenBottom = ((dims.height - area.bottom) / innerH) * bh

  // Whether graph y grows up or down the screen is baked into sigma's
  // matrix, so ask rather than assume.
  const yAtScreenTop = renderer.viewportToGraph({ x: dims.width / 2, y: 0 }).y
  const yAtScreenBottom = renderer.viewportToGraph({ x: dims.width / 2, y: dims.height }).y
  const [padAtYMin, padAtYMax] =
    yAtScreenTop > yAtScreenBottom ? [padForScreenBottom, padForScreenTop] : [padForScreenTop, padForScreenBottom]

  return {
    x: [bbox.x[0] - padXLeft, bbox.x[1] + padXRight],
    y: [bbox.y[0] - padAtYMin, bbox.y[1] + padAtYMax],
  }
}

/* #127/H9: "the map spread out of view" recovery. A maxed-out repel slider
 * (or, less directly, a dragged-far outlier that robustBBox above already
 * knows to ignore) can push the graph's own mass entirely off screen — the
 * canvas then looks empty, not lost, with nothing on it to click "recenter"
 * on. rangesOverlap is the one genuinely pure piece of this (see
 * mapPresets.spec.ts's sibling for the rest of #127's pure logic); the two
 * below it need a live Sigma renderer for coordinate conversion and aren't
 * worth mocking one for. */

/** True when the two closed intervals share any point at all. */
function rangesOverlap(a: [number, number], b: [number, number]): boolean {
  return a[0] <= b[1] && b[0] <= a[1]
}

/** Screen-space rectangle, in this renderer's own viewport pixels, that a
 * graph-space bbox projects to right now. Four corners, not two — camera
 * angle is normally 0 here, but nothing about Sigma's camera model
 * guarantees that stays true, and min/max over all four is correct either
 * way. */
function graphViewportRect(
  renderer: Sigma,
  bbox: { x: [number, number]; y: [number, number] },
): { x: [number, number]; y: [number, number] } {
  const corners = [
    renderer.graphToViewport({ x: bbox.x[0], y: bbox.y[0] }),
    renderer.graphToViewport({ x: bbox.x[1], y: bbox.y[0] }),
    renderer.graphToViewport({ x: bbox.x[0], y: bbox.y[1] }),
    renderer.graphToViewport({ x: bbox.x[1], y: bbox.y[1] }),
  ]
  const xs = corners.map((c) => c.x)
  const ys = corners.map((c) => c.y)
  return { x: [Math.min(...xs), Math.max(...xs)], y: [Math.min(...ys), Math.max(...ys)] }
}

/** True once the graph's own mass (robustBBox, not a stray outlier) has
 * drifted entirely off screen — checked only on the simulation's own `end`
 * event (see `end.outOfViewCheck` below), not every tick or every camera
 * pan. Sorting every node's x/y for robustBBox on every animation frame
 * would be real, needless cost, and "spread off screen" is a
 * physics-settling condition, not a pan gesture — panning the camera away
 * on purpose is a different thing and correctly doesn't trip this. */
function graphOutOfView(renderer: Sigma, graph: Graph): boolean {
  const bbox = robustBBox(graph)
  if (!bbox) return false
  const rect = graphViewportRect(renderer, bbox)
  const dims = renderer.getDimensions()
  return !rangesOverlap(rect.x, [0, dims.width]) || !rangesOverlap(rect.y, [0, dims.height])
}

/* A node's display attributes: a dot, sized and coloured by type. No x/y
 * here — position is syncGraph's job, and only for a node's first
 * appearance; after that it belongs to the live force simulation, and a
 * resync must never stomp it back to stale server truth. `nodeType` is
 * carried separately from sigma's display `type` because the reducers key
 * visibility, size multipliers and labels on the domain type. */
function nodeAttributes(node: GraphNode, size: number, colors: ThemeColors): Record<string, unknown> {
  return { label: node.title, size, color: colors.node[node.type] ?? colors.node.label, type: 'circle', nodeType: node.type }
}

function hasPosition(node: GraphNode): boolean {
  return savedSpot(node) != null || (node.seed_x != null && node.seed_y != null)
}

/* Updates the graphology instance in place to match the latest fetch —
 * add/update/remove, never drop-and-rebuild — so the renderer subscribed to
 * it never needs tearing down for a data refresh, and the camera never
 * resets under the user.
 *
 * A node new to the graph starts where savedLayout.ts's startingPositions
 * says: its saved spot, beside its placed neighbours, or its seed. Returns
 * the ones it added at their saved resting spot (#274), which the
 * simulation shows as they are.
 *
 * A person whose roles are all hidden is left out of the graph entirely,
 * physics included (inGraph, #24, #592): a person the map options hide
 * shouldn't pull on the map they're not drawn on. So is a record label
 * while its chip is off (#679). The other "show" toggles only hide nodes at
 * render time (the node reducer), so hiding tracks doesn't change the shape
 * of the map, only what's drawn on it. */
function syncGraph(
  graph: Graph,
  nodes: GraphNode[],
  edges: GraphEdge[],
  drawsPerson: (id: number) => boolean,
  labels: boolean,
  sizeOf: (node: GraphNode) => number,
  colors: ThemeColors,
): Map<string, Point> {
  const wantedNodes = new Map<string, GraphNode>()
  for (const node of nodes) {
    if (!hasPosition(node)) continue // no position yet — nothing to plot
    if (!inGraph(node, drawsPerson, labels)) continue
    wantedNodes.set(nodeKey(node.id), node)
  }

  graph.forEachNode((key) => {
    if (!wantedNodes.has(key)) graph.dropNode(key)
  })
  const fresh: GraphNode[] = []
  for (const [key, node] of wantedNodes) {
    if (graph.hasNode(key)) {
      graph.mergeNodeAttributes(key, nodeAttributes(node, sizeOf(node), colors)) // never x/y — see nodeAttributes above
    } else {
      fresh.push(node)
    }
  }
  const starts = startingPositions(fresh, edges, (id) => {
    const key = nodeKey(id)
    if (!graph.hasNode(key)) return null
    return { x: graph.getNodeAttribute(key, 'x') as number, y: graph.getNodeAttribute(key, 'y') as number }
  })
  const addedAtRest = new Map<string, Point>()
  for (const node of fresh) {
    const start = starts.get(node.id)
    if (!start) continue
    const key = nodeKey(node.id)
    graph.addNode(key, { ...nodeAttributes(node, sizeOf(node), colors), x: start.x, y: start.y })
    if (start.atRest) addedAtRest.set(key, { x: start.x, y: start.y })
  }

  // Keyed by (from, to, type): two nodes can share more than one relation,
  // and a plain Graph allows one edge per pair — hence the multigraph.
  const wantedEdgeKeys = new Set<string>()
  for (const edge of edges) {
    const from = nodeKey(edge.from_node)
    const to = nodeKey(edge.to_node)
    if (!graph.hasNode(from) || !graph.hasNode(to)) continue
    const edgeKey = `${from}->${to}::${edge.type}`
    wantedEdgeKeys.add(edgeKey)
    if (graph.hasEdge(edgeKey)) continue
    // The size and colour here are only pre-first-paint placeholders; the
    // edge reducer recomputes both from the zoom, relType and focus.
    graph.addEdgeWithKey(edgeKey, from, to, { size: 1, color: colors.edge, relType: edge.type })
  }

  graph.forEachEdge((edgeKey) => {
    if (!wantedEdgeKeys.has(edgeKey)) graph.dropEdge(edgeKey)
  })
  return addedAtRest
}

type Props = {
  selectedNodeId: number | null
  onSelectNode: (id: number | null) => void
  /** #644: a finger held still on a node, on a phone: its map actions. The
   * release after it isn't a tap. Without it a hold does nothing. */
  onHoldNode?: (id: number) => void
  /** "details ›" on the node card: opens the right-hand details panel. */
  onOpenDetails: () => void
  playback: Pick<ReturnType<typeof usePlayback>, 'playNode' | 'playAlbum' | 'playTracks' | 'queueTracks' | 'status' | 'queueBusy' | 'upNext' | 'queueSource' | 'next'>
  onStats?: (stats: { nodes: number; edges: number }) => void
  /** Settings "hover-dim": a held hover focuses the hovered node's
   * neighbourhood the way a selection focuses a cluster. */
  dimOnHoverEnabled?: boolean
  /** Settings "reduced motion" — force-on only, layered over the OS's own. */
  reducedMotionForced?: boolean
  /** Map options "show": which node types are drawn. */
  showArtists: boolean
  showReleases: boolean
  showTracks: boolean
  /** Map options' role chips (#592): a person is drawn while any role they
   * hold is on. Unlike the three above, this gates whether a person is in
   * the graph at all. useShownRoles keeps it one set until a chip moves.
   * It carries the labels chip too (#679), which gates labels the same way. */
  shownRoles: ReadonlySet<GraphChip>
  /** Map options "artist labels". */
  showArtistLabels: boolean
  /** Map options "People labels" (#467): with it off, people stay on the
   * map without their names. */
  showCreditLabels: boolean
  /** Map options "colour edges by type": type hues on every edge, not just
   * a selection's cluster. */
  colourEdgesByType: boolean
  /** Per-type size multipliers (#29), which the map options' one node
   * size slider sets together (#467), and the shipped map settings' user
   * edge colours, which no v2 control writes any more, though a library
   * that set them keeps them. */
  nodeSizeMultipliers: Record<string, number>
  edgeColorOverrides: Record<string, string>
  /** Map options "line width" (#467): scales every edge's width on top of
   * the zoom rule (edgeWidth.ts). The shipped settings' edge thickness
   * isn't read, so a stale value from before v2 can't come back. */
  edgeWidthScale: number
  /** Map options "lock layout" — freezes the live simulation, keeps drag. */
  nodesLocked: boolean
  /** Map options "Keep lines clear" (Legato v4, #638): lines keep clear of
   * dots and labels they don't connect. Off, the map draws as before v4. */
  keepLinesClear?: boolean
  /** Map options' layout presets and sliders — live simulation inputs. */
  forceCenterStrength: number
  forceRepelStrength: number
  forceLinkStrength: number
  linkDistance: number
  /** #127/H9: the out-of-view notice's "restore defaults". */
  onRestoreDefaults?: () => void
  /** The map options popover's content, opened from the map toolbar. */
  mapOptions: ReactNode
  /** The zoom, fit and map options toolbar. The phone layout has none:
   * pinch and double tap zoom there (#389). */
  toolbar?: boolean
  /** #136: tells the renderer to re-resolve every colour it draws. */
  theme: ResolvedTheme
  /** The phone layout (Legato Mobile v2): the map runs edge to edge under
   * the shell's floating chrome and sheet, takes touch, draws no node card,
   * and draws fewer, smaller labels. Defaults to usePhoneLayout(). */
  phone?: boolean
  /** On a phone, what the shell's floating search and chips cover at the
   * top and its sheet at the bottom. Fits and flies keep nodes clear of
   * them, and a label under them doesn't count towards the dozen. Defaults
   * to what the phone shell's layout says: its mapTop and floatingBottom. */
  mapInsets?: MapInsets
  /** Legato v4 (#639): what the map shows about what's playing: follow
   * along, the queue as a route and the listening trail (mapModes.ts). The
   * phone's map has none of them until its tool column does (the phone's
   * follow-up to #644). */
  mapMode?: MapMode
  onMapModeChange?: (mode: MapMode) => void
  /** Settings' "show the mini-map" (#639). */
  miniMap?: boolean
  /** What the player's row draws right now: the player, the idle pill or
   * nothing. The toolbar and the mini-map lift clear of it only when it's
   * there and reaches them (#675). */
  playerRow?: PlayerRow
}

export type CanvasHandle = {
  /** Selects nothing itself — animates the camera to frame the node's
   * cluster, landing the node where its card has room. Search results,
   * connection chips and worklist rows all come through here, so arriving
   * from anywhere leaves the map in the same place. */
  flyToNode: (nodeId: number) => void
  /** Selects nothing itself either. Frames the node's cluster as
   * flyToNode does, with the node centred in the map left showing above a
   * sheet `bottomInset` px tall, and below `topInset` (by default, the top
   * of the map the shell leaves showing). A phone's node detail calls it
   * with the medium detent's height, and "show on map" with whatever the
   * sheet is at. On a phone the node's label then draws first. Snaps under
   * reduced motion. */
  centreNodeAbove: (nodeId: number, options: { bottomInset: number; topInset?: number }) => void
  /** #634: flies to the node as flyToNode does, but only if it, or the card
   * beside it, is under a side panel (layout.ts underPanel); otherwise the
   * camera stays where it is. A panel resized over the selection. */
  revealNode: (nodeId: number) => void
  /** #468: lights a set of nodes and only the edges between them, and
   * frames them in the map the shell leaves showing, selecting nothing: an
   * Insights card's bridge, family or path, shown whole. Nodes the map
   * doesn't draw (#482: a person whose roles are hidden, a label, a kind
   * the show chips hide) are left out of both. Selecting a node, clicking the empty map or
   * another call ends it. False, changing nothing, when the map draws none
   * of them. */
  focusNodes: (nodeIds: number[]) => boolean
  /** The toolbar's "fit the map", for the command (#641). */
  fitMap: () => void
  /** Opens the toolbar's map options, for the command (#641). Nothing
   * shows where there's no toolbar. */
  openMapOptions: () => void
}

/* 'playing' is the playing track's own label while the map follows it
 * along (#639); 'stop' is each stop's on a path between two (#640); 'label'
 * is a record label's name (#679). */
type LabelKind = 'artist' | 'release' | 'credit' | 'label' | 'playing' | 'stop'

/* What a selection or a held hover brings forward: a set of node keys, and
 * — for a selection — the cluster whose glow stays at full strength.
 * `among` lights only the edges with both ends in the set, for a set shown
 * whole (focusNodes), where its neighbours' edges would hide the path. */
type Focus = { keys: Set<string>; cluster: number | null; among?: boolean }

/* A selected node focuses its whole cluster, plus its own neighbours (so a
 * producer, who has no cluster, focuses everything they produced). */
function focusFor(nodeId: number, graph: Graph | null, clusterOf: Map<number, number>, members: Map<number, string[]>): Focus {
  const key = nodeKey(nodeId)
  const cluster = clusterOf.get(nodeId) ?? null
  const keys = new Set<string>(cluster != null ? (members.get(cluster) ?? []) : [])
  keys.add(key)
  if (graph?.hasNode(key)) for (const neighbour of graph.neighbors(key)) keys.add(neighbour)
  return { keys, cluster }
}

/* Physics keeps nodes apart by their drawn radius plus this much, so dots in
 * a cluster sit close without overlapping. */
const COLLIDE_PADDING = 1.5

/* How much further out the followed track's label sits than a dot's own,
 * so it clears the playing halo (NodePlayingHalo's clearance). */
const PLAYING_LABEL_CLEARANCE = 7
/* And a path's stop's, so it clears the stop's ring (#640): 10px from the
 * dot, as the board places it. */
const STOP_LABEL_CLEARANCE = STOP_RING_OUT - 1

/* Under this much free space, play outward's pill drops its "reach" label,
 * as the board's does when narrow (#640). */
const OUTWARD_PILL_NARROW = 640

/* How long the free space has to hold still, after a panel opens or the
 * window resizes, before a following camera glides to its new middle. */
const FOLLOW_LAYOUT_REST_MS = 200

/* #676: a travel's route is in view when it's this far inside the free
 * space all round; otherwise the camera frames it first, the route filling
 * at most this much of the free space. The halo's glow, at 55% as
 * NodePlayingHalo's, is the travelling dot's too. */
const TRAVEL_FRAME_MARGIN_PX = 32
const TRAVEL_FRAME_FILL = 0.8
const TRAVEL_GLOW_ALPHA = 0.55

export default forwardRef<CanvasHandle, Props>(function Canvas(
  {
    selectedNodeId,
    onSelectNode,
    onHoldNode,
    onOpenDetails,
    playback,
    onStats,
    dimOnHoverEnabled = true,
    reducedMotionForced = false,
    showArtists,
    showReleases,
    showTracks,
    shownRoles,
    showArtistLabels,
    showCreditLabels,
    colourEdgesByType,
    nodeSizeMultipliers,
    edgeColorOverrides,
    edgeWidthScale,
    nodesLocked,
    keepLinesClear = true,
    forceCenterStrength,
    forceRepelStrength,
    forceLinkStrength,
    linkDistance,
    onRestoreDefaults,
    mapOptions,
    toolbar = true,
    theme,
    phone: phoneProp,
    mapInsets,
    mapMode,
    onMapModeChange,
    miniMap = true,
    playerRow = 'player',
  },
  ref,
) {
  const containerRef = useRef<HTMLDivElement>(null)
  const graphRef = useRef<Graph | null>(null)
  const rendererRef = useRef<Sigma | null>(null)
  const simulationRef = useRef<ForceSimulationHandle | null>(null)
  // #274: where each node was last saved on the server, so a settle sends
  // only what moved since. Keyed like the graph.
  const savedPositionsRef = useRef(new Map<string, Point>())
  const { nodes, edges, loading, byId } = useGraph()
  const scanStatus = useScanStatus()
  // A first scan is still adding to the map. Read by the renderer effect's
  // followBuild, which mounts once and can't see props or state.
  const buildingRef = useRef(false)
  buildingRef.current = scanStatus.scanning && scanStatus.firstScan
  // Set when a map first fills from seeds; cleared once it has settled, or
  // the moment the camera is moved (see followBuild).
  const followBuildRef = useRef<{ camera: CameraState } | null>(null)
  const layout = useShellLayout()
  const layoutRef = useRef(layout)
  // What the map's toolbar and mini-map are drawn with, for freeArea: null
  // while they aren't (#675). Set below, where they're worked out.
  const chromeRef = useRef<ChromeParts | null>(null)
  const phoneLayout = usePhoneLayout()
  const phone = phoneProp ?? phoneLayout
  const phoneRef = useRef(phone)
  const mapInsetsRef = useRef(mapInsets)
  // The node centreNodeAbove last centred: on a phone its label draws first.
  const centredKeyRef = useRef<string | null>(null)

  // Legato v4 (#639): the map's modes, read by the renderer effect.
  const mapModeRef = useRef(mapMode)
  mapModeRef.current = mapMode
  const onMapModeChangeRef = useRef(onMapModeChange)
  onMapModeChangeRef.current = onMapModeChange
  // A hand on the camera: a pan, a zoom, a drag, a selection, "show on the
  // map", the toolbar's zoom and fit, the mini-map. Follow along pauses
  // (followAlong.ts); following never fights the hand.
  const userMoved = useCallback(() => {
    const mode = mapModeRef.current
    if (mode?.follow === 'following') onMapModeChangeRef.current?.({ ...mode, follow: followAfter(mode.follow, 'userMoved') })
  }, [])

  // The part of the map the shell leaves uncovered, by layout.
  const visibleArea = useCallback((renderer: Sigma): Area => {
    const layout = layoutRef.current
    if (!phoneRef.current) return freeArea(renderer, layout, chromeRef.current)
    return phoneArea(renderer, mapInsetsRef.current ?? phoneInsets(layout))
  }, [])

  // Cluster membership, recomputed only when the data changes, and the
  // reverse index (artist → member keys) the focus and the glows read.
  const clusters = useMemo(() => computeClusters(nodes, edges), [nodes, edges])
  const clusterMembers = useMemo(() => {
    const members = new Map<number, string[]>()
    for (const [id, artist] of clusters.clusterOf) {
      const list = members.get(artist) ?? []
      list.push(nodeKey(id))
      members.set(artist, list)
    }
    return members
  }, [clusters])
  const clustersRef = useRef(clusters)
  const clusterMembersRef = useRef(clusterMembers)
  // What a phone ranks an unpinned label by: an artist's records and
  // tracks; a record's tracks; a credit's connections. Only a phone ranks
  // this way, so the desktop never pays for it.
  const labelWeights = useMemo(() => {
    const weights = new Map<string, { records: number; tracks: number }>()
    if (!phone) return weights
    const typeOf = new Map(nodes.map((n) => [n.id, n.type]))
    const weight = (id: number) => {
      const key = nodeKey(id)
      let w = weights.get(key)
      if (!w) weights.set(key, (w = { records: 0, tracks: 0 }))
      return w
    }
    for (const [artist, releases] of clusters.releasesOf) weight(artist).records = releases.length
    for (const [id, artist] of clusters.clusterOf) if (typeOf.get(id) === 'recording') weight(artist).tracks++
    for (const edge of edges) {
      if (edge.type === 'appears_on' && typeOf.get(edge.to_node) === 'release') weight(edge.to_node).tracks++
      if (typeOf.get(edge.to_node) === 'credit' || typeOf.get(edge.to_node) === 'label') weight(edge.to_node).tracks++
      if (typeOf.get(edge.from_node) === 'credit') weight(edge.from_node).tracks++
    }
    return weights
  }, [phone, nodes, edges, clusters])
  const labelWeightsRef = useRef(labelWeights)
  useEffect(() => {
    labelWeightsRef.current = labelWeights
  }, [labelWeights])
  const selectionFocusRef = useRef<Focus | null>(null)
  // #639: while the map follows along with nothing selected, the playing
  // node's cluster is the focused one, under any other focus.
  const followFocusRef = useRef<Focus | null>(null)
  // The playing node's key while the map follows it: its label draws first.
  const followLabelKeyRef = useRef<string | null>(null)
  // What the route and the trail draw (#639), read on every frame: the
  // route's playing node and queue, whether it numbers its stops (#669),
  // and the trail's tracks, oldest first.
  // And #640's: play outward's rings, badges and links, the path's chain
  // and stops, and the selection's rings. `dimLines` is the trail's or a
  // path's: every other line at 60%.
  const modesDrawRef = useRef<{
    route: { playing: string | null; queue: string[]; numbered: boolean } | null
    trail: number[] | null
    playing: string | null
    outward: OutwardMarks | null
    path: { chain: string[][]; stops: string[] } | null
    selection: string[] | null
    dimLines: boolean
  }>({
    route: null,
    trail: null,
    playing: null,
    outward: null,
    path: null,
    selection: null,
    dimLines: false,
  })
  // A path's stops: their labels draw first, as the playing track's do.
  const pathLabelKeysRef = useRef<ReadonlySet<string>>(new Set())
  const playbackRef = useRef(playback)
  playbackRef.current = playback
  const followRef = useRef<ReturnType<typeof createFollowAlong> | null>(null)
  // #676: the travel under way, which the modes overlay draws on every
  // frame, and whether there is one: the halo waits for its dot to land.
  const travelRef = useRef<FollowTravel | null>(null)
  const [travelling, setTravelling] = useState(false)
  // The graph's index, for the lines a travel takes.
  const graphIndexRef = useRef<GraphIndex | null>(null)
  // #468: a set shown by focusNodes, under a selection and over a hover.
  const groupFocusRef = useRef<Focus | null>(null)
  // Set by the renderer effect: re-evaluates which focus applies after the
  // selection changes from outside it.
  const applyFocusRef = useRef<() => void>(() => {})
  // Artist id → its cluster's glow colour, filled in as covers are sampled.
  const glowColorsRef = useRef(new Map<number, string>())

  // Where the camera goes to frame a node's cluster in `area`, the node
  // landing at `landing`, and how far the node is on screen from there.
  // Null when the node isn't on the map. Follow along (#639) frames the
  // playing node this way too.
  const frameTarget = useCallback((nodeId: number, area: Area, landing: { x: number; y: number }): FollowTarget | null => {
    const graph = graphRef.current
    const renderer = rendererRef.current
    const key = nodeKey(nodeId)
    if (!graph || !renderer || !graph.hasNode(key)) return null

    const attrs = graph.getNodeAttributes(key)
    const bbox = renderer.getCustomBBox() ?? renderer.getBBox()
    const { x, y } = createNormalizationFunction(bbox)({ x: attrs.x as number, y: attrs.y as number })

    const focus = focusFor(nodeId, graph, clustersRef.current.clusterOf, clusterMembersRef.current)
    const ratio = ratioToFit(renderer, graph, focus.keys, area)

    // Distance in on-screen pixels, so a fly means the same at every zoom.
    const currentViewport = renderer.graphToViewport({ x: attrs.x as number, y: attrs.y as number })
    const distancePx = Math.hypot(currentViewport.x - landing.x, currentViewport.y - landing.y)

    // The camera centres whatever it points at, and the node isn't going to
    // the centre. Ask sigma which framed point would sit at the landing spot
    // with the camera centred on the node, then reflect the camera through
    // the node by that much.
    const camera = renderer.getCamera()
    const atLanding = renderer.viewportToFramedGraph(landing, { cameraState: { x, y, ratio, angle: camera.angle } })
    return { state: { x: 2 * x - atLanding.x, y: 2 * y - atLanding.y, ratio, angle: camera.angle }, distancePx }
  }, [])

  // Frames a node's cluster in `area`, the node landing at `landing`.
  // False when the node isn't on the map.
  const frameNode = useCallback(
    (nodeId: number, area: Area, landing: { x: number; y: number }): boolean => {
      const target = frameTarget(nodeId, area, landing)
      const camera = rendererRef.current?.getCamera()
      if (!target || !camera) return false
      const duration = osPrefersReducedMotion() || reducedMotionForcedRef.current ? 0 : flyToDurationForDistance(target.distancePx)
      void camera.animate({ x: target.state.x, y: target.state.y, ratio: target.state.ratio }, { duration })
      return true
    },
    [frameTarget],
  )

  // Shared by the imperative handle and a click on the map — both mean "go
  // look at this", and must land in the same place at the same zoom. A
  // phone draws no card beside the node, so the node takes the centre.
  const flyTo = useCallback(
    (nodeId: number) => {
      const renderer = rendererRef.current
      if (!renderer) return
      const area = visibleArea(renderer)
      frameNode(nodeId, area, phoneRef.current ? centreOf(area) : flyLandingPoint(area))
    },
    [frameNode, visibleArea],
  )

  const centreNodeAbove = useCallback(
    (nodeId: number, { bottomInset, topInset }: { bottomInset: number; topInset?: number }) => {
      const renderer = rendererRef.current
      if (!renderer) return
      const visible = visibleArea(renderer)
      const area = { ...visible, top: topInset ?? visible.top, bottom: renderer.getDimensions().height - bottomInset }
      if (frameNode(nodeId, area, centreOf(area))) centredKeyRef.current = nodeKey(nodeId)
    },
    [frameNode, visibleArea],
  )

  // #468: frames a set as frameNode frames a cluster, its middle at the
  // middle of the map left showing, and lights it in place of any hover.
  // #482: only what the map draws. A hidden person or a label is lit by
  // nobody, so its place mustn't widen the frame or move its middle.
  // #640: a path between two is framed the same way, unlit: its chain is
  // drawn over the map instead (`light` false).
  const focusNodes = useCallback(
    (nodeIds: number[], light = true): boolean => {
      const graph = graphRef.current
      const renderer = rendererRef.current
      if (!graph || !renderer) return false
      const keys = drawnKeys(graph, nodeIds.map(nodeKey), liveRef.current)
      const box = boxOf(graph, keys, createNormalizationFunction(renderer.getCustomBBox() ?? renderer.getBBox()))
      if (!box) return false
      groupFocusRef.current = light ? { keys, cluster: null, among: true } : null
      applyFocusRef.current()

      const area = visibleArea(renderer)
      const x = (box.minX + box.maxX) / 2
      const y = (box.minY + box.maxY) / 2
      const ratio = ratioToFit(renderer, graph, keys, area)
      const camera = renderer.getCamera()
      const landing = centreOf(area)
      const atLanding = renderer.viewportToFramedGraph(landing, { cameraState: { x, y, ratio, angle: camera.angle } })
      const middle = renderer.framedGraphToViewport({ x, y })
      const duration =
        osPrefersReducedMotion() || reducedMotionForcedRef.current
          ? 0
          : flyToDurationForDistance(Math.hypot(middle.x - landing.x, middle.y - landing.y))
      void camera.animate({ x: 2 * x - atLanding.x, y: 2 * y - atLanding.y, ratio }, { duration })
      return true
    },
    [visibleArea],
  )

  const revealNode = useCallback(
    (nodeId: number) => {
      const graph = graphRef.current
      const renderer = rendererRef.current
      const key = nodeKey(nodeId)
      if (!graph || !renderer || !graph.hasNode(key)) return
      const attrs = graph.getNodeAttributes(key)
      if (underPanel(renderer.graphToViewport({ x: attrs.x as number, y: attrs.y as number }), layoutRef.current)) flyTo(nodeId)
    },
    [flyTo],
  )

  // fitMap is made below, and reads the shell's layout as it is now.
  const fitMapRef = useRef(() => {})
  const [mapOptionsOpen, setMapOptionsOpen] = useState(false)
  useImperativeHandle(
    ref,
    () => ({
      // Search, a worklist, "show on the map": a selection, which pauses
      // follow along (#639) as a click on the map does.
      flyToNode: (nodeId) => {
        userMoved()
        flyTo(nodeId)
      },
      centreNodeAbove,
      focusNodes: (nodeIds) => {
        // Insights' "How are these connected?" shows its path as a path
        // (#640): it asks for one, then for its stops to be shown, which
        // is the path's own framing, when it's ready.
        const path = getPath()
        if (path && nodeIds.includes(path.from) && nodeIds.includes(path.to)) {
          if (groupFocusRef.current != null) {
            groupFocusRef.current = null
            applyFocusRef.current()
          }
          return true
        }
        const shown = focusNodes(nodeIds)
        if (shown) userMoved()
        return shown
      },
      revealNode,
      fitMap: () => {
        userMoved()
        fitMapRef.current()
      },
      openMapOptions: () => setMapOptionsOpen(true),
    }),
    [flyTo, centreNodeAbove, focusNodes, revealNode, userMoved],
  )

  // Held in refs so effects below don't list them as dependencies — a parent
  // re-render must never tear down the renderer or reset the camera.
  const onSelectNodeRef = useRef(onSelectNode)
  const onHoldNodeRef = useRef(onHoldNode)
  const onStatsRef = useRef(onStats)
  const flyToRef = useRef(flyTo)
  const selectedNodeIdRef = useRef(selectedNodeId)
  const dimOnHoverEnabledRef = useRef(dimOnHoverEnabled)
  const reducedMotionForcedRef = useRef(reducedMotionForced)

  // Read every frame by the reducers and the label drawer. Refs, not state:
  // a slider drag fires continuously, and none of these may re-run the
  // renderer lifecycle effect.
  const liveRef = useRef({
    showArtists,
    showReleases,
    showTracks,
    showArtistLabels,
    showCreditLabels,
    colourEdgesByType,
    nodeSizeMultipliers,
    edgeColorOverrides,
    edgeWidthScale,
  })
  useEffect(() => {
    liveRef.current = {
      showArtists,
      showReleases,
      showTracks,
      showArtistLabels,
      showCreditLabels,
      colourEdgesByType,
      nodeSizeMultipliers,
      edgeColorOverrides,
      edgeWidthScale,
    }
    rendererRef.current?.refresh()
    // What's drawn decides what lines keep clear of (#638).
    edgeRouterRef.current?.schedule()
  }, [
    showArtists,
    showReleases,
    showTracks,
    showArtistLabels,
    showCreditLabels,
    colourEdgesByType,
    nodeSizeMultipliers,
    edgeColorOverrides,
    edgeWidthScale,
  ])

  // #136: theme changes are rare, so the palette is resolved once per change
  // rather than read from the DOM per node per frame. useTheme has already
  // moved data-theme by the time this runs, so the tokens are the new
  // theme's (#282).
  const themeColorsRef = useRef(resolveThemeColors())
  useEffect(() => {
    themeColorsRef.current = resolveThemeColors()
    const graph = graphRef.current
    // Base fills are baked into the graph at sync time; repaint them.
    graph?.forEachNode((key, attrs) => {
      graph.setNodeAttribute(key, 'color', themeColorsRef.current.node[attrs.nodeType as string] ?? themeColorsRef.current.node.label)
    })
    rendererRef.current?.refresh()
  }, [theme])

  // Opening or closing a panel changes where labels flip and where the next
  // fly lands; repaint so the right-edge label rule follows at once.
  useEffect(() => {
    layoutRef.current = layout
    rendererRef.current?.refresh()
  }, [layout])

  // The phone layout, and the shell's insets on it, move the same things.
  useEffect(() => {
    phoneRef.current = phone
    mapInsetsRef.current = mapInsets
    rendererRef.current?.refresh()
    // The insets' numbers, not the object a parent may rebuild every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phone, mapInsets?.top, mapInsets?.bottom])

  const nodesLockedRef = useRef(nodesLocked)
  useEffect(() => {
    nodesLockedRef.current = nodesLocked
    simulationRef.current?.setLocked(nodesLocked)
  }, [nodesLocked])

  // Legato v4 (#638): lines keep clear (edgeClearance.ts, edgeRouting.ts,
  // labelDensity.ts), and nodes someone placed (placed.ts).
  const keepLinesClearRef = useRef(keepLinesClear)
  const edgeRouterRef = useRef<EdgeRouter | null>(null)
  useEffect(() => {
    keepLinesClearRef.current = keepLinesClear
    simulationRef.current?.setLineClearance(keepLinesClear)
    edgeRouterRef.current?.setEnabled(keepLinesClear)
    rendererRef.current?.refresh()
  }, [keepLinesClear])
  const placements = usePlacements()
  usePlacementEvents()
  const placedRef = useRef(placements.ids)
  const tidiesRef = useRef(placements.tidies)
  useEffect(() => {
    placedRef.current = placements.ids
    const tidied = placements.tidies !== tidiesRef.current
    tidiesRef.current = placements.tidies
    simulationRef.current?.setPlaced(new Set([...placements.ids].map(nodeKey)), tidied ? 'all' : 'local')
    edgeRouterRef.current?.schedule()
  }, [placements])

  useEffect(() => {
    simulationRef.current?.setParams({
      centerStrength: forceCenterStrength,
      repelStrength: forceRepelStrength,
      linkStrength: forceLinkStrength,
      linkDistance,
    })
  }, [forceCenterStrength, forceRepelStrength, forceLinkStrength, linkDistance])

  // The node the hover plate names — set only once the dwell has been held,
  // so the plate and the focus arrive as one response.
  const [hoveredNodeId, setHoveredNodeId] = useState<number | null>(null)

  // The renderer, as state, so the overlays re-subscribe once one exists.
  const [activeRenderer, setActiveRenderer] = useState<Sigma | null>(null)

  // #127/H9: set only on the simulation's own settle (see graphOutOfView).
  const [mapOutOfView, setMapOutOfView] = useState(false)
  const cancelSettleFitAnimRef = useRef<(() => void) | null>(null)

  // #127/H9: shared by the settle-time refit, the toolbar's fit button and
  // the out-of-view notice's "re-center".
  const reframeToRobustBBox = useCallback(() => {
    const graph = graphRef.current
    const renderer = rendererRef.current
    if (!graph || !renderer) return
    const bbox = robustBBox(graph)
    if (!bbox) return
    const target = insetForShell(renderer, bbox, visibleArea(renderer))
    const from = renderer.getCustomBBox() ?? renderer.getBBox()
    cancelSettleFitAnimRef.current?.()
    cancelSettleFitAnimRef.current = animateBBox(
      renderer,
      from,
      target,
      SETTLE_REFIT_DURATION_MS,
      osPrefersReducedMotion() || reducedMotionForcedRef.current,
    )
    setMapOutOfView(false)
  }, [visibleArea])

  // #640: several nodes selected on the map (lasso.ts), by lasso or
  // shift-click, ringed by the overlay layer, and dragged together (#23).
  // The gesture handlers below read them through the ref.
  const selection = useSelection()
  const multiSelectedRef = useRef<string[]>([])
  multiSelectedRef.current = selection.map(nodeKey)
  // The lasso's outline, written straight to the element as it's drawn.
  const lassoPathRef = useRef<SVGPathElement>(null)
  // "Select several" (#640): a plain drag lassos and a plain click toggles.
  const selectingRef = useRef(false)
  selectingRef.current = mapMode?.selecting ?? false

  useEffect(() => {
    onSelectNodeRef.current = onSelectNode
    onHoldNodeRef.current = onHoldNode
    onStatsRef.current = onStats
    flyToRef.current = flyTo
    selectedNodeIdRef.current = selectedNodeId
    dimOnHoverEnabledRef.current = dimOnHoverEnabled
    reducedMotionForcedRef.current = reducedMotionForced
  })

  // A centred node keeps its label first until something else is selected,
  // or the selection is dropped.
  useEffect(() => {
    if (centredKeyRef.current !== (selectedNodeId != null ? nodeKey(selectedNodeId) : null)) centredKeyRef.current = null
  }, [selectedNodeId])

  // A selection focuses its cluster. Recomputed when the selection or the
  // clusters change, then handed to the renderer effect's focus logic.
  useEffect(() => {
    clustersRef.current = clusters
    clusterMembersRef.current = clusterMembers
    selectionFocusRef.current =
      selectedNodeId != null ? focusFor(selectedNodeId, graphRef.current, clusters.clusterOf, clusterMembers) : null
    if (selectedNodeId != null) groupFocusRef.current = null
    applyFocusRef.current()
  }, [selectedNodeId, clusters, clusterMembers])

  // Renderer lifecycle — created once per mount, NOT on every data refresh
  // or settings change.
  useEffect(() => {
    if (!containerRef.current) return

    // multi: true — two nodes can hold more than one edge between them (a
    // produced_by and an engineered_by credit to the same person, say).
    const graph = new Graph({ multi: true })
    graphRef.current = graph

    const renderer = new Sigma(graph, containerRef.current, {
      renderLabels: true,
      renderEdgeLabels: false,
      defaultEdgeType: 'line',
      // A line still blocked after the layout has had its go is drawn as a
      // curve around what's in its way (edgeRouting.ts, #638).
      edgeProgramClasses: { curved: EdgeCurveProgram },
      defaultNodeType: 'circle',
      // Only the labels the node reducer forces are drawn: artists, credits,
      // and a focused cluster's records. Sigma's own pick (the biggest dots
      // that fit a density grid) would label arbitrary tracks.
      labelRenderedSizeThreshold: 1e9,
      // Edges are sub-pixel hairlines on purpose; sigma's default floor
      // would draw every one at 1.7px.
      minEdgeThickness: 0.1,
      // Focused nodes draw above the rest (the reducer's zIndex).
      zIndex: true,
      // Kept as a no-op on purpose: without an override sigma draws its own
      // black-on-white label box for hovered and dragged nodes.
      defaultDrawNodeHover: () => {},
    })
    rendererRef.current = renderer
    setActiveRenderer(renderer)

    // One more draw once drawing stops: WebKit on Linux shows a WebGL
    // canvas one draw behind, so without it the end of every change stayed
    // a step short on screen (focusFade.ts, #671). On every platform: it
    // costs one draw, with no reprocessing, after each burst. (An empty
    // partial refresh that skips indexation is sigma's public way to draw
    // again without running the reducers; render() itself is private.)
    const trailingRedraw = createTrailingRedraw(() =>
      renderer.refresh({ partialGraph: { nodes: [], edges: [] }, skipIndexation: true }),
    )
    renderer.on('afterRender', trailingRedraw.rendered)

    // Lines keep clear (#638): routing, the layer for lines passing behind
    // placed nodes, and the lines labels step aside from.
    const edgeRouter = createEdgeRouter({
      renderer,
      graph,
      enabled: () => keepLinesClearRef.current,
      clusterOf: (key) => clustersRef.current.clusterOf.get(Number(key)) ?? null,
      isPlaced: (key) => placedRef.current.has(Number(key)),
      labelBoxes: () => labelsDrawn,
    })
    edgeRouterRef.current = edgeRouter

    // Focus state, read by the label pass and the reducers below; see the
    // focus comment further down for what each one means.
    let hoverFocus: Focus | null = null
    let hoverActive = false
    let currentFocus: Focus | null = null
    let focusProgress = 0
    let focusTarget = 0
    let dwellTimeout: ReturnType<typeof setTimeout> | null = null
    let cancelFocusAnim: (() => void) | null = null

    /* Labels, drawn on sigma's label canvas. Rubik with a 4px round-join
     * halo in the canvas colour, so a label reads over edges and glows.
     * Artists 13/500 ink, offset right of the dot — or left, if the right
     * would run under the right-hand panel. Records 11/400 ink-2, credits
     * 11/400 ink-3. Out-of-focus labels at 45%.
     *
     * A real library is denser than any mock: featured artists cluster
     * around the people they featured with, and every one of them is an
     * artist node. So labels are placed greedily once per frame — focused
     * first, then artists before credits before records, bigger dots first
     * — and a label that would overlap one already placed is skipped. The
     * map stays legible at every zoom, and zooming in reveals the rest.
     *
     * A phone draws them smaller and fewer (labelDensity.ts), and places
     * them only once the camera settles rather than every frame: in between,
     * the labels it placed ride along with their nodes, which costs nothing
     * while a finger pans. */
    const LABEL_STYLE: Record<LabelKind, { size: number; weight: number; rank: number }> = {
      // The track being followed (#639): 12/500 ink, placed before any other.
      playing: { size: 12, weight: 500, rank: -1 },
      // A path's stops (#640): the same, clear of their rings.
      stop: { size: 12, weight: 500, rank: -1 },
      artist: { size: 13, weight: 500, rank: 0 },
      credit: { size: 11, weight: 400, rank: 1 },
      // A record label (#679): 11/500 ink-2, after credits and before the
      // focused cluster's records, so a crowded map drops labels' names
      // before artists' and credits'.
      label: { size: 11, weight: 500, rank: 2 },
      release: { size: 11, weight: 400, rank: 3 },
    }
    const PHONE_LABEL_STYLE: Record<LabelKind, { size: number; weight: number; rank: number }> = {
      playing: { ...LABEL_STYLE.playing, size: phoneLabelSize(LABEL_STYLE.playing.size) },
      stop: { ...LABEL_STYLE.stop, size: phoneLabelSize(LABEL_STYLE.stop.size) },
      artist: { ...LABEL_STYLE.artist, size: phoneLabelSize(LABEL_STYLE.artist.size) },
      credit: { ...LABEL_STYLE.credit, size: phoneLabelSize(LABEL_STYLE.credit.size) },
      label: { ...LABEL_STYLE.label, size: phoneLabelSize(LABEL_STYLE.label.size) },
      release: { ...LABEL_STYLE.release, size: phoneLabelSize(LABEL_STYLE.release.size) },
    }
    const styleOf = (kind: LabelKind) => (phoneRef.current ? PHONE_LABEL_STYLE : LABEL_STYLE)[kind]
    const LABEL_PAD = 3
    const widthCache = new Map<string, number>()
    const measure = (context: CanvasRenderingContext2D, kind: LabelKind, label: string) => {
      const style = styleOf(kind)
      const cacheKey = `${style.size}\u0000${kind}\u0000${label}`
      let width = widthCache.get(cacheKey)
      if (width == null) {
        context.font = `${style.weight} ${style.size}px 'Rubik Variable', Rubik, system-ui, sans-serif`
        width = context.measureText(label).width
        widthCache.set(cacheKey, width)
      }
      return width
    }
    // `place` is which of the label's spots (labelSpots) it takes: 0, its
    // own side, unless it stepped aside from a line (#638).
    const labelBox = (context: CanvasRenderingContext2D, kind: LabelKind, label: string, x: number, y: number, size: number, place = 0) => {
      const style = styleOf(kind)
      const width = measure(context, kind, label)
      // The playing track's label clears its halo (NodePlayingHalo), and a
      // path's stop its ring.
      const gap = size + 6 + (kind === 'playing' ? PLAYING_LABEL_CLEARANCE : kind === 'stop' ? STOP_LABEL_CLEARANCE : 0)
      let preferLeft = false
      // A phone's screen is narrow enough that a record's label runs off
      // the edge too, so there every label flips.
      if (kind === 'artist' || kind === 'playing' || kind === 'stop' || phoneRef.current) {
        const limit = renderer.getDimensions().width - (phoneRef.current ? 0 : layoutRef.current.rightOccupancy) - 16
        preferLeft = x + gap + width > limit
      }
      const height = style.size * 1.2
      const spot = place === 0 ? (preferLeft ? 'left' : 'right') : labelSpots(preferLeft)[place]
      if (spot === 'above' || spot === 'below') {
        const top = spot === 'above' ? y - size - 2 - height : y + size + 2
        return { left: x - width / 2, baseline: top + style.size * 0.96, top, width, height }
      }
      const left = spot === 'left' ? x - gap - width : x + gap
      return { left, baseline: y + style.size * 0.36, top: y - style.size * 0.6, width, height }
    }
    const paddedBox = (context: CanvasRenderingContext2D, kind: LabelKind, label: string, x: number, y: number, size: number, place = 0): LabelBox => {
      const box = labelBox(context, kind, label, x, y, size, place)
      return { left: box.left - LABEL_PAD, top: box.top - LABEL_PAD, right: box.left + box.width + LABEL_PAD, bottom: box.top + box.height + LABEL_PAD }
    }
    // A label's other three spots, when it may step aside from lines.
    const otherSpots = (context: CanvasRenderingContext2D, kind: LabelKind, label: string, x: number, y: number, size: number) =>
      edgeRouter.stepsAside() ? [1, 2, 3].map((place) => paddedBox(context, kind, label, x, y, size, place)) : undefined
    const blocked = (key: string, box: LabelBox) => edgeRouter.labelBlocked(key, box)
    type LabelDisplay = ReturnType<typeof renderer.getNodeDisplayData> & { labelKind?: LabelKind }

    // Recomputed on the first label of each frame, dropped after the frame.
    let placedLabels: Map<string, number> | null = null
    renderer.on('afterRender', () => {
      placedLabels = null
    })
    const placeLabels = (context: CanvasRenderingContext2D): Map<string, number> => {
      const { width, height } = renderer.getDimensions()
      const candidates: { key: string; kind: LabelKind; label: string; x: number; y: number; size: number; focused: boolean }[] = []
      graph.forEachNode((key) => {
        const display = renderer.getNodeDisplayData(key) as LabelDisplay | undefined
        if (!display || display.hidden || !display.labelKind || !display.label) return
        const { x, y } = renderer.framedGraphToViewport(display)
        if (x < -200 || x > width + 200 || y < -20 || y > height + 20) return
        candidates.push({ key, kind: display.labelKind, label: display.label, x, y, size: renderer.scaleSize(display.size), focused: display.zIndex > 0 && currentFocus != null && focusProgress > 0 })
      })
      candidates.sort(
        (a, b) =>
          Number(b.kind === 'playing' || b.kind === 'stop') - Number(a.kind === 'playing' || a.kind === 'stop') ||
          Number(b.focused) - Number(a.focused) ||
          LABEL_STYLE[a.kind].rank - LABEL_STYLE[b.kind].rank ||
          b.size - a.size,
      )
      const stepAside = edgeRouter.stepsAside()
      return placeLabelsInSpots(
        candidates.map((c) => ({
          key: c.key,
          box: paddedBox(context, c.kind, c.label, c.x, c.y, c.size),
          alternatives: otherSpots(context, c.kind, c.label, c.x, c.y, c.size),
        })),
        { blocked: stepAside ? blocked : undefined },
      )
    }

    // Only a label whose node sits in the map the shell leaves uncovered is
    // a candidate: one under the sheet or the search isn't on screen, and
    // mustn't take one of the dozen places.
    const placePhoneLabels = (context: CanvasRenderingContext2D): Map<string, number> => {
      const area = visibleArea(renderer)
      const selected = selectedNodeIdRef.current
      const pinned = selected != null ? nodeKey(selected) : centredKeyRef.current
      const candidates: Parameters<typeof choosePhoneLabelPlaces>[0][number][] = []
      graph.forEachNode((key) => {
        const display = renderer.getNodeDisplayData(key) as LabelDisplay | undefined
        if (!display || display.hidden || !display.labelKind || !display.label) return
        const { x, y } = renderer.framedGraphToViewport(display)
        if (x < area.left || x > area.right || y < area.top || y > area.bottom) return
        const weight = labelWeightsRef.current.get(key)
        const size = renderer.scaleSize(display.size)
        candidates.push({
          key,
          box: paddedBox(context, display.labelKind, display.label, x, y, size),
          alternatives: otherSpots(context, display.labelKind, display.label, x, y, size),
          rank: {
            pinned: key === pinned,
            focused: display.zIndex > 0 && currentFocus != null && focusProgress > 0,
            kindRank: LABEL_STYLE[display.labelKind].rank,
            records: weight?.records ?? 0,
            tracks: weight?.tracks ?? 0,
            title: display.label,
          },
        })
      })
      return choosePhoneLabelPlaces(candidates, { blocked: edgeRouter.stepsAside() ? blocked : undefined })
    }

    // A phone's placement, kept between frames. Anything that reprocesses
    // the graph (a sync, a physics tick, the focus fading, a setting) makes
    // it stale, and so does a camera move; it's placed again on the first
    // frame the camera isn't moving, at most LABEL_SETTLE_MS after it stops.
    const LABEL_SETTLE_MS = 120
    let phonePlaced: Map<string, number> | null = null
    let phonePlacedStale = true
    let cameraSettling = false
    let cameraSettleTimer: ReturnType<typeof setTimeout> | null = null
    const phoneLabels = (context: CanvasRenderingContext2D): Map<string, number> => {
      if (phonePlaced == null || (phonePlacedStale && !cameraSettling)) {
        phonePlaced = placePhoneLabels(context)
        phonePlacedStale = false
      }
      return phonePlaced
    }
    renderer.on('afterProcess', () => {
      phonePlacedStale = true
    })
    const settleLabelsAfterCameraMove = () => {
      if (!phoneRef.current) return
      phonePlacedStale = true
      cameraSettling = true
      if (cameraSettleTimer != null) clearTimeout(cameraSettleTimer)
      cameraSettleTimer = setTimeout(() => {
        cameraSettleTimer = null
        cameraSettling = false
        renderer.scheduleRender()
      }, LABEL_SETTLE_MS)
    }
    renderer.getCamera().on('updated', settleLabelsAfterCameraMove)

    // The labels the last frame drew. A finger's pick favours them in a
    // near tie (tapPick.ts). Each with its box in its own spot: what lines
    // bend around when the map routes (#638).
    const labelsDrawn = new Map<string, LabelBox>()
    renderer.on('beforeRender', () => labelsDrawn.clear())

    const drawLabel: NodeLabelDrawingFunction = (context, data) => {
      const kind = (data as unknown as { labelKind?: LabelKind }).labelKind
      if (!kind || !data.label) return
      const placed = phoneRef.current ? phoneLabels(context) : (placedLabels ??= placeLabels(context))
      const place = placed.get(data.key)
      if (place === undefined) return
      const own = labelBox(context, kind, data.label, data.x, data.y, data.size)
      labelsDrawn.set(data.key, { left: own.left, top: own.top, right: own.left + own.width, bottom: own.top + own.height })
      const colors = themeColorsRef.current
      const style = styleOf(kind)
      const box = place === 0 ? own : labelBox(context, kind, data.label, data.x, data.y, data.size, place)
      context.font = `${style.weight} ${style.size}px 'Rubik Variable', Rubik, system-ui, sans-serif`
      context.globalAlpha = (data as unknown as { labelAlpha?: number }).labelAlpha ?? 1
      context.lineJoin = 'round'
      context.lineWidth = 4
      context.strokeStyle = colors.halo
      context.strokeText(data.label, box.left, box.baseline)
      context.fillStyle =
        kind === 'artist' || kind === 'playing' || kind === 'stop' ? colors.ink : kind === 'release' || kind === 'label' ? colors.ink2 : colors.ink3
      context.fillText(data.label, box.left, box.baseline)
      context.globalAlpha = 1
    }
    renderer.setSetting('defaultDrawNodeLabel', drawLabel)

    // Obsidian-style live physics (the 2026-08-29 map rework). The tick
    // callback is the one place simulation state becomes graph state: copy
    // every simulated node's current x/y into graphology, then ask sigma to
    // repaint. Node identity is d3-force's own (forceSimulation.ts), so this
    // stays correct across drags, resyncs, and lock/unlock without this
    // effect ever re-running.
    /* A new map is framed to its seeds the moment it arrives, and the
     * physics then carries it somewhere else: on a real library it sat half
     * off the window, well off centre, for the ten seconds or so before the
     * settle-time refit below. On a first scan it never came back at all,
     * since that refit runs once and the scan goes on adding artists after
     * it. So until the map has settled, and for as long as a first scan is
     * building it, the frame follows it.
     *
     * It stops for good the moment the camera moves: a pan, a zoom, a
     * selection flying to a node or the fit button. Whoever moved it is
     * looking at something. It never starts on a map that opened on its
     * saved layout (#274), which was framed as it arrived. With reduced
     * motion the frame holds still, and the refit at each settle places it
     * in one step, as before. */
    let followTicks = 0
    let followTarget: BBox | null = null
    const followBuild = () => {
      const follow = followBuildRef.current
      if (!follow) return
      if (cameraMoved(follow.camera, renderer.getCamera().getState())) {
        followBuildRef.current = null
        return
      }
      if (osPrefersReducedMotion() || reducedMotionForcedRef.current) return
      if (followTicks++ % FOLLOW_TARGET_EVERY_TICKS === 0 || !followTarget) {
        const bbox = robustBBox(graph)
        if (!bbox) return
        followTarget = insetForShell(renderer, bbox, visibleArea(renderer))
      }
      renderer.setCustomBBox(easeBBoxToward(renderer.getCustomBBox() ?? renderer.getBBox(), followTarget, FOLLOW_EASE_PER_TICK))
    }

    const sim = createForceSimulation(() => {
      for (const [key, simNode] of sim.nodesByKey) {
        if (!graph.hasNode(key)) continue
        graph.setNodeAttribute(key, 'x', simNode.x)
        graph.setNodeAttribute(key, 'y', simNode.y)
      }
      edgeRouter.layoutMoved()
      followBuild()
      renderer.refresh()
    })
    simulationRef.current = sim
    sim.setLocked(nodesLockedRef.current)
    sim.setClusters((key) => clustersRef.current.clusterOf.get(Number(key)) ?? null)
    sim.setLineClearance(keepLinesClearRef.current)
    // Routed once per settle, once it has come to rest (#638).
    sim.simulation.on('end.route', () => edgeRouter.schedule())

    /* #676: a travel's lines as the map draws them now, in viewport px. A
     * node the show chips hide isn't drawn, and nor are its lines. */
    const drawsTravel = (id: number) => {
      const key = nodeKey(id)
      return graph.hasNode(key) && !hiddenByShow(graph.getNodeAttribute(key, 'nodeType') as string, liveRef.current)
    }
    const travelLine: LineOf = (a, b) => {
      const from = nodeKey(a)
      const to = nodeKey(b)
      if (!graph.hasNode(from) || !graph.hasNode(to)) return null
      const fromDisplay = renderer.getNodeDisplayData(from)
      const toDisplay = renderer.getNodeDisplayData(to)
      if (!fromDisplay || !toDisplay || fromDisplay.hidden || toDisplay.hidden) return null
      const edge = graph.edges(from, to)[0]
      if (edge == null) return null
      // Bent as the router bent it, from the line's own source.
      const p = renderer.framedGraphToViewport(fromDisplay)
      const q = renderer.framedGraphToViewport(toDisplay)
      return linePoints(p, q, edgeRouter.curvature(edge), graph.source(edge) === from)
    }
    // Where the camera goes to show a whole route, its middle at the middle
    // of the free space; null when it's in view already. The free space is
    // freeArea's, clear of the map's toolbar and mini-map (#675), so a route
    // never ends under them.
    const frameTravel = (route: TravelLeg[]): FollowTarget | null => {
      const path = routePath(route, travelLine)
      if (!path) return null
      const area = visibleArea(renderer)
      const xs = path.points.map((p) => p.x)
      const ys = path.points.map((p) => p.y)
      const box = { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) }
      const m = TRAVEL_FRAME_MARGIN_PX
      if (box.left - m >= area.left && box.right + m <= area.right && box.top - m >= area.top && box.bottom + m <= area.bottom) return null
      const camera = renderer.getCamera()
      const { angle } = camera.getState()
      const fill = (span: number, room: number) => (span + 2 * m) / (TRAVEL_FRAME_FILL * Math.max(1, room))
      const ratio = camera.ratio * Math.max(1, fill(box.right - box.left, area.right - area.left), fill(box.bottom - box.top, area.bottom - area.top))
      const middle = { x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 }
      const landing = centreOf(area)
      const at = renderer.viewportToFramedGraph(middle)
      const atLanding = renderer.viewportToFramedGraph(landing, { cameraState: { x: at.x, y: at.y, ratio, angle } })
      return {
        state: { x: 2 * at.x - atLanding.x, y: 2 * at.y - atLanding.y, ratio, angle },
        distancePx: Math.hypot(middle.x - landing.x, middle.y - landing.y),
      }
    }

    /* Follow along (#639, followAlong.ts): the playing node at the middle
     * of the map the shell leaves showing, at the zoom a selection lands
     * at. Any camera move it didn't make pauses it. A settle moves the
     * playing node under a following camera; once the settle-time refit
     * has had its turn, it glides back into frame. */
    const follow = createFollowAlong({
      camera: renderer.getCamera(),
      target: (nodeId) => {
        const area = visibleArea(renderer)
        return frameTarget(nodeId, area, centreOf(area))
      },
      clusterOf: (nodeId) => clustersRef.current.clusterOf.get(nodeId) ?? null,
      reducedMotion: () => osPrefersReducedMotion() || reducedMotionForcedRef.current,
      flyDuration: flyToDurationForDistance,
      onUserMove: userMoved,
      // #676: a track change between connected tracks travels their lines.
      travel: {
        route: (from, to, under) => {
          const index = graphIndexRef.current
          if (!index) return null
          let route: TravelLeg[] | null
          if (under) {
            const path = routePath(under.route, travelLine)
            route = path && travelOnward(index, under.route, placeAt(under.route, path.lengths, under.progress), to, drawsTravel)
          } else route = travelRoute(index, from, to, drawsTravel)
          // Only a route whose every line the map draws just now.
          return route && routePath(route, travelLine) ? route : null
        },
        frame: (route) => frameTravel(route),
        onChange: (travel) => {
          travelRef.current = travel
          setTravelling(travel != null)
          renderer.scheduleRender()
        },
      },
    })
    followRef.current = follow
    let followSettleTimer: ReturnType<typeof setTimeout> | null = null
    sim.simulation.on('end.follow', () => {
      if (followSettleTimer != null) clearTimeout(followSettleTimer)
      followSettleTimer = setTimeout(() => {
        followSettleTimer = null
        follow.update(mapModeRef.current?.follow ?? 'off', playbackRef.current.status.currentRecordingNodeId, 'settle')
      }, SETTLE_REFIT_DURATION_MS + 40)
    })
    sim.setParams({
      centerStrength: forceCenterStrength,
      repelStrength: forceRepelStrength,
      linkStrength: forceLinkStrength,
      linkDistance,
    })

    // The data-sync effect below does an immediate bbox fit the moment data
    // first arrives, framed to the server's static seed layout — but real
    // physics visibly settles into a much more compact equilibrium than
    // that seed spread (center gravity + repulsion, not a permanent grid),
    // so that first fit is stale within seconds. This refits exactly once
    // more, to wherever the graph actually lands, the first time the
    // simulation genuinely settles (alpha decays below its threshold) —
    // graph.order gates out the empty-simulation 'end' this fires
    // immediately on creation, before any node has arrived. Never fires
    // again after that: a later reheat (a drag, a slider, a resync) must
    // not yank the camera out from under whatever the user is looking at.
    //
    // #56: this used to call setCustomBBox directly, snapping straight from
    // the seed-spread framing to the settled one in a single frame — since
    // every node's screen position is renormalized against the bbox, not
    // just the camera, that snap read as the whole graph jittering rather
    // than as a deliberate camera move. animateBBox eases the same
    // renormalization across SETTLE_REFIT_DURATION_MS instead, so the end
    // framing is identical but arrives as one smooth reframe.
    let hasFitAfterSettle = false
    // True only for the one 'end' tick on which the line above just flipped
    // — read and cleared by end.outOfViewCheck immediately below, so that
    // listener doesn't grade this same settle against the stale
    // pre-reframe customBBox reframeToRobustBBox hasn't animated to yet.
    let justRanInitialFit = false
    sim.simulation.on('end.initialFit', () => {
      if (graph.order === 0) return
      if (hasFitAfterSettle) {
        // A first scan settles more than once as it adds to the map. While
        // the frame is still following it (followBuild), each settle ends
        // on a fit, and the one after the scan is the last.
        if (!followBuildRef.current) return
        if (!buildingRef.current) followBuildRef.current = null
        justRanInitialFit = true
        reframeToRobustBBox()
        return
      }
      hasFitAfterSettle = true
      if (!buildingRef.current) followBuildRef.current = null
      // A map that opened on its saved layout (#274), even with a few new
      // nodes settling into it, was framed as it arrived. Refitting now
      // would shift the whole map on screen to follow one cluster.
      if (sim.openedOnSavedLayout()) return
      justRanInitialFit = true
      reframeToRobustBBox()
    })

    // #127/H9: "the map spread out of view" (see graphOutOfView's own
    // comment above for why this only ever runs here, on settle, and never
    // on a tick or a pan). Every settle after the first real one — a drag,
    // a force-slider change, a resync — is a candidate; the first is
    // skipped because end.initialFit (registered, and so run, just above)
    // already has its own answer for it.
    sim.simulation.on('end.outOfViewCheck', () => {
      if (justRanInitialFit) {
        justRanInitialFit = false
        return
      }
      if (!hasFitAfterSettle || graph.order === 0) return
      setMapOutOfView(graphOutOfView(renderer, graph))
    })

    // #274: every settle saves where the map came to rest, so the next visit
    // opens on this layout rather than settling again from seeds. One
    // request, carrying only the nodes that moved since their last save.
    // "Lock layout" stops the simulation, so a locked map never gets here,
    // except for its very first settle (see forceSimulation.ts's
    // hasEverSettled); saving that one is what lets a locked map reopen the
    // same way.
    sim.simulation.on('end.saveLayout', () => {
      if (graph.order === 0) return
      const moved = movedSince(savedPositionsRef.current, sim.nodesByKey)
      if (moved.length === 0) return
      void saveSettledPositions(moved).then((ok) => {
        if (!ok) return
        for (const p of moved) savedPositionsRef.current.set(nodeKey(p.id), { x: p.x, y: p.y })
      })
    })

    /* Focus. A selection focuses its cluster; with nothing selected, a
     * hover held past the dwell (with the hover-dim setting on) focuses the
     * hovered node's neighbourhood. Whatever is focused
     * stays as it is; everything else recedes — nodes to 30%, labels to
     * 45%, edges to 60% of their usual faintness, other clusters' glows to
     * 35% — while the focused cluster's edges take their type colours.
     *
     * focusProgress crossfades that in and out over DIM_CROSSFADE_MS (MO-6)
     * rather than cutting, and only rises after HOVER_DWELL_MS of a held
     * hover, so sweeping the pointer across a dense cluster doesn't strobe
     * the map. currentFocus is kept through a fade-out so the reducers
     * still know what is fading, and focusTarget says which way the
     * crossfade is heading. */

    const setFocusTarget = (target: number) => {
      focusTarget = target
      cancelFocusAnim?.()
      cancelFocusAnim = animateScalar(
        focusProgress,
        target,
        DIM_CROSSFADE_MS,
        (v) => {
          focusProgress = v
          renderer.refresh()
        },
        osPrefersReducedMotion() || reducedMotionForcedRef.current,
        () => {
          if (target === 0) currentFocus = null
        },
      )
    }

    const applyFocus = () => {
      // A selection wins: it was a click, a hover is a passing glance — and
      // the pointer is still resting on the node the moment after it's
      // clicked, so a hover that won would undo the selection's focus.
      const next = selectionFocusRef.current ?? groupFocusRef.current ?? (hoverActive ? hoverFocus : null) ?? followFocusRef.current
      if (next) {
        currentFocus = next
        // Progress alone can't say focus is settled. Deselecting and
        // reselecting before the next frame (at any pace, in a window whose
        // frames are throttled) leaves a fade-out queued that still reads 1,
        // and left to finish it clears the focus just applied (#275).
        if (focusProgress < 1 || focusTarget !== 1) setFocusTarget(1)
        else renderer.refresh()
      } else if (currentFocus) {
        setFocusTarget(0)
      }
    }
    applyFocusRef.current = applyFocus

    const typeHidden = (type: string | undefined) => hiddenByShow(type, liveRef.current)

    renderer.setSetting('nodeReducer', (node, data) => {
      const live = liveRef.current
      const type = data.nodeType as string
      if (typeHidden(type)) return { ...data, hidden: true }

      const size = (data.size as number) * (live.nodeSizeMultipliers[type] ?? 1)
      const focused = currentFocus == null || focusProgress <= 0 || currentFocus.keys.has(node)
      const t = focused ? 0 : focusProgress
      const colors = themeColorsRef.current
      const color = t > 0 ? mixToward(data.color as string, colors.canvas, (1 - UNFOCUSED_NODE_ALPHA) * t) : (data.color as string)

      // The selected node is named by its card, so it gets no label of its
      // own. A phone has no card: there the selected node keeps a label,
      // and the density rule draws it first. A track borrows a record's.
      const selectedId = selectedNodeIdRef.current
      let labelKind: LabelKind | null = null
      if (selectedId == null || node !== nodeKey(selectedId)) {
        if (node === followLabelKeyRef.current) labelKind = 'playing'
        else if (pathLabelKeysRef.current.has(node)) labelKind = 'stop'
        else if (type === 'artist') labelKind = live.showArtistLabels ? 'artist' : null
        else if (type === 'credit') labelKind = live.showCreditLabels ? 'credit' : null
        // A label is only in the graph while its chip is on (#679), and its
        // name is the dot's only name: no card or cluster says it.
        else if (type === 'label') labelKind = 'label'
        else if (type === 'release' && currentFocus != null && focusProgress > 0 && currentFocus.keys.has(node)) labelKind = 'release'
      } else if (phoneRef.current) {
        labelKind = type === 'artist' || type === 'credit' || type === 'label' ? type : 'release'
      }

      return {
        ...data,
        size,
        color,
        label: labelKind ? (data.label as string) : null,
        forceLabel: labelKind != null,
        labelKind,
        labelAlpha: 1 - (1 - UNFOCUSED_LABEL_ALPHA) * t,
        zIndex: focused ? 1 : 0,
      }
    })

    // A line's colour under the trail, kept per colour: a zoom refreshes
    // every line on every frame, and there are only a few colours.
    const trailColors = new Map<string, string>()
    const underTrail = (color: string) => {
      let dimmed = trailColors.get(color)
      if (dimmed == null) {
        if (trailColors.size > 256) trailColors.clear()
        dimmed = withAlphaFactor(color, LINES_UNDER_TRAIL)
        trailColors.set(color, dimmed)
      }
      return dimmed
    }

    renderer.setSetting('edgeReducer', (edge, data) => {
      const live = liveRef.current
      const [source, target] = graph.extremities(edge)
      if (typeHidden(graph.getNodeAttribute(source, 'nodeType') as string) || typeHidden(graph.getNodeAttribute(target, 'nodeType') as string)) {
        return { ...data, hidden: true }
      }
      // Sigma divides an edge's size by sqrt(ratio) on screen. Multiplying
      // that back in makes `width` a width in screen pixels, which
      // edgeWidthPx then picks for the current zoom and the line width
      // setting. A focused edge draws wider than that again.
      const { ratio } = renderer.getCamera()
      const width = edgeWidthPx(ratio, live.edgeWidthScale) * Math.sqrt(ratio)
      const relType = data.relType as string
      const colors = themeColorsRef.current
      const focusing = currentFocus != null && focusProgress > 0

      // With the listening trail on, every line draws at 60% so it reads
      // (#639), and so does every line while a path shows (#640).
      const trail = modesDrawRef.current.dimLines ? LINES_UNDER_TRAIL : 1
      const base = live.colourEdgesByType ? withAlphaFactor(edgeHue(relType, live.edgeColorOverrides, colors), 1, TYPED_EDGE_ALPHA) : colors.edge
      const resting = trail !== 1 ? underTrail(base) : base
      const keys = currentFocus?.keys
      if (focusing && (currentFocus!.among ? keys!.has(source) && keys!.has(target) : keys!.has(source) || keys!.has(target))) {
        // Crossfaded from the line at rest to the line lit, never through
        // nothing, so no frame of a fade draws it fainter than either end
        // (focusFade.ts, #671).
        const hue = edgeHue(relType, live.edgeColorOverrides, colors)
        const lit = premultiplied(withAlphaFactor(hue, 1, FOCUSED_EDGE_ALPHA * trail))
        return edgeRouter.style(edge, {
          ...data,
          size: crossfadeWidth(width, width * FOCUSED_EDGE_WIDTH, focusProgress),
          color: crossfadeColor(premultiplied(resting), lit, focusProgress),
        })
      }
      const color = focusing ? withAlphaFactor(base, (1 - (1 - UNFOCUSED_EDGE_ALPHA) * focusProgress) * trail) : resting
      return edgeRouter.style(edge, { ...data, size: width, color: premultiplied(color) })
    })

    // Reducers only run on a refresh, and a camera move alone only
    // re-renders. Once the layout settles nothing else refreshes, so edges
    // would keep the width of the last tick's zoom, and sigma's own scaling
    // would take over: thickening without limit as you zoom in, and thinning
    // twice as fast as edgeWidthPx as you zoom out. A zoom (not a pan) asks
    // for one, batched into the next frame.
    let lastRatio = renderer.getCamera().ratio
    const refreshOnZoom = () => {
      const { ratio } = renderer.getCamera()
      if (ratio === lastRatio) return
      lastRatio = ratio
      renderer.scheduleRefresh()
    }
    renderer.getCamera().on('updated', refreshOnZoom)

    /* Cluster glows: a radial gradient of each artist's cover colour,
     * painted on a 2D canvas slipped in under sigma's edge layer. The radius
     * follows the v2 rule — min(w, h) × (0.08 + size × 0.012), growing
     * gently with zoom like the dots — but never much wider than the cluster
     * it sits behind, so a library of two hundred artists doesn't melt into
     * one wash. */
    const glowCanvas = renderer.createCanvas('glows', { beforeLayer: 'edges' })
    glowCanvas.style.position = 'absolute'
    glowCanvas.style.inset = '0'
    glowCanvas.style.pointerEvents = 'none'
    const glowContext = glowCanvas.getContext('2d')
    const drawGlows = () => {
      if (!glowContext) return
      const { width, height } = renderer.getDimensions()
      const dpr = window.devicePixelRatio || 1
      const pixelWidth = Math.round(width * dpr)
      const pixelHeight = Math.round(height * dpr)
      if (glowCanvas.width !== pixelWidth || glowCanvas.height !== pixelHeight) {
        glowCanvas.width = pixelWidth
        glowCanvas.height = pixelHeight
        glowCanvas.style.width = `${width}px`
        glowCanvas.style.height = `${height}px`
      }
      glowContext.setTransform(dpr, 0, 0, dpr, 0, 0)
      glowContext.clearRect(0, 0, width, height)

      const colors = themeColorsRef.current
      const zoom = Math.sqrt(renderer.getCamera().ratio)
      const focusCluster = currentFocus != null && focusProgress > 0 ? currentFocus.cluster : null
      const shortSide = Math.min(width, height)
      for (const [artistId, hex] of glowColorsRef.current) {
        const key = nodeKey(artistId)
        const display = renderer.getNodeDisplayData(key)
        if (!display) continue
        const centre = renderer.framedGraphToViewport(display)
        let extent = 0
        for (const member of clusterMembersRef.current.get(artistId) ?? []) {
          const memberDisplay = renderer.getNodeDisplayData(member)
          if (!memberDisplay) continue
          const p = renderer.framedGraphToViewport(memberDisplay)
          extent = Math.max(extent, Math.hypot(p.x - centre.x, p.y - centre.y))
        }
        const size = graph.getNodeAttribute(key, 'size') as number
        const specRadius = (shortSide * (0.08 + size * 0.012)) / zoom
        const radius = Math.max(24, Math.min(specRadius, extent * 1.6 + 30))
        if (centre.x + radius < 0 || centre.x - radius > width || centre.y + radius < 0 || centre.y - radius > height) continue
        const dimmed = focusCluster != null && focusCluster !== artistId
        const alpha = colors.glowAlpha * (dimmed ? 1 - (1 - UNFOCUSED_GLOW_ALPHA) * focusProgress : 1)
        const gradient = glowContext.createRadialGradient(centre.x, centre.y, 0, centre.x, centre.y, radius)
        gradient.addColorStop(0, withAlphaFactor(hex, 1, alpha))
        gradient.addColorStop(1, withAlphaFactor(hex, 1, 0))
        glowContext.fillStyle = gradient
        glowContext.beginPath()
        glowContext.arc(centre.x, centre.y, radius, 0, Math.PI * 2)
        glowContext.fill()
      }
    }
    renderer.on('afterRender', drawGlows)

    /* The queue as a route and the listening trail (#639, MapRoute.tsx,
     * MapTrail.tsx): their lines on a layer under the dots, their badges,
     * dots and rings on one over them and under the labels. Drawn on every
     * frame sigma draws, from where it drew each node; with neither on, the
     * layers are emptied once and cost nothing after. */
    const modesUnder = createOverlayCanvas(renderer, 'modesUnder', { beforeLayer: 'nodes' })
    const modesOver = createOverlayCanvas(renderer, 'modesOver', { afterLayer: 'nodes' })
    // The stops the last frame drew, for a pointer over a badge.
    let routeDrawn: DrawnStop[] = []
    const drawnAt = (key: string): TrailPoint | null => {
      const display = renderer.getNodeDisplayData(key)
      if (!display || display.hidden) return null
      const { x, y } = renderer.framedGraphToViewport(display)
      return { x, y, radius: renderer.scaleSize(display.size) }
    }
    const drawModes = () => {
      const modes = modesDrawRef.current
      routeDrawn = []
      const travel = travelRef.current
      if (!modes.route && !modes.trail && !modes.outward && !modes.path && !modes.selection && !travel) {
        modesUnder.clear()
        modesOver.clear()
        setRouteShown([])
        return
      }
      const under = modesUnder.begin()
      const over = modesOver.begin()
      if (!under || !over) return
      const colors = themeColorsRef.current
      if (modes.trail) {
        const points: TrailPoint[] = []
        const visited = new Map<string, TrailPoint>()
        for (const id of modes.trail) {
          const key = nodeKey(id)
          const point = drawnAt(key)
          if (!point) continue
          points.push(point)
          if (key !== modes.playing) visited.set(key, point)
        }
        drawTrailLine(under, points, colors.ink, renderer.getDimensions())
        drawTrailRings(over, [...visited.values()], colors.ink2)
      }
      if (modes.route) {
        const { line, stops } = routeStops(modes.route.playing, modes.route.queue, (key) => drawnAt(key) != null, modes.route.numbered)
        drawRouteLine(under, line.map((key) => drawnAt(key)!), colors, renderer.getDimensions())
        routeDrawn = stops.map((stop) => ({ ...stop, ...drawnAt(stop.key)! }))
        const hover = getRouteHover()
        drawRouteMarks(over, routeDrawn, colors, hover?.from === 'list' ? hover.index : null)
      }
      // #640: play outward's links under the dots, its rings and numbered
      // badges over them; a path's chain under them and its stops' rings
      // over; the selection's rings. A node the map doesn't draw has none.
      if (modes.outward) {
        const { links, rings, badges } = modes.outward
        drawOutwardLinks(under, links.map((link) => ({ alpha: link.alpha, points: link.keys.map(drawnAt).filter((p) => p != null) })), colors.accent)
        drawOutwardMarks(
          over,
          rings.flatMap((ring) => {
            const at = drawnAt(ring.key)
            return at ? [{ ...at, alpha: ring.alpha, out: ring.out }] : []
          }),
          badges.flatMap((badge) => {
            const at = drawnAt(badge.key)
            return at ? [{ ...at, step: badge.step }] : []
          }),
          colors,
        )
      }
      if (modes.path) {
        // A step's track the show chips hide leaves the chain straight
        // between its two stops.
        drawPathChain(under, [modes.path.chain.flatMap((step) => step.map(drawnAt).filter((p) => p != null))], colors.accent)
        drawPathRings(over, modes.path.stops.map(drawnAt).filter((p) => p != null), colors.accent)
      }
      if (modes.selection) drawSelectionRings(over, modes.selection.map(drawnAt).filter((p) => p != null), colors.accent)
      // #676: the travelling dot, the halo's size, over everything here.
      const path = travel ? routePath(travel.route, travelLine) : null
      if (travel && path) {
        const from = drawnAt(nodeKey(travel.from))
        const to = drawnAt(nodeKey(travel.to))
        const radius = to ? (from ? from.radius + (to.radius - from.radius) * travel.progress : to.radius) : (from?.radius ?? 0)
        const glow = withAlphaFactor(colors.accent, TRAVEL_GLOW_ALPHA)
        drawTravelDot(over, pointAlong(path.points, travel.progress), radius + HALO_CLEARANCE_PX, colors.accent, glow)
      }
      setRouteShown(routeDrawn.map((stop) => stop.index))
    }
    renderer.on('afterRender', drawModes)
    // A row hovered in up next rings its stop.
    const offRouteHover = subscribeRouteHover(() => renderer.scheduleRender())

    /* Every node as the last frame drew it, in viewport px: what the mouse's
     * and a finger's picks measure against (tapPick.ts). Built on the first
     * pick after a frame and kept until the next, so a pointer moving over a
     * still map scans an array rather than asking sigma for every node. */
    let drawn: TapCandidate[] | null = null
    const drawnNodes = (): TapCandidate[] => {
      if (drawn) return drawn
      const nodes: TapCandidate[] = []
      graph.forEachNode((key) => {
        const display = renderer.getNodeDisplayData(key)
        if (!display) return
        const { x, y } = renderer.framedGraphToViewport(display)
        nodes.push({ key, x, y, radius: renderer.scaleSize(display.size), labelled: labelsDrawn.has(key), hidden: display.hidden })
      })
      drawn = nodes
      return nodes
    }
    // The node the mouse at `point` means, if it's still on the map. A
    // route's badge (#639) is wider than the dot under it, and means its
    // track.
    const mousePick = (point: ScreenPoint): string | null => {
      const badge = badgeAt(point, routeDrawn)
      if (badge && graph.hasNode(badge.key)) return badge.key
      const key = pickMouseTarget(point, drawnNodes(), renderer.getDimensions())
      return key != null && graph.hasNode(key) ? key : null
    }
    // Hovering a badge washes its row in up next.
    const hoverBadge = (point: ScreenPoint | null) => {
      const badge = point ? badgeAt(point, routeDrawn) : null
      if (badge) setRouteHover({ index: badge.index, from: 'map' })
      else if (getRouteHover()?.from === 'map') setRouteHover(null)
    }

    /* Hover is the mouse's, and follows its pick (#450): the cursor, the
     * plate and the hover focus all show the node a click there would
     * select. Sigma's own enterNode and leaveNode follow the pixel under the
     * pointer, so they go unused. A finger never hovers: resting on a node is
     * the start of a tap or a pan, and nothing would ever end it. */
    const mouseCaptor = renderer.getMouseCaptor()
    let hovered: string | null = null
    // Where the mouse is over the map, or null once it leaves.
    let pointer: ScreenPoint | null = null
    let repickTimeout: ReturnType<typeof setTimeout> | null = null

    const enterHover = (node: string) => {
      if (dwellTimeout != null) clearTimeout(dwellTimeout)
      const keys = new Set(graph.neighbors(node))
      keys.add(node)
      hoverFocus = { keys, cluster: null }
      dwellTimeout = setTimeout(() => {
        dwellTimeout = null
        // The setting gates only the focus; the plate still names the node,
        // since that's wayfinding rather than the stronger "recede
        // everything else".
        if (dimOnHoverEnabledRef.current) {
          hoverActive = true
          applyFocus()
        }
        setHoveredNodeId(Number(node))
      }, HOVER_DWELL_MS)
    }
    const leaveHover = () => {
      setHoveredNodeId(null)
      if (dwellTimeout != null) {
        // The dwell never engaged, so nothing was focused: nothing to undo.
        // This is what stops a sweep across a cluster from strobing it.
        clearTimeout(dwellTimeout)
        dwellTimeout = null
        return
      }
      if (hoverActive) {
        hoverActive = false
        applyFocus()
      }
    }
    const setHover = (node: string | null) => {
      if (node === hovered) return
      if (hovered != null) leaveHover()
      hovered = node
      renderer.getContainer().style.cursor = node != null ? 'pointer' : ''
      if (node != null) enterHover(node)
    }

    mouseCaptor.on('mousemove', (e) => {
      pointer = { x: e.x, y: e.y }
      // While the button is down this is a drag or a pan, and what's hovered
      // stays put until it ends.
      if (!mouseCaptor.isMouseDown) {
        setHover(mousePick(pointer))
        hoverBadge(pointer)
      }
    })
    mouseCaptor.on('mouseleave', () => {
      pointer = null
      setHover(null)
      hoverBadge(null)
    })
    // The map can move under a still pointer: a wheel zoom, a fly, the layout
    // settling. The hover is picked again once it stops, so it never goes on
    // showing a node a click there wouldn't select.
    renderer.on('afterRender', () => {
      drawn = null
      if (pointer == null) return
      if (repickTimeout != null) clearTimeout(repickTimeout)
      repickTimeout = setTimeout(() => {
        repickTimeout = null
        if (pointer != null && !mouseCaptor.isMouseDown) {
          setHover(mousePick(pointer))
          hoverBadge(pointer)
        }
      }, HOVER_REPICK_MS)
    })

    // Standard sigma.js drag-node recipe: track the dragged node across
    // downNode -> mousemovebody -> mouseup, reposition it live, and save
    // the drop only once the drag actually ends — not on every frame.
    // 2026-08-29: also feeds the live simulation now, see mousemovebody
    // below — a drag no longer just repositions its own node, it reheats
    // the whole graph so neighbors visibly react (repel + collide pushing
    // out of the way), matching Obsidian's live-physics drag feel.
    let draggedNode: string | null = null
    let downAt: { x: number; y: number } | null = null
    // Where the last mouse press landed, on a node or not, and the node it
    // picked. Kept past mouseup, which comes before the click they decide.
    let pressAt: { x: number; y: number } | null = null
    let pressPick: string | null = null
    // Whether the pointer has moved far enough since mousedown for this to be
    // a drag rather than a click.
    //
    // This was a bare boolean set by the first mousemove, which is not the
    // same question: sigma fires mousemovebody on sub-pixel jitter, so every
    // ordinary click on a node counted as a drag. It cost nothing while the
    // consequence was rewriting a node's position to where it already was,
    // and became load-bearing the moment a click also had to select and fly —
    // a click that registers as a drag now silently does nothing at all.
    let didDrag = false

    // #23: set once downNode fires on a node that's already part of the
    // current multiselect — every member's graph position at that moment, so
    // mousemovebody below can move each one by the same delta the pointer
    // travels rather than snapping every node in the group to the cursor
    // (which is what the single-node branch does, and is fine for one node,
    // but would collapse a group onto a single point).
    let groupDragOrigins: Map<string, { x: number; y: number }> | null = null
    let groupDragStartPointer: { x: number; y: number } | null = null

    const setMultiSelected = (keys: string[]) => {
      multiSelectedRef.current = keys
      setSelection(keys.map(Number))
    }

    // A drag starts only from a press on a drawn dot, so the gaps in a dense
    // map still pan it. It moves the node hover shows, which a press inside
    // a near tie (tapPick.ts) can make a neighbour of the dot under it.
    renderer.on('downNode', (e) => {
      // A finger on a node pans the map, as anywhere else; only a mouse
      // drags a node.
      if (isTouchEvent(e.event.original)) return
      const node = mousePick(e.event) ?? e.node
      draggedNode = node
      didDrag = false
      downAt = { x: e.event.x, y: e.event.y }

      const current = multiSelectedRef.current
      if (current.length >= 2 && current.includes(node)) {
        groupDragOrigins = new Map(
          current.map((key) => [
            key,
            { x: graph.getNodeAttribute(key, 'x') as number, y: graph.getNodeAttribute(key, 'y') as number },
          ]),
        )
      } else {
        groupDragOrigins = null
      }
    })

    const clickNode = (node: string) => {
      if (multiSelectedRef.current.length > 0) setMultiSelected([])
      const id = Number(node)
      // Clicking the selected node again clears it — one of the three ways
      // out of a selection, alongside clicking empty canvas and Escape
      // (App.tsx). No fly on the way out: the camera has already arrived
      // where the user asked it to go, and moving it again on dismissal
      // would undo a deliberate framing.
      if (selectedNodeIdRef.current === id) {
        onSelectNodeRef.current(null)
        return
      }
      onSelectNodeRef.current(id)
      flyToRef.current(id)
    }

    // Clicking the canvas itself is the deselect gesture. Nothing outside a
    // node has any other meaning here — panning is a drag, and sigma reports
    // that separately (and a lasso is claimed before it ever reaches
    // sigma's own drag tracking — see lassoActive below).
    const clickStage = () => {
      if (groupFocusRef.current != null) {
        groupFocusRef.current = null
        applyFocusRef.current()
      }
      if (selectedNodeIdRef.current != null) onSelectNodeRef.current(null)
      if (multiSelectedRef.current.length > 0) setMultiSelected([])
      cancelPathPick()
    }

    /* #640: what a click on a node means now. The node card's branch is
     * waiting for a second node: this is it. Shift with one node selected
     * and none by lasso asks for the path between them; otherwise shift,
     * or any click while "Select several" is on, adds the node to the
     * selection or takes it out (lasso.ts's nodeClick). A multi-selection
     * opens neither the card nor the panel. */
    const clickNodeWith = (node: string, shift: boolean) => {
      const id = Number(node)
      const picking = getPathPick()
      if (picking != null && !shift) {
        if (picking !== id) {
          onSelectNodeRef.current(null)
          void showPath(picking, id)
        } else cancelPathPick()
        return
      }
      const click = nodeClick(id, {
        shift,
        selecting: selectingRef.current,
        selected: selectedNodeIdRef.current,
        several: multiSelectedRef.current.length,
      })
      if (click.kind === 'select') return clickNode(node)
      if (click.kind === 'path') {
        onSelectNodeRef.current(null)
        void showPath(click.from, click.to)
        return
      }
      if (selectedNodeIdRef.current != null) onSelectNodeRef.current(null)
      toggleSelected(id)
    }

    // Sigma's clickNode and clickStage only say whether the pixel under the
    // pointer was a dot; both pick again. A click takes the mouse's pick, the
    // node hover shows, and a tap goes on to tapMap below.
    const clickMap = (event: ScreenPoint & { original: MouseEvent | TouchEvent }, underPointer: string | null) => {
      if (isTouchEvent(event.original)) return tapMap(event, underPointer)
      // A node drag, or a real marquee drag that happened to release over a
      // node — see marqueeActive below. Consumed here so the click that sigma
      // still synthesizes for it (its own drag-distance tracking never saw
      // the movement, since the handlers below claim every intervening
      // mousemovebody with preventSigmaDefault) doesn't also select/fly.
      if (didDrag || lassoActive) return
      // A pan that ended over a node. Sigma drops the click after three
      // moves, but a quick flick can arrive in fewer.
      if (pressAt != null && Math.hypot(event.x - pressAt.x, event.y - pressAt.y) >= DRAG_THRESHOLD_PX) return
      // A route's badge plays its place in the queue (#639).
      const badge = badgeAt(pressAt ?? event, routeDrawn)
      if (badge) {
        void playUpNext(playbackRef.current.next, badge.index)
        return
      }
      // The node its press picked, which hover has shown since. Picking again
      // here could disagree: a layout still settling moves the map between
      // press and release.
      const node = pressAt == null ? mousePick(event) : pressPick != null && graph.hasNode(pressPick) ? pressPick : null
      if (node != null) clickNodeWith(node, event.original.shiftKey)
      else clickStage()
    }
    renderer.on('clickNode', (e) => clickMap(e.event, e.node))
    renderer.on('clickStage', (e) => clickMap(e.event, null))

    // Sigma's captor answers a double-click by animating the camera to
    // ratio/2.2 over 200ms. DESIGN.md is explicit that the graph's own
    // pan/zoom is direct manipulation and never eased, and now that a single
    // click flies, a double-click would also race two camera animations
    // against each other. Suppressed on both the node and the stage.
    renderer.on('doubleClickNode', (e) => e.preventSigmaDefault())
    renderer.on('doubleClickStage', (e) => e.preventSigmaDefault())

    // Moves one node to a graph-space position, live — the shared tail end
    // of both the single-node and group-drag branches below. Mirrors the
    // pin/write-through split the single-node drag already used: a pinned
    // sim node (unlocked) is picked up by the simulation's own tick callback
    // (see createForceSimulation above, which copies sim positions into the
    // graph and refreshes every tick while alphaTarget keeps it running), so
    // only the locked case needs to write the graph directly here.
    const moveNodeTo = (key: string, x: number, y: number) => {
      const simNode = sim.nodesByKey.get(key)
      if (simNode) {
        simNode.fx = x
        simNode.fy = y
        simNode.x = x
        simNode.y = y
      }
      if (nodesLockedRef.current) {
        graph.setNodeAttribute(key, 'x', x)
        graph.setNodeAttribute(key, 'y', y)
      }
    }

    // #640: the lasso. lassoAt is set only when the press both starts on
    // empty canvas (draggedNode is still null at that point — see
    // handleMouseDown below) and has shift held, or "Select several" is on,
    // so an ordinary empty-canvas drag keeps panning exactly as before.
    // lassoActive flips true at the same DRAG_THRESHOLD_PX this file
    // already uses to tell a click from a drag, and is deliberately left set
    // after mouseup (reset instead at the top of the next handleMouseDown) —
    // clickMap above reads it to swallow the click sigma still synthesizes
    // for the gesture, the same role didDrag plays for an ordinary node drag.
    // It replaces #23's rectangle: the outline follows the pointer.
    let lassoAt: LassoPoint | null = null
    let lassoPoints: LassoPoint[] = []
    let lassoActive = false

    const drawLasso = (points: readonly LassoPoint[]) => lassoPathRef.current?.setAttribute('d', lassoPath(points))

    // Everything inside the outline when the pointer lifts joins the
    // selection: the dots the last frame drew, their centres.
    const finishLasso = () => {
      const inside = nodesInLasso(lassoPoints, drawnNodes())
      if (inside.length > 0) {
        if (selectedNodeIdRef.current != null) onSelectNodeRef.current(null)
        addToSelection(inside.map((n) => Number(n.key)))
      }
      lassoPoints = []
      drawLasso([])
    }

    // A move with the lasso open extends it, and claims the move from
    // sigma's pan. True when it did.
    const moveLasso = (at: LassoPoint): boolean => {
      if (!lassoAt) return false
      if (!lassoActive) {
        if (Math.hypot(at.x - lassoAt.x, at.y - lassoAt.y) < DRAG_THRESHOLD_PX) return true
        lassoActive = true
        lassoPoints = [lassoAt]
      }
      lassoPoints = extendLasso(lassoPoints, at)
      drawLasso(lassoPoints)
      return true
    }

    mouseCaptor.on('mousemovebody', (e) => {
      if (lassoAt && !draggedNode) {
        moveLasso(e)
        e.preventSigmaDefault()
        return
      }

      if (!draggedNode || !downAt) return
      if (!didDrag) {
        if (Math.hypot(e.x - downAt.x, e.y - downAt.y) < DRAG_THRESHOLD_PX) return
        didDrag = true
        // A drag doesn't move the camera, but it's a hand on the map (#639).
        userMoved()
        // Flagged only once this is a real drag, so an ordinary click never
        // routes the node through the hover canvas on its way to selecting.
        if (groupDragOrigins) {
          for (const key of groupDragOrigins.keys()) graph.setNodeAttribute(key, 'highlighted', true)
          groupDragStartPointer = renderer.viewportToGraph(e)
        } else {
          graph.setNodeAttribute(draggedNode, 'highlighted', true)
          // Dragging a node outside the selection drops it, the same way
          // clicking outside a selection would in any other app: this node
          // is what the gesture is about now. Only once it's a drag (#640):
          // a shift-click's press is on a node outside it too, and that
          // click adds it. Not while "Select several" is on, where the
          // selection is the point.
          if (multiSelectedRef.current.length > 0 && !selectingRef.current) setMultiSelected([])
        }
        // Reheats the simulation for the drag's duration — held via
        // alphaTarget rather than a one-shot alpha bump (forceSimulation.ts's
        // reheat) so neighbors keep reacting continuously while the pointer
        // moves, not just once at drag start. Skipped while locked: the
        // simulation stays stopped, and this drag only ever moves the
        // dragged node(s) directly (the branch below).
        if (!nodesLockedRef.current) sim.simulation.alphaTarget(0.3).restart()
      }

      if (groupDragOrigins && groupDragStartPointer) {
        // Every member moves by the same graph-space delta the pointer has
        // travelled since the drag started — not "snap to cursor" (what the
        // single-node branch below does), which would collapse the whole
        // group onto one point.
        const pos = renderer.viewportToGraph(e)
        const dx = pos.x - groupDragStartPointer.x
        const dy = pos.y - groupDragStartPointer.y
        for (const [key, origin] of groupDragOrigins) moveNodeTo(key, origin.x + dx, origin.y + dy)
      } else {
        // Pinned only for the duration of this drag — handleMouseUp below
        // releases it back to free physics the moment the pointer lifts (#46:
        // used to stay pinned forever, "the user layer always wins"; Daniel's
        // call on #46 was that a drop should just give a node a better
        // starting position — literal Obsidian's own behavior — not weld it
        // in place against everything connected to it).
        const pos = renderer.viewportToGraph(e)
        moveNodeTo(draggedNode, pos.x, pos.y)
      }
      if (nodesLockedRef.current) {
        // Simulation is stopped, so nothing will tick this into the graph —
        // moveNodeTo already wrote the graph directly above; just repaint.
        renderer.refresh()
      }
      e.preventSigmaDefault()
    })

    // Legato v4 (#638): a drop places the node. The drag's pin (moveNodeTo
    // above sets fx/fy so physics doesn't fight the cursor) stays set, so
    // it's held where it was dropped, locked or not, and the drop is saved
    // with its placed flag (placed.ts). #46 had a drop be only a starting
    // point; "release placement" and Tidy map give that back.
    const handleMouseUp = () => {
      if (draggedNode && didDrag) {
        const drops: { id: number; x: number; y: number }[] = []
        if (groupDragOrigins) {
          for (const key of groupDragOrigins.keys()) {
            const id = Number(key)
            const simNode = sim.nodesByKey.get(key)
            const x = simNode ? (simNode.x as number) : (graph.getNodeAttribute(key, 'x') as number)
            const y = simNode ? (simNode.y as number) : (graph.getNodeAttribute(key, 'y') as number)
            graph.removeNodeAttribute(key, 'highlighted')
            drops.push({ id, x, y })
            savedPositionsRef.current.set(key, { x, y })
          }
        } else {
          const id = Number(draggedNode)
          const simNode = sim.nodesByKey.get(draggedNode)
          const x = simNode ? (simNode.x as number) : (graph.getNodeAttribute(draggedNode, 'x') as number)
          const y = simNode ? (simNode.y as number) : (graph.getNodeAttribute(draggedNode, 'y') as number)
          graph.removeNodeAttribute(draggedNode, 'highlighted')
          drops.push({ id, x, y })
          savedPositionsRef.current.set(draggedNode, { x, y })
        }
        void placeNodes(drops)
        if (!nodesLockedRef.current) sim.simulation.alphaTarget(0)
        edgeRouter.schedule()
      }
      draggedNode = null
      downAt = null
      groupDragOrigins = null
      groupDragStartPointer = null

      if (lassoAt) {
        if (lassoActive) finishLasso()
        lassoAt = null
      }
    }

    // Pins the projection while dragging so the graph does not reflow under
    // the cursor. Also where a shift+drag starting on empty canvas commits to
    // being a lasso instead of the default camera pan — draggedNode
    // is reliably up to date here already: sigma's own picking (which sets it,
    // via downNode above) runs synchronously inside the same native mousedown
    // that triggers this handler, and is registered first.
    const handleMouseDown = (e: { x: number; y: number; original: MouseEvent | TouchEvent }) => {
      if (!renderer.getCustomBBox()) renderer.setCustomBBox(renderer.getBBox())
      pressAt = { x: e.x, y: e.y }
      pressPick = mousePick(e)
      // A press that missed every dot isn't a node drag, whatever the last
      // press was; one on a dot went through downNode above, which reset it.
      if (draggedNode == null) didDrag = false
      // The map may have moved under a still pointer since it last hovered:
      // the press shows the node its click will select.
      setHover(pressPick)
      lassoActive = false
      lassoAt = draggedNode == null && (e.original.shiftKey || selectingRef.current) ? { x: e.x, y: e.y } : null
    }

    mouseCaptor.on('mouseup', handleMouseUp)
    mouseCaptor.on('mousedown', handleMouseDown)

    /* Touch (touchGestures.ts). Sigma's captor keeps one-finger panning,
     * taps, and blocking the page's own scroll and zoom (its canvas is
     * touch-action: none). Two fingers are taken over here: zoom about the
     * point between them, no rotation. */
    const touchCaptor = renderer.getTouchCaptor()
    const tapGuard = new TapGuard()

    /* A dot is far smaller than a fingertip (#409), so a finger doesn't
     * keep sigma's pick of the pixel under it: a tap takes the nearest drawn
     * node in reach (tapPick.ts), and clears the selection only when there's
     * none. A stylus is as precise as a mouse and keeps sigma's pick. */
    /* #644: a finger held still on a node opens its map actions on a
     * phone, picked as a tap picks. A hold off every node is nothing. */
    const holdGuard = new HoldGuard((at) => {
      const onHold = onHoldNodeRef.current
      if (!onHold) return false
      const node = pickTapTarget(at, drawnNodes(), renderer.getDimensions())
      if (node == null) return false
      onHold(Number(node))
      return true
    })
    const tapMap = (tap: ScreenPoint & { original: Event }, underTap: string | null) => {
      if (!tapGuard.allowsTap() || holdGuard.held() || lassoActive) return
      const node = isStylusTouch(tap.original) ? underTap : pickTapTarget(tap, drawnNodes(), renderer.getDimensions())
      if (node != null) clickNodeWith(node, false)
      else clickStage()
    }
    let pinch: { camera: CameraState; from: [ScreenPoint, ScreenPoint] } | null = null
    touchCaptor.on('touchdown', (e) => {
      if (!renderer.getCustomBBox()) renderer.setCustomBBox(renderer.getBBox())
      // Fresh when every finger on the glass just landed; sigma also
      // reports a touchdown for the finger left behind when one lifts.
      const fresh = e.original.type === 'touchstart' && e.original.touches.length === e.original.changedTouches.length
      tapGuard.down(e.touches, fresh)
      holdGuard.down(e.touches, fresh)
      pinch = e.touches.length === 2 ? { camera: renderer.getCamera().getState(), from: [e.touches[0], e.touches[1]] } : null
      // #640: with "Select several" on, one finger dragging from the empty
      // map lassos, as the mouse does, rather than panning. A second finger
      // landing on a lasso under way makes it a pan: the outline goes
      // (#644).
      if (lassoActive) {
        lassoPoints = []
        drawLasso([])
      }
      lassoActive = false
      lassoAt =
        selectingRef.current && e.touches.length === 1 && fresh && pickTapTarget(e.touches[0], drawnNodes(), renderer.getDimensions()) == null
          ? { x: e.touches[0].x, y: e.touches[0].y }
          : null
    })
    touchCaptor.on('touchmove', (e) => {
      tapGuard.move(e.touches)
      holdGuard.move(e.touches)
      if (lassoAt && e.touches.length === 1) {
        moveLasso(e.touches[0])
        e.preventSigmaDefault()
        return
      }
      if (e.touches.length !== 1) lassoAt = null
      if (!pinch || e.touches.length !== 2) return
      e.preventSigmaDefault()
      const camera = renderer.getCamera()
      camera.setState(
        pinchCameraState(
          pinch.camera,
          pinch.from,
          [e.touches[0], e.touches[1]],
          (point, cameraState) => renderer.viewportToFramedGraph(point, { cameraState }),
          (ratio) => camera.getBoundedRatio(ratio),
        ),
      )
    })

    touchCaptor.on('touchup', () => {
      holdGuard.up()
      if (lassoAt && lassoActive) finishLasso()
      lassoAt = null
    })

    return () => {
      holdGuard.up()
      if (dwellTimeout != null) clearTimeout(dwellTimeout)
      if (repickTimeout != null) clearTimeout(repickTimeout)
      if (cameraSettleTimer != null) clearTimeout(cameraSettleTimer)
      if (followSettleTimer != null) clearTimeout(followSettleTimer)
      follow.kill()
      followRef.current = null
      offRouteHover()
      setRouteShown([])
      renderer.getContainer().style.cursor = ''
      cancelFocusAnim?.()
      cancelSettleFitAnimRef.current?.()
      applyFocusRef.current = () => {}
      sim.simulation.stop()
      simulationRef.current = null
      edgeRouter.kill()
      edgeRouterRef.current = null
      renderer.off('afterRender', trailingRedraw.rendered)
      trailingRedraw.kill()
      renderer.getCamera().off('updated', refreshOnZoom)
      renderer.getCamera().off('updated', settleLabelsAfterCameraMove)
      renderer.kill()
      rendererRef.current = null
      graphRef.current = null
      setActiveRenderer(null)
    }
    // Deliberately [] — runs once per mount. Everything live is read
    // through refs; force params and lock have their own sync effects.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Data sync — updates the existing graph in place whenever fetched data
  // changes, without touching the renderer (which would reset the camera).
  useEffect(() => {
    const graph = graphRef.current
    const renderer = rendererRef.current
    if (!graph || !renderer || loading) return

    const hadNoNodes = graph.order === 0
    const sizeOf = (node: GraphNode) => {
      switch (node.type) {
        case 'artist':
          return artistSize(clusters.releasesOf.get(node.id)?.length ?? 0)
        case 'release':
          return RELEASE_SIZE
        case 'recording':
          return RECORDING_SIZE
        case 'credit':
          return CREDIT_SIZE
        case 'label':
          return LABEL_SIZE
        default:
          return OTHER_SIZE
      }
    }
    const roles = personRoles(edges)
    const addedAtRest = syncGraph(
      graph,
      nodes,
      edges,
      (id) => drawsPerson(roles.get(id), shownRoles),
      shownRoles.has('showLabels'),
      sizeOf,
      themeColorsRef.current,
    )
    onStatsRef.current?.({ nodes: graph.order, edges: graph.size })
    const saved = savedPositionsRef.current
    for (const key of saved.keys()) if (!graph.hasNode(key)) saved.delete(key)
    for (const [key, spot] of addedAtRest) saved.set(key, spot)

    // The same post-sync graph feeds the live simulation. Existing nodes
    // keep their live position; a new node, a changed radius or a lost
    // neighbour settles what's around it (forceSimulation.ts's sync).
    const simNodes: SimNodeInput[] = []
    graph.forEachNode((key, attrs) => {
      simNodes.push({
        key,
        x: attrs.x as number,
        y: attrs.y as number,
        radius: (attrs.size as number) + COLLIDE_PADDING,
        atRest: addedAtRest.has(key),
        placed: placedRef.current.has(Number(key)),
      })
    })
    const simLinks: { source: string; target: string }[] = []
    graph.forEachEdge((_edgeKey, _attrs, source, target) => simLinks.push({ source, target }))
    simulationRef.current?.sync(simNodes, simLinks)
    // A map that opened on its saved layout runs no physics, so no settle
    // ends to route it (#638). One that is settling routes when it ends.
    edgeRouterRef.current?.schedule()

    // Fit the camera only on this renderer's first population — a
    // background refresh must never move the view out from under the user.
    if (hadNoNodes) {
      const bbox = robustBBox(graph)
      if (bbox) renderer.setCustomBBox(insetForShell(renderer, bbox, visibleArea(renderer)))
      // From here the frame follows the map until it has settled, unless it
      // came back from a saved layout (followBuild, in the renderer effect).
      if (bbox && !simulationRef.current?.openedOnSavedLayout()) {
        const { x, y, ratio, angle } = renderer.getCamera().getState()
        followBuildRef.current = { camera: { x, y, ratio, angle } }
      }
    }
  }, [nodes, edges, loading, shownRoles, clusters, visibleArea])

  /* Legato v4 (#639): the map's modes. */
  const following = mapMode?.follow ?? 'off'
  const playingId = playback.status.currentRecordingNodeId
  const trailSessions = useTrailSessions(mapMode?.trail ?? null)

  // Follow along brings the playing node into frame when it starts, when
  // the track changes, and when the node first reaches the map. After the
  // data sync above, so a node it just added is there.
  useEffect(() => {
    followRef.current?.update(following, playingId)
  }, [following, playingId, nodes, loading])
  // And before the track change is painted (#676): a travel that starts
  // hides the halo, which would otherwise flash at the new track first.
  useLayoutEffect(() => {
    followRef.current?.update(following, playingId)
  }, [following, playingId])

  // The free space moving (a panel opening or closing, a drag on its edge,
  // the window resizing) moves the middle it follows to: once it has held
  // still for a moment, the camera glides there.
  const layoutSeenRef = useRef(false)
  useEffect(() => {
    if (!layoutSeenRef.current) {
      layoutSeenRef.current = true
      return
    }
    const timer = setTimeout(() => {
      if (mapModeRef.current?.follow === 'following') followRef.current?.update('following', playbackRef.current.status.currentRecordingNodeId, 'settle')
    }, FOLLOW_LAYOUT_REST_MS)
    return () => clearTimeout(timer)
  }, [layout.leftOccupancy, layout.rightOccupancy, layout.width, layout.height])

  // Selecting a node pauses it, from the map or from anywhere else.
  const lastSelectedRef = useRef(selectedNodeId)
  useEffect(() => {
    if (selectedNodeId != null && selectedNodeId !== lastSelectedRef.current) userMoved()
    lastSelectedRef.current = selectedNodeId
  }, [selectedNodeId, userMoved])

  // Following with nothing selected focuses the playing node's cluster,
  // and the playing track keeps its label.
  useEffect(() => {
    const follows = following === 'following' && playingId != null
    followFocusRef.current = follows ? focusFor(playingId, graphRef.current, clusters.clusterOf, clusterMembers) : null
    followLabelKeyRef.current = follows ? nodeKey(playingId) : null
    applyFocusRef.current()
    rendererRef.current?.refresh()
  }, [following, playingId, clusters, clusterMembers, nodes])

  // What the route and the trail draw. The route redraws as the queue
  // changes and never animates in; the trail's lines dim the map's.
  const routeOn = mapMode?.route ?? false
  const trailOn = mapMode?.trail != null
  const upNext = playback.upNext
  // While play outward fills the queue, its steps' badges are the map's
  // only numbers, and the route's stops are dots (#669).
  const routeNumbers = routeNumbered(playback.queueSource)
  // #640: play outward, the path between two and a selection of several.
  // A selection, a path or a station draws on the desktop's map and the
  // phone's alike; the phone has no bar or pills until its tools do.
  const station = useOutward()
  const path = usePath()
  const pathPick = usePathPick()
  const graphIndex = useMemo(() => indexGraph(nodes, edges), [nodes, edges])
  graphIndexRef.current = graphIndex
  // The map draws a node: it's in the graph and the show chips show it.
  const drawsNode = useCallback((id: number) => {
    const graph = graphRef.current
    const key = nodeKey(id)
    return graph != null && graph.hasNode(key) && !hiddenByShow(graph.getNodeAttribute(key, 'nodeType') as string, liveRef.current)
  }, [])
  // A path is drawn once every stop of it is: one through a person the map
  // hides, or a label, is "no path" on the map (MapPath.tsx says why).
  const pathDrawn = path?.status === 'ready' && path.path.nodes.every((n) => drawsNode(n.id)) ? path.path : null
  const outwardShown = station != null && !station.stopped ? station : null
  useEffect(() => {
    const playingKey = playingId != null ? nodeKey(playingId) : null
    const dimmed = modesDrawRef.current.dimLines
    const dimLines = trailOn || pathDrawn != null
    const chain = pathDrawn ? chainSteps(pathDrawn, graphIndex) : []
    modesDrawRef.current = {
      route: routeOn ? { playing: playingKey, queue: upNext.map((entry) => nodeKey(entry.recordingNodeId)), numbered: routeNumbers } : null,
      trail: trailOn ? trailNodes(trailSessions, playingId) : null,
      playing: playingKey,
      outward: outwardShown ? outwardMarks(outwardShown.walk, nodeKey) : null,
      path: pathDrawn
        ? {
            chain: chain.map((step, i) => (step ?? [pathDrawn.nodes[i]!.id, pathDrawn.nodes[i + 1]!.id]).map(nodeKey)),
            stops: pathDrawn.nodes.map((n) => nodeKey(n.id)),
          }
        : null,
      selection: selection.length > 0 ? selection.map(nodeKey) : null,
      dimLines,
    }
    const stops = new Set(pathDrawn ? pathDrawn.nodes.map((n) => nodeKey(n.id)) : [])
    const relabel = stops.size !== pathLabelKeysRef.current.size || [...stops].some((key) => !pathLabelKeysRef.current.has(key))
    pathLabelKeysRef.current = stops
    if (dimmed !== dimLines || relabel) rendererRef.current?.refresh()
    else rendererRef.current?.scheduleRender()
  }, [routeOn, trailOn, upNext, routeNumbers, playingId, trailSessions, outwardShown, pathDrawn, selection, graphIndex])

  // A path, once it's drawn, is framed whole as focusNodes frames a set,
  // and nothing is selected: the pill names it instead of a card. A camera
  // move follow along didn't make pauses it, as any other does.
  useEffect(() => {
    if (!pathDrawn) return
    if (selectedNodeIdRef.current != null) onSelectNodeRef.current(null)
    const middles = chainSteps(pathDrawn, graphIndex).flatMap((step) => step ?? [])
    if (focusNodes([...pathDrawn.nodes.map((n) => n.id), ...middles], false)) userMoved()
    // Framed once per path, not again as the graph refetches.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathDrawn])

  // Selecting a node clears the path, from the map or anywhere else.
  const pathSelectionRef = useRef(selectedNodeId)
  useEffect(() => {
    if (selectedNodeId != null && selectedNodeId !== pathSelectionRef.current) clearPath()
    pathSelectionRef.current = selectedNodeId
  }, [selectedNodeId])

  // The selection's close and Escape: it clears, and "Select several"
  // goes off.
  const leaveSelection = useCallback(() => {
    clearSelection()
    const mode = mapModeRef.current
    if (mode?.selecting) onMapModeChangeRef.current?.({ ...mode, selecting: false })
  }, [])

  // Escape takes the map's own first: the branch's waiting pick, then the
  // selection and "Select several", then the path. The map options, open,
  // close on it themselves.
  const mapOptionsOpenRef = useRef(false)
  mapOptionsOpenRef.current = mapOptionsOpen
  useEscapeFirst(
    pathPick != null || selection.length > 0 || (mapMode?.selecting ?? false) || path != null,
    () => {
      if (getPathPick() != null) cancelPathPick()
      else if (getSelection().length > 0 || mapModeRef.current?.selecting) leaveSelection()
      else clearPath()
    },
    () => mapOptionsOpenRef.current,
  )

  // Each artist's glow colour: the average of its records' cover colours
  // (eight at most — enough to find the mean), or its own photo's for an
  // artist with no records on the map. Sampled a few artists at a time and
  // cached across refetches; the map repaints in batches as they land.
  useEffect(() => {
    let cancelled = false
    let refreshTimer: ReturnType<typeof setTimeout> | null = null
    const scheduleRefresh = () => {
      if (refreshTimer != null) return
      refreshTimer = setTimeout(() => {
        refreshTimer = null
        rendererRef.current?.refresh()
      }, 200)
    }
    const queue = nodes.filter((n) => n.type === 'artist' && !glowColorsRef.current.has(n.id))
    const work = async () => {
      while (!cancelled && queue.length > 0) {
        const artist = queue.shift()!
        const hashes = [
          ...new Set(
            (clusters.releasesOf.get(artist.id) ?? []).map((id) => byId.get(id)?.cover_hash).filter((h): h is string => h != null),
          ),
        ].slice(0, 8)
        if (hashes.length === 0 && artist.cover_hash) hashes.push(artist.cover_hash)
        if (hashes.length === 0) continue
        const sampled = await Promise.all(hashes.map((hash) => sampleCoverColor(hashCoverUrl(hash))))
        const mean = averageColors(sampled.filter((c): c is string => c != null))
        if (mean && !cancelled) {
          glowColorsRef.current.set(artist.id, mean)
          scheduleRefresh()
        }
      }
    }
    for (let i = 0; i < 4; i++) void work()
    return () => {
      cancelled = true
      if (refreshTimer != null) clearTimeout(refreshTimer)
    }
  }, [nodes, clusters, byId])

  const selectedNode = selectedNodeId != null ? byId.get(selectedNodeId) : undefined
  // A node showing its card doesn't also get a plate: the card says more.
  const hoveredNode = hoveredNodeId != null && hoveredNodeId !== selectedNodeId ? byId.get(hoveredNodeId) : undefined
  // Issue #85: whatever is playing, wherever it is — independent of both.
  const playingNodeId = playback.status.currentRecordingNodeId
  const playingNode = playingNodeId != null ? byId.get(playingNodeId) : undefined

  const reduced = () => osPrefersReducedMotion() || reducedMotionForcedRef.current
  const zoomBy = (direction: 'in' | 'out') => {
    const camera = rendererRef.current?.getCamera()
    if (!camera) return
    const duration = reduced() ? 0 : 180
    if (direction === 'in') void camera.animatedZoom({ duration })
    else void camera.animatedUnzoom({ duration })
  }
  const fitMap = () => {
    const camera = rendererRef.current?.getCamera()
    if (!camera) return
    reframeToRobustBBox()
    void camera.animatedReset({ duration: reduced() ? 0 : SETTLE_REFIT_DURATION_MS })
  }
  fitMapRef.current = fitMap

  // Ordered error > building > empty: a failed scan is the most actionable
  // thing to say, a first scan explains a sparse map, and a scan that came
  // back empty is the fallback.
  const showEmptyState = !loading && nodes.length === 0
  const building = scanStatus.scanning && scanStatus.firstScan
  // "No music found" waits a moment before it's said. A scan's last event and
  // the graph it built arrive on separate sockets, a beat apart, and in
  // between the map is empty with nothing running: true of a library with
  // nothing readable in it, and for an instant of every first scan.
  const foundNothing = useLoadingWait(showEmptyState && !scanStatus.scanning && !scanStatus.error).visible
  // The mini-map (#639) reads the live map through this.
  const miniMapSource = useMemo(
    () =>
      activeRenderer
        ? sigmaMiniMapSource(activeRenderer, {
            visibleArea: () => visibleArea(activeRenderer),
            viewArea: () => {
              const { width, height } = activeRenderer.getDimensions()
              return { left: layoutRef.current.leftOccupancy, right: width - layoutRef.current.rightOccupancy, top: 0, bottom: height }
            },
            bounds: () => (graphRef.current ? robustBBox(graphRef.current) : null),
            glowColors: () => glowColorsRef.current,
            clusterMembers: () => clusterMembersRef.current,
            playingKey: () => modesDrawRef.current.playing,
          })
        : null,
    [activeRenderer, visibleArea],
  )
  // #675: the toolbar and the mini-map are one group at the bottom right of
  // the free space. The mini-map shows while the whole map doesn't fit, with
  // room for it; fits and flights keep clear of where it can be.
  const chromeDrawn = !showEmptyState && toolbar && !phone
  const miniMapAllowed = chromeDrawn && mapMode != null && miniMapShown({ enabled: miniMap, phone, free: layout.free, fits: false })
  const miniMapFits = useMiniMapFits(miniMapSource, miniMapAllowed, layout, playerRow)
  const chromeParts: ChromeParts = { miniMap: miniMapAllowed && !miniMapFits, row: playerRow, modes: mapMode != null && onMapModeChange != null }
  const chromeGroup = mapChromeGroup(layout, chromeParts)
  chromeRef.current = chromeDrawn ? { ...chromeParts, miniMap: miniMapAllowed } : null
  const trail = mapMode?.trail != null ? trailSummary(mapMode.trail, trailSessions) : null

  // On a phone, the map's cards centre in the map the shell leaves showing.
  const insets = mapInsets ?? phoneInsets(layout)
  const noticePlacement = phone ? { top: `calc(50% + ${(insets.top - insets.bottom) / 2}px)` } : undefined

  return (
    <div className="absolute inset-0">
      <div ref={containerRef} className="absolute inset-0" />

      {/* Above the map's own notices and chrome (z-10): a selection's card
       * must never sit under the first-scan card. */}
      <div className="pointer-events-none absolute inset-0 z-[15] overflow-hidden">
        {/* #640: the lasso, its path written as the pointer moves. */}
        <LassoOutline pathRef={lassoPathRef} />
        {/* #676: hidden while a dot travels to it, shown as it lands. */}
        {playingNode && !travelling && <NodePlayingHalo key={playingNode.id} renderer={activeRenderer} nodeKey={nodeKey(playingNode.id)} />}
        {selectedNode && <SelectionRing key={selectedNode.id} renderer={activeRenderer} nodeKey={nodeKey(selectedNode.id)} />}
        {hoveredNode && (
          <NodeHoverPlate
            key={hoveredNode.id}
            renderer={activeRenderer}
            nodeKey={nodeKey(hoveredNode.id)}
            title={hoveredNode.title}
            subtitle={hoveredNode.subtitle}
          />
        )}
        {/* #638: a placed node's pin, while it's hovered or selected,
         * over the hover plate, which sits under the dot. */}
        {[...new Set([hoveredNodeId, selectedNodeId])].map((id) =>
          id != null && placements.ids.has(id) ? <PlacedPin key={`pin ${id}`} renderer={activeRenderer} nodeKey={nodeKey(id)} /> : null,
        )}
        {/* A phone has no room for the card beside its node; its sheet
         * shows the node instead. */}
        {selectedNode && !phone && (
          <div className="pointer-events-auto">
            {/* A card that fails to draw shows why in its own corner, below
             * the capsule, instead of taking the map down with it. */}
            <ErrorBoundary
              key={selectedNode.id}
              fallback={(error) => (
                <div
                  className="glass absolute rounded-[16px] p-[12px]"
                  style={{ left: layout.leftOccupancy + INSET, top: INSET + CAPSULE_HEIGHT + INSET, width: NODE_CARD_WIDTH_PX }}
                >
                  <RenderError title={`The card for ${selectedNode.title} couldn't be drawn.`} error={error} />
                </div>
              )}
            >
              <NodeCard
                renderer={activeRenderer}
                node={selectedNode}
                nodeKey={nodeKey(selectedNode.id)}
                layout={layout}
                onOpenDetails={onOpenDetails}
                playback={playback}
              />
            </ErrorBoundary>
          </div>
        )}
      </div>

      {!showEmptyState && toolbar && (
        <MapToolbar
          onZoomIn={() => {
            userMoved()
            zoomBy('in')
          }}
          onZoomOut={() => {
            userMoved()
            zoomBy('out')
          }}
          onFit={() => {
            userMoved()
            fitMap()
          }}
          options={mapOptions}
          open={mapOptionsOpen}
          onOpenChange={setMapOptionsOpen}
          mode={mapMode}
          onModeChange={onMapModeChange}
          group={chromeGroup}
          miniMap={
            mapMode
              ? {
                  source: miniMapSource,
                  shown: chromeParts.miniMap,
                  playingKey: playingNodeId != null ? nodeKey(playingNodeId) : null,
                  theme,
                  onUserMove: userMoved,
                }
              : undefined
          }
        />
      )}
      {!showEmptyState && toolbar && mapMode && onMapModeChange && (
        <MapPills
          mode={mapMode}
          onModeChange={onMapModeChange}
          playing={playingNodeId != null}
          trail={trail}
          extra={
            outwardShown || path ? (
              <>
                {outwardShown && <OutwardPill station={outwardShown} narrow={layout.free < OUTWARD_PILL_NARROW} />}
                {path && (
                  <PathPill
                    shown={path}
                    titleOf={(id) => byId.get(id)?.title ?? ''}
                    drawn={drawsNode}
                    room={Math.max(0, layout.free - 48)}
                    playback={playback}
                  />
                )}
              </>
            ) : undefined
          }
        />
      )}
      {/* #640: the selection's bar, at the player's row's top. */}
      {!showEmptyState && toolbar && selection.length > 0 && (
        <SelectionBar ids={selection} playback={playback} onClear={leaveSelection} group={chromeGroup} />
      )}

      {building ? (
        <FirstScanCard progress={scanStatus.progress} phone={noticePlacement} />
      ) : scanStatus.error && showEmptyState ? (
        <MapNotice
          title="The scan stopped"
          body={scanStatus.error}
          actions={[{ label: 'Try again', onClick: scanStatus.retry, primary: true }]}
          phone={noticePlacement}
        />
      ) : showEmptyState && scanStatus.scanning ? (
        <MapNotice phone={noticePlacement} title="Reading your library" body="Artists and albums appear here as tracks are matched." />
      ) : foundNothing ? (
        // The map only draws once there's a folder (App.tsx), so "add one"
        // would be advice for something already done. The library list says
        // the same of this state (LibraryView.tsx).
        <MapNotice
          phone={noticePlacement}
          title="No music found"
          body="Legato couldn't read anything in your folders. Check them in Settings."
        />
      ) : mapOutOfView ? (
        <MapNotice
          phone={noticePlacement}
          title="The map spread out of view"
          body="The layout pushed everything past the edge of the window."
          actions={[
            { label: 'Re-center', onClick: reframeToRobustBBox, primary: true },
            {
              label: 'Restore defaults',
              onClick: () => {
                onRestoreDefaults?.()
                // Optimistic: restoring balanced forces reliably pulls the
                // map back as it resettles, and the settle check puts this
                // notice back if that's ever wrong.
                setMapOutOfView(false)
              },
            },
          ]}
        />
      ) : null}
    </div>
  )
})
