import { useSyncExternalStore } from 'react'
import type Sigma from 'sigma'
import type { QueueSource } from '../playback/usePlayback'

/* The queue as a route (Legato v4, #639): up next, drawn across the map.
 * DESIGN.md, "Legato v4" › The queue as a route.
 *
 * A dashed accent line, 1.5px, 5 on and 5 off at 95%, from the playing node
 * through the next nine queued tracks in order, above the map's lines and
 * under its dots, and no further (#669): Shuffle library queues 500, and a
 * line through all of them crossed the whole map and couldn't be read. Each
 * stop is a 16px accent badge carrying its place in the queue in mono
 * 10/500, drawn over its dot. A queued track the map isn't drawing (its
 * kind switched off in the show chips) is skipped by the line and has no
 * mark, and the stops keep their places in the queue, so a badge says the
 * same number as its row in up next. Hovering a row there rings its stop
 * (1.5px accent, 3px out); hovering a badge washes its row. A click on a
 * badge plays that entry. The route redraws when the queue changes, and
 * never animates in.
 *
 * While play outward fills the queue, its steps' badges are the map's
 * numbers, so the route's stops are 3px accent dots instead (#669).
 *
 * Drawn on the map's overlay layers (Canvas.tsx), from the positions sigma
 * already holds, on every frame sigma draws. */

/** How many of up next's places the route runs through, each numbered. */
export const ROUTE_STOPS = 9
export const BADGE_RADIUS = 8
export const STOP_DOT_RADIUS = 3
export const RING_OUT = 3
const LINE_WIDTH = 1.5
const DASH = [5, 5]
const LINE_ALPHA = 0.95

/** A queued track on the route: its place in up next and its node. */
export type RouteStop = { index: number; key: string; badge: boolean }

/** Whether the route numbers its stops for a queue from `source`: not while
 * play outward fills it, since its steps' badges are numbers on the map
 * already, and two sets would read as one. */
export function routeNumbered(source: QueueSource | null | undefined): boolean {
  return source?.kind !== 'outward'
}

/** The route through a queue: the line's nodes in order, from the playing
 * node, and the stops it marks, up to the queue's ninth place. `drawn` says
 * whether the map draws a node; `numbered`, whether a stop is a badge or a
 * dot (routeNumbered). */
export function routeStops(
  playingKey: string | null,
  queue: readonly string[],
  drawn: (key: string) => boolean,
  numbered = true,
): { line: string[]; stops: RouteStop[] } {
  const line: string[] = []
  if (playingKey != null && drawn(playingKey)) line.push(playingKey)
  const stops: RouteStop[] = []
  const end = Math.min(queue.length, ROUTE_STOPS)
  for (let index = 0; index < end; index++) {
    const key = queue[index]!
    if (!drawn(key)) continue
    line.push(key)
    stops.push({ index, key, badge: numbered })
  }
  return { line, stops }
}

/** Whether up next's row at `index` shows its number in an accent badge:
 * a row whose stop the map is drawing (`shown`, from useRouteShown), while
 * the route numbers its stops (`numbered`, routeNumbered). Up next asks for
 * itself rather than waiting on the map's next frame, so a queue that
 * becomes play outward's never lights a row for a frame. */
export function rowLit(index: number, shown: ReadonlySet<number>, numbered: boolean): boolean {
  return numbered && index < ROUTE_STOPS && shown.has(index)
}

export type ScreenPoint = { x: number; y: number }
/** A stop where the last frame drew it. */
export type DrawnStop = RouteStop & ScreenPoint & { radius: number }

export type RouteColors = { accent: string; onAccent: string }

/** How far past the screen's edge a line is still drawn. */
const CLIP_MARGIN = 8

/** The part of the segment a→b inside the box, as fractions along it, or
 * null when none of it is (Liang–Barsky). */
