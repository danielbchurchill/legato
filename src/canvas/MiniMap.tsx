import { useEffect, useRef, useState } from 'react'
import type { ShellLayout } from '../shell/layout'
import {
  MINI_MAP_HEIGHT,
  MINI_MAP_WIDTH,
  miniFrame,
  miniMapPlacement,
  miniMapShown,
  miniViewRect,
  wheelFactor,
  type MiniFrame,
  type MiniMapSource,
  type Point,
  type Rect,
} from './mapChromeGeometry'

/* The mini-map (Legato v4, #639): the whole library, the view, and where the
 * music is. DESIGN.md, "Legato v4" › The mini-map.
 *
 * A 176 × 124 glass card at the left of the free space, 12px in from its
 * edge and from the bottom, lifted to 96px when the gap beside the player
 * is under 200px. It isn't drawn when the whole map already fits in the
 * view, when the free space is under 520px, or when "show the mini-map" is
 * off, and never on a phone.
 *
 * It draws each artist's cluster glow; artists as 1.7px ink dots, records as
 * 1px ink-2, tracks as 0.6px ink-3 at 55%; the view as a 1px ink rectangle
 * filled at 12%; and the playing node as a 2.5px accent dot in a 5.5px
 * accent ring at 50%. No labels, lines, route or trail. A click centres the
 * view there, a drag on the rectangle pans, the wheel zooms about the
 * pointer, and each of them pauses follow along.
 *
 * It's a 2D canvas of its own, drawn from the positions the main map
 * already holds, once the map comes to rest (a settle, the camera stopping)
 * and when the track changes: never per frame. Its own drag moves the
 * rectangle with the pointer, over a picture of the rest kept from the
 * last time it was drawn. */

type Colors = { ink: string; ink2: string; ink3: string; accent: string; glowAlpha: number }

function readColors(element: Element): Colors {
  const style = getComputedStyle(element)
  const read = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback
  const glow = Number.parseFloat(style.getPropertyValue('--map-glow'))
  return {
    ink: read('--color-ink', '#f2efe9'),
    ink2: read('--color-ink-2', '#a9adaf'),
    ink3: read('--color-ink-3', '#7e8386'),
    accent: read('--color-accent', '#bf68eb'),
    glowAlpha: Number.isFinite(glow) ? glow : 0.16,
  }
}

