import { useCallback, useEffect, useRef, useState } from 'react'
import { API_BASE as API } from '../config/serverHost'
import { useReconnectEpoch } from '../connect/reconnect'
import { useWsEvent } from '../hooks/useWs'
import { sessionName, type HistorySession } from '../panels/historyData'
import { formatClock, plural } from '../ui/format'
import type { TrailScope } from './mapModes'

/* The listening trail (Legato v4, #639): where you've been. DESIGN.md,
 * "Legato v4" › The listening trail.
 *
 * A solid ink line, 1.75px, through the tracks played, oldest to newest,
 * each segment's alpha a step from 15% at the oldest to 95% at the newest,
 * and a 1px ink-2 ring 3px out round each node it visits. The playing node
 * keeps its halo as the trail's head. It covers this session, today, or the
 * last seven days, as History's server says them (GET /plays/history,
 * server/src/plays/history.ts): a session is plays less than 30 minutes
 * apart. A play whose node the map isn't drawing is skipped by the line.
 * While the trail shows, the map's own lines draw at 60% (Canvas.tsx). */

export const TRAIL_LINE_WIDTH = 1.75
export const TRAIL_OLDEST_ALPHA = 0.15
export const TRAIL_NEWEST_ALPHA = 0.95
export const TRAIL_RING_OUT = 3
const RING_ALPHA = 0.85
/** The map's lines while the trail shows. */
export const LINES_UNDER_TRAIL = 0.6

/* ---- The data ----------------------------------------------------------------------- */

/** The sessions a scope covers, newest first, kept current as plays land
 *  and as music leaves the library. Null until the first answer, and while
 *  the trail is off. */
export function useTrailSessions(scope: TrailScope | null): HistorySession[] | null {
  const [answer, setAnswer] = useState<{ scope: TrailScope; sessions: HistorySession[] } | null>(null)
  const generation = useRef(0)
  const load = useCallback(() => {
    if (scope == null) return
    const request = ++generation.current
    void fetch(`${API}/plays/history?scope=${scope}`)
      .then((r) => (r.ok ? (r.json() as Promise<{ sessions: HistorySession[] }>) : null))
      .catch(() => null)
      .then((body) => {
        if (request !== generation.current || body == null || !Array.isArray(body.sessions)) return
        setAnswer({ scope, sessions: body.sessions })
      })
  }, [scope])
  const reconnects = useReconnectEpoch()
  useEffect(() => {
    load()
    // An answer for a scope that's gone is dropped.
    const requests = generation
    return () => {
      requests.current++
    }
  }, [load, reconnects])
  useWsEvent(scope == null ? [] : ['plays:recorded', 'trash:changed'], load)
  return scope != null && answer?.scope === scope ? answer.sessions : null
}

/** The tracks the trail runs through, oldest first: every play in the
 * sessions, then the playing track as its head when it isn't the last
 * play already (a play is counted part way through). */
export function trailNodes(sessions: readonly HistorySession[] | null, playingId: number | null): number[] {
  const ids: number[] = []
  if (sessions) {
    for (let s = sessions.length - 1; s >= 0; s--) {
      const plays = sessions[s]!.plays
      for (let p = plays.length - 1; p >= 0; p--) ids.push(plays[p]!.recordingNodeId)
    }
  }
  if (playingId != null && ids[ids.length - 1] !== playingId) ids.push(playingId)
  return ids
}

/** The line's nodes: those the map draws, a track heard twice running
 * kept once, since a segment to itself draws nothing. */
export function trailLine(ids: readonly number[], drawn: (id: number) => boolean): number[] {
  const line: number[] = []
  for (const id of ids) {
    if (!drawn(id) || line[line.length - 1] === id) continue
    line.push(id)
  }
  return line
}

/** Each segment's alpha, oldest first, in equal steps from 15% to 95%. A
 * trail of one segment is all newest. */