export function clipSegment(a: ScreenPoint, b: ScreenPoint, box: { left: number; top: number; right: number; bottom: number }): [number, number] | null {
  let t0 = 0
  let t1 = 1
  const dx = b.x - a.x
  const dy = b.y - a.y
  const edges: [number, number][] = [
    [-dx, a.x - box.left],
    [dx, box.right - a.x],
    [-dy, a.y - box.top],
    [dy, box.bottom - a.y],
  ]
  for (const [p, q] of edges) {
    if (p === 0) {
      if (q < 0) return null
      continue
    }
    const t = q / p
    if (p < 0) {
      if (t > t1) return null
      if (t > t0) t0 = t
    } else {
      if (t < t0) return null
      if (t < t1) t1 = t
    }
  }
  return [t0, t1]
}

/** The dashed line, on the layer under the dots. Only what's on screen is
 * stroked: zoomed in, a long queue's line runs for thousands of pixels off
 * it, and a canvas dashes every one of them. The dashes keep their phase
 * along the whole route, so they don't crawl as the map pans. */
export function drawRouteLine(
  ctx: CanvasRenderingContext2D,
  points: readonly ScreenPoint[],
  colors: RouteColors,
  view: { width: number; height: number },
): void {
  if (points.length < 2) return
  const box = { left: -CLIP_MARGIN, top: -CLIP_MARGIN, right: view.width + CLIP_MARGIN, bottom: view.height + CLIP_MARGIN }
  ctx.save()
  ctx.globalAlpha = LINE_ALPHA
  ctx.strokeStyle = colors.accent
  ctx.lineWidth = LINE_WIDTH
  ctx.lineJoin = 'round'
  ctx.setLineDash(DASH)
  let travelled = 0
  // A run of segments drawn as one path, from where it entered the screen.
  let running = false
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i]!
    const b = points[i + 1]!
    const length = Math.hypot(b.x - a.x, b.y - a.y)
    const clip = clipSegment(a, b, box)
    if (!clip) {
      if (running) ctx.stroke()
      running = false
    } else {
      const [t0, t1] = clip
      if (!running || t0 > 0) {
        if (running) ctx.stroke()
        ctx.lineDashOffset = travelled + length * t0
        ctx.beginPath()
        ctx.moveTo(a.x + (b.x - a.x) * t0, a.y + (b.y - a.y) * t0)
        running = true
      }
      ctx.lineTo(a.x + (b.x - a.x) * t1, a.y + (b.y - a.y) * t1)
      if (t1 < 1) {
        ctx.stroke()
        running = false
      }
    }
    travelled += length
  }
  if (running) ctx.stroke()
  ctx.restore()
}

/** Badges, or play outward's dots, and the hovered row's ring, on the
 * layer over the dots. Later stops first, so where two share a node the
 * lower number shows. */
export function drawRouteMarks(
  ctx: CanvasRenderingContext2D,
  stops: readonly DrawnStop[],
  colors: RouteColors,
  ringed: number | null,
): void {
  if (stops.length === 0) return
  ctx.save()
  ctx.fillStyle = colors.accent
  ctx.beginPath()
  for (const stop of stops) {
    if (stop.badge) continue
    ctx.moveTo(stop.x + STOP_DOT_RADIUS, stop.y)
    ctx.arc(stop.x, stop.y, STOP_DOT_RADIUS, 0, Math.PI * 2)
  }
  ctx.fill()
  ctx.font = "500 10px 'Sometype Mono Variable', ui-monospace, monospace"
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  for (let i = stops.length - 1; i >= 0; i--) {
    const stop = stops[i]!
    if (!stop.badge) continue
    ctx.fillStyle = colors.accent
    ctx.beginPath()
    ctx.arc(stop.x, stop.y, BADGE_RADIUS, 0, Math.PI * 2)
    ctx.fill()
    ctx.fillStyle = colors.onAccent
    ctx.fillText(String(stop.index + 1), stop.x, stop.y + 0.5)
  }
  if (ringed != null) {
    const stop = stops.find((s) => s.index === ringed)
    if (stop) {
      ctx.strokeStyle = colors.accent
      ctx.lineWidth = LINE_WIDTH
      ctx.beginPath()
      ctx.arc(stop.x, stop.y, (stop.badge ? BADGE_RADIUS : Math.max(STOP_DOT_RADIUS, stop.radius)) + RING_OUT, 0, Math.PI * 2)
      ctx.stroke()
    }
  }
  ctx.restore()
}