function hexWithAlpha(color: string, alpha: number): string {
  if (!color.startsWith('#')) return color
  const n = Number.parseInt(color.slice(1, 7), 16)
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`
}

const DOTS = [
  { kind: 'recording', radius: 0.6, alpha: 0.55, color: 'ink3' },
  { kind: 'release', radius: 1, alpha: 0.9, color: 'ink2' },
  { kind: 'artist', radius: 1.7, alpha: 1, color: 'ink' },
] as const

/** The map without the view: glows, dots and the playing node. */
function drawBase(ctx: CanvasRenderingContext2D, source: MiniMapSource, frame: MiniFrame, colors: Colors): void {
  for (const glow of source.glows()) {
    const c = frame.toMini(glow)
    const radius = Math.max(4, Math.min(16, glow.reach * frame.scale * 1.6 + 3))
    const gradient = ctx.createRadialGradient(c.x, c.y, 0, c.x, c.y, radius)
    gradient.addColorStop(0, hexWithAlpha(glow.color, colors.glowAlpha * 1.4))
    gradient.addColorStop(1, hexWithAlpha(glow.color, 0))
    ctx.fillStyle = gradient
    ctx.beginPath()
    ctx.arc(c.x, c.y, radius, 0, Math.PI * 2)
    ctx.fill()
  }
  const paths = { recording: new Path2D(), release: new Path2D(), artist: new Path2D() }
  source.forEachDot((x, y, kind) => {
    const c = frame.toMini({ x, y })
    const r = DOTS.find((d) => d.kind === kind)!.radius
    paths[kind].moveTo(c.x + r, c.y)
    paths[kind].arc(c.x, c.y, r, 0, Math.PI * 2)
  })
  for (const dot of DOTS) {
    ctx.globalAlpha = dot.alpha
    ctx.fillStyle = colors[dot.color]
    ctx.fill(paths[dot.kind])
  }
  ctx.globalAlpha = 1
  const playing = source.playing()
  if (playing) {
    const c = frame.toMini(playing)
    ctx.fillStyle = colors.accent
    ctx.beginPath()
    ctx.arc(c.x, c.y, 2.5, 0, Math.PI * 2)
    ctx.fill()
    ctx.globalAlpha = 0.5
    ctx.strokeStyle = colors.accent
    ctx.lineWidth = 1
    ctx.beginPath()
    ctx.arc(c.x, c.y, 5.5, 0, Math.PI * 2)
    ctx.stroke()
    ctx.globalAlpha = 1
  }
}

function drawView(ctx: CanvasRenderingContext2D, rect: Rect, colors: Colors): void {
  ctx.fillStyle = 'rgba(136,136,136,0.12)'
  ctx.strokeStyle = colors.ink
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.rect(rect.x, rect.y, rect.w, rect.h)
  ctx.fill()
  ctx.stroke()
}

function inside(p: Point, r: Rect): boolean {
  return p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h
}

type MiniMapProps = {
  source: MiniMapSource | null
  layout: ShellLayout
  enabled: boolean
  phone: boolean
  /** Redraws when the track changes or the theme does. */
  playingKey: string | null
  theme: string
  /** Any of its gestures: follow along pauses. */
  onUserMove: () => void
}

export function MiniMap({ source, layout, enabled, phone, playingKey, theme, onUserMove }: MiniMapProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [fits, setFits] = useState(false)
  const shown = source != null && miniMapShown({ enabled, phone, free: layout.free, fits })
  // The last picture of the map without the view, and the frame it was
  // drawn in, for the view to be drawn over as the card is dragged.
  const baseRef = useRef<{ image: HTMLCanvasElement; frame: MiniFrame; colors: Colors } | null>(null)
  const onUserMoveRef = useRef(onUserMove)
  onUserMoveRef.current = onUserMove

  // Whether the whole map fits, checked each time the map rests, so the
  // card can come and go even while it isn't drawn.
  useEffect(() => {
    if (!source || !enabled || phone) return
    const check = () => setFits(source.fits())
    check()
    return source.onRest(check)
  }, [source, layout, enabled, phone])

  const composeRef = useRef<() => void>(() => {})
  composeRef.current = () => {
    const canvas = canvasRef.current
    const base = baseRef.current
    if (!canvas || !base || !source) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const dpr = window.devicePixelRatio || 1
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(base.image, 0, 0)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    drawView(ctx, miniViewRect(base.frame, source.view(), MINI_MAP_WIDTH, MINI_MAP_HEIGHT), base.colors)
  }

  useEffect(() => {
    const canvas = canvasRef.current
    if (!shown || !canvas || !source) return
    const draw = () => {
      const bounds = source.bounds()
      if (!bounds) return
      const dpr = window.devicePixelRatio || 1
      const pixelW = Math.round(MINI_MAP_WIDTH * dpr)
      const pixelH = Math.round(MINI_MAP_HEIGHT * dpr)
      if (canvas.width !== pixelW || canvas.height !== pixelH) {
        canvas.width = pixelW
        canvas.height = pixelH
      }
      const image = baseRef.current?.image ?? document.createElement('canvas')
      image.width = pixelW
      image.height = pixelH
      const ctx = image.getContext('2d')
      if (!ctx) return
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, MINI_MAP_WIDTH, MINI_MAP_HEIGHT)
      const frame = miniFrame(bounds, MINI_MAP_WIDTH, MINI_MAP_HEIGHT, source.flipY())
      const colors = readColors(canvas)
      drawBase(ctx, source, frame, colors)
      baseRef.current = { image, frame, colors }
      composeRef.current()
    }
    draw()
    return source.onRest(draw)
  }, [shown, source, playingKey, theme, layout])

  // Click, drag and wheel. The wheel needs a listener that may prevent the
  // page's own scroll, which React's onWheel can't.
  useEffect(() => {
    const canvas = canvasRef.current
    if (!shown || !canvas || !source) return
    const at = (e: { clientX: number; clientY: number }): Point => {
      const box = canvas.getBoundingClientRect()
      return { x: e.clientX - box.left, y: e.clientY - box.top }
    }
    let gesture: { pointer: number; grab: Point; start: Point; moved: boolean; inRect: boolean } | null = null
    const viewRect = () => (baseRef.current ? miniViewRect(baseRef.current.frame, source.view(), MINI_MAP_WIDTH, MINI_MAP_HEIGHT) : null)
    const centre = (mini: Point) => {
      const frame = baseRef.current?.frame
      if (!frame) return
      onUserMoveRef.current()
      source.centreOn(frame.toGraph(mini))
      composeRef.current()
    }
    const onDown = (e: PointerEvent) => {
      if (e.button !== 0) return
      const p = at(e)
      const rect = viewRect()
      if (!rect) return
      e.preventDefault()
      canvas.setPointerCapture(e.pointerId)
      const inRect = inside(p, rect)
      // On the view, the drag holds it where it was taken; anywhere else the
      // view jumps there and follows the pointer from its middle.
      gesture = { pointer: e.pointerId, grab: inRect ? { x: p.x - (rect.x + rect.w / 2), y: p.y - (rect.y + rect.h / 2) } : { x: 0, y: 0 }, start: p, moved: false, inRect }
      if (!inRect) centre(p)
    }
    const onMove = (e: PointerEvent) => {
      if (!gesture || e.pointerId !== gesture.pointer) return
      const p = at(e)
      if (!gesture.moved && Math.hypot(p.x - gesture.start.x, p.y - gesture.start.y) < 3) return
      gesture.moved = true
      canvas.style.cursor = 'grabbing'
      centre({ x: p.x - gesture.grab.x, y: p.y - gesture.grab.y })
    }
    const onUp = (e: PointerEvent) => {
      if (!gesture || e.pointerId !== gesture.pointer) return
      // A click on the view without a drag centres there too.
      if (!gesture.moved && gesture.inRect) centre(at(e))
      gesture = null
      canvas.style.cursor = ''
    }
    const onWheel = (e: WheelEvent) => {
      const frame = baseRef.current?.frame
      if (!frame) return
      e.preventDefault()
      onUserMoveRef.current()
      source.zoomAbout(frame.toGraph(at(e)), wheelFactor(e.deltaY, e.deltaMode))
      composeRef.current()
    }
    canvas.addEventListener('pointerdown', onDown)
    canvas.addEventListener('pointermove', onMove)
    canvas.addEventListener('pointerup', onUp)
    canvas.addEventListener('pointercancel', onUp)
    canvas.addEventListener('wheel', onWheel, { passive: false })
    return () => {
      canvas.removeEventListener('pointerdown', onDown)
      canvas.removeEventListener('pointermove', onMove)
      canvas.removeEventListener('pointerup', onUp)
      canvas.removeEventListener('pointercancel', onUp)
      canvas.removeEventListener('wheel', onWheel)
    }
  }, [shown, source])

  if (!shown) return null
  const { left, bottom } = miniMapPlacement(layout)
  return (
    <div
      className="glass absolute z-10 overflow-hidden rounded-[var(--radius-card)]"
      style={{ left, bottom, width: 'var(--minimap-width)', height: 'var(--minimap-height)' }}
    >
      <canvas
        ref={canvasRef}
        role="img"
        aria-label="Mini-map: your view and the playing track"
        className="block cursor-pointer"
        style={{ width: MINI_MAP_WIDTH, height: MINI_MAP_HEIGHT, touchAction: 'none' }}
      />
    </div>
  )
}