export function segmentAlphas(segments: number): number[] {
  if (segments <= 0) return []
  if (segments === 1) return [TRAIL_NEWEST_ALPHA]
  const step = (TRAIL_NEWEST_ALPHA - TRAIL_OLDEST_ALPHA) / (segments - 1)
  return Array.from({ length: segments }, (_, i) => TRAIL_OLDEST_ALPHA + step * i)
}

/** What the trail's pill says: its name, and how many tracks over how
 * long. The count is every play in the scope, drawn or not. */
export function trailSummary(
  scope: TrailScope,
  sessions: readonly HistorySession[] | null,
  now: Date = new Date(),
  locale?: string,
): { name: string; count: string } {
  const plays = sessions?.reduce((n, s) => n + s.plays.length, 0) ?? 0
  const length = sessions?.reduce((ms, s) => ms + s.durationMs, 0) ?? 0
  return { name: trailName(scope, sessions?.[0] ?? null, now, locale), count: `${plural(plays, 'track')} · ${formatClock(length)}` }
}

/** "Tonight’s trail", "Today’s trail", "This week’s trail". A session is
 * named as History names it; one from before yesterday by its date. */
export function trailName(scope: TrailScope, newest: HistorySession | null, now: Date = new Date(), locale?: string): string {
  if (scope === 'today') return 'Today’s trail'
  if (scope === 'week') return 'This week’s trail'
  if (newest == null) return 'This session’s trail'
  const name = sessionName(newest.startedAt, now, locale)
  return /^(Tonight|This |Yesterday )/.test(name) ? `${name}’s trail` : `The trail of ${name}`
}

/* ---- Drawing ----------------------------------------------------------------------------- */

export type TrailPoint = { x: number; y: number; radius: number }

/** Segments sharing an alpha (to the 1/200th) go in one stroke, so a week
 * of plays costs a few hundred strokes a frame rather than thousands.
 * Segments wholly off the screen are left out. */
export function drawTrailLine(
  ctx: CanvasRenderingContext2D,
  points: readonly TrailPoint[],
  ink: string,
  view: { width: number; height: number },
): void {
  if (points.length < 2) return
  const alphas = segmentAlphas(points.length - 1)
  const groups = new Map<number, number[]>()
  const margin = 4
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i]!
    const b = points[i + 1]!
    if (Math.max(a.x, b.x) < -margin || Math.min(a.x, b.x) > view.width + margin) continue
    if (Math.max(a.y, b.y) < -margin || Math.min(a.y, b.y) > view.height + margin) continue
    const alpha = Math.round(alphas[i]! * 200) / 200
    let group = groups.get(alpha)
    if (!group) groups.set(alpha, (group = []))
    group.push(i)
  }
  ctx.save()
  ctx.strokeStyle = ink
  ctx.lineWidth = TRAIL_LINE_WIDTH
  ctx.lineCap = 'round'
  for (const [alpha, segments] of groups) {
    ctx.globalAlpha = alpha
    ctx.beginPath()
    for (const i of segments) {
      ctx.moveTo(points[i]!.x, points[i]!.y)
      ctx.lineTo(points[i + 1]!.x, points[i + 1]!.y)
    }
    ctx.stroke()
  }
  ctx.restore()
}

/** A ring round every node the trail visits, but the playing one. */
export function drawTrailRings(ctx: CanvasRenderingContext2D, points: readonly TrailPoint[], ink2: string): void {
  if (points.length === 0) return
  ctx.save()
  ctx.globalAlpha = RING_ALPHA
  ctx.strokeStyle = ink2
  ctx.lineWidth = 1
  ctx.beginPath()
  for (const p of points) {
    const r = p.radius + TRAIL_RING_OUT
    ctx.moveTo(p.x + r, p.y)
    ctx.arc(p.x, p.y, r, 0, Math.PI * 2)
  }
  ctx.stroke()
  ctx.restore()
}