/** The badge under a point, the lowest number where two overlap. */
export function badgeAt(point: ScreenPoint, stops: readonly DrawnStop[]): DrawnStop | null {
  let best: DrawnStop | null = null
  for (const stop of stops) {
    if (!stop.badge || Math.hypot(point.x - stop.x, point.y - stop.y) > BADGE_RADIUS) continue
    if (best == null || stop.index < best.index) best = stop
  }
  return best
}

/* ---- Hover, both ways ---------------------------------------------------------- */

/** The stop being pointed at, and where: a badge on the map, or a row in
 * up next. The other side answers it, so neither washes itself twice. */
export type RouteHover = { index: number; from: 'map' | 'list' } | null

let hover: RouteHover = null
const hoverListeners = new Set<() => void>()

export function setRouteHover(next: RouteHover): void {
  if (next?.index === hover?.index && next?.from === hover?.from) return
  hover = next
  for (const listener of hoverListeners) listener()
}

export function getRouteHover(): RouteHover {
  return hover
}

export function subscribeRouteHover(listener: () => void): () => void {
  hoverListeners.add(listener)
  return () => hoverListeners.delete(listener)
}

export function useRouteHover(): RouteHover {
  return useSyncExternalStore(subscribeRouteHover, getRouteHover, getRouteHover)
}

/* Which of up next's places the map is drawing a stop for, so the list
 * lights exactly the numbers the map shows: none while the route is off,
 * the map isn't on screen, or a stop's kind is switched off, and none past
 * the ninth, where the route ends. */

let shown: ReadonlySet<number> = new Set()
const shownListeners = new Set<() => void>()

export function setRouteShown(indices: readonly number[]): void {
  if (indices.length === shown.size && indices.every((i) => shown.has(i))) return
  shown = new Set(indices)
  for (const listener of shownListeners) listener()
}

const getRouteShown = () => shown

function subscribeRouteShown(listener: () => void): () => void {
  shownListeners.add(listener)
  return () => shownListeners.delete(listener)
}

export function useRouteShown(): ReadonlySet<number> {
  return useSyncExternalStore(subscribeRouteShown, getRouteShown, getRouteShown)
}

/* ---- Playing a stop --------------------------------------------------------------- */

/** Plays up next's entry at `index`. The player has no "jump to", so it
 * steps forward that many times, each step queued behind the last, as up
 * next's own rows do. */
export async function playUpNext(next: () => Promise<unknown> | unknown, index: number): Promise<void> {
  for (let i = 0; i <= index; i++) await next()
}

/* ---- The overlay layers --------------------------------------------------------------- */

/** A 2D canvas laid into sigma's stack beside one of its layers, sized to
 * the map and the screen's pixels. `begin` clears it for a frame and hands
 * back its context, or null; `clear` empties it once when nothing draws, so
 * a map with no modes on pays nothing per frame. */
export function createOverlayCanvas(renderer: Sigma, id: string, placement: { beforeLayer: string } | { afterLayer: string }) {
  const canvas = renderer.createCanvas(id, placement)
  canvas.style.position = 'absolute'
  canvas.style.inset = '0'
  canvas.style.pointerEvents = 'none'
  const context = canvas.getContext('2d')
  let dirty = false
  return {
    begin(): CanvasRenderingContext2D | null {
      if (!context) return null
      const { width, height } = renderer.getDimensions()
      const dpr = window.devicePixelRatio || 1
      if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
        canvas.width = Math.round(width * dpr)
        canvas.height = Math.round(height * dpr)
        canvas.style.width = `${width}px`
        canvas.style.height = `${height}px`
      }
      context.setTransform(dpr, 0, 0, dpr, 0, 0)
      context.clearRect(0, 0, width, height)
      dirty = true
      return context
    },
    clear() {
      if (!dirty || !context) return
      context.setTransform(1, 0, 0, 1, 0, 0)
      context.clearRect(0, 0, canvas.width, canvas.height)
      dirty = false
    },
  }
}
