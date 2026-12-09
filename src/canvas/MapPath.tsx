import { Fragment, useMemo, useState, type ReactNode } from 'react'
import type { Path, Ref } from '../panels/insightsData'
import type { usePlayback } from '../playback/usePlayback'
import { Button } from '../ui/Button'
import { Icon } from '../ui/Icon'
import { IconButton } from '../ui/IconButton'
import { Tabs } from '../ui/Tabs'
import { Tooltip } from '../ui/Tooltip'
import { plural } from '../ui/format'
import { setOutwardReach, stopOutward, type OutwardReach, type OutwardStation } from './outward'
import { clearPath, hiddenStops, hiddenWords, pillStops, playPath, type PathShown } from './pathBetween'

/* The map's own two pills (Legato v4, #640), under the capsule with follow
 * along's and the trail's (MapChrome.tsx's MapPills stacks them, 8px
 * apart): play outward's, and the path between two's. DESIGN.md, "Legato
 * v4" › Play outward, Path between two. */

/* The glass pill MapChrome's pills are: 44px, full radius. */
const PILL =
  'glass pointer-events-auto flex min-h-[44px] max-w-full items-center rounded-full py-[6px] pr-[8px] pl-[14px] whitespace-nowrap'
const WORDS = 'text-[length:var(--text-secondary)] leading-[18px]'

const REACH_OPTIONS = [
  { value: 'album', label: 'album' },
  { value: 'artist', label: 'artist' },
  { value: 'links', label: 'their links' },
  { value: 'everything', label: 'everything' },
] as const satisfies readonly { value: OutwardReach; label: string }[]

/** `pulse` in the accent, "Playing outward from Highway 61 Revisited",
 * "reach" and its four, and a close that stops topping up (the queue
 * stays). */
export function OutwardPill({ station, narrow }: { station: OutwardStation; narrow: boolean }) {
  return (
    <div role="group" aria-label="Playing outward" className={`${PILL} gap-[10px]`}>
      <span className="flex shrink-0 text-[var(--color-accent)]">
        <Icon name="pulse" size={20} />
      </span>
      <span className={`truncate ${WORDS} text-[var(--color-ink)]`}>
        Playing outward from <span className="font-medium">{station.name}</span>
      </span>
      {!narrow && (
        <span className="shrink-0 text-[12px] leading-[16px] font-medium tracking-[0.02em] text-[var(--color-ink-2)]">reach</span>
      )}
      <Tabs
        label="How far outward"
        options={REACH_OPTIONS}
        value={station.reach}
        onChange={(reach) => void setOutwardReach(reach)}
        size="xs"
        className="shrink-0"
      />
      <IconButton icon="cancel" label="Stop playing outward" size={28} onClick={stopOutward} />
    </div>
  )
}

type PathPillProps = {
  shown: PathShown
  /** A node's name, from the graph, for the ends while the path loads. */
  titleOf: (id: number) => string
  /** Whether the map draws a node: a path through one it doesn't is no
   * path on the map. */
  drawn: (id: number) => boolean
  /** The room the pill has: the free space less 48. */
  room: number
  playback: Pick<ReturnType<typeof usePlayback>, 'playTracks' | 'queueBusy'>
}

/** `branch` in the accent, the stops in order (the ends in 13/500 ink,
 * the ones between in ink-2, 12px chevrons between them), "N links", "play
 * the path" and a close. Too wide for the room, the stops between collapse
 * to "… N more …", and the pill's tooltip lists them all. */
export function PathPill({ shown, titleOf, drawn, room, playback }: PathPillProps) {
  const [playing, setPlaying] = useState(false)
  const from = shown.status === 'ready' ? shown.path.nodes[0]!.title : titleOf(shown.from)
  const to = shown.status === 'ready' ? shown.path.nodes[shown.path.nodes.length - 1]!.title : titleOf(shown.to)
  const close = <IconButton icon="cancel" label="Clear the path" shortcut="esc" size={28} onClick={clearPath} />
  const glyph = (
    <span className="flex shrink-0 text-[var(--color-accent)]">
      <Icon name="branch" size={20} />
    </span>
  )

  if (shown.status !== 'ready' || shown.path.nodes.some((n) => !drawn(n.id))) {
    const hidden = shown.status === 'ready' ? hiddenStops(shown.path, drawn) : []
    const words =
      shown.status === 'loading'
        ? `Finding the way from ${from} to ${to}`
        : shown.status === 'failed'
          ? `Couldn't find the way from ${from} to ${to}`
          : `No path between ${from} and ${to}`
    return (
      <div role="status" aria-label="Path between two" className={`${PILL} gap-[10px]`}>
        {glyph}
        <span className="flex min-w-0 flex-col">
          <span className={`truncate ${WORDS} text-[var(--color-ink)]`}>{words}</span>
          {hidden.length > 0 && <span className="truncate text-small text-[var(--color-ink-2)]">{hiddenWords(hidden)}</span>}
        </span>
        {close}
      </div>
    )
  }

  const { path } = shown
  return (
    <ReadyPath path={path} room={room} glyph={glyph} close={close}>
      <Button
        variant="primary"
        size="sm"
        icon="play"
        disabled={playback.queueBusy || playing}
        onClick={() => {
          setPlaying(true)
          void playPath(path, playback).finally(() => setPlaying(false))
        }}
      >
        play the path
      </Button>
    </ReadyPath>
  )
}

/* Rubik at the pill's 13px, measured once per font, for the collapse. */
let measurer: CanvasRenderingContext2D | null = null
function textWidth(text: string, weight: 400 | 500): number {
  measurer ??= typeof document !== 'undefined' ? document.createElement('canvas').getContext('2d') : null
  if (!measurer) return text.length * 7
  measurer.font = `${weight} 13px 'Rubik Variable', Rubik, system-ui, sans-serif`
  return measurer.measureText(text).width
}

/* The pill's parts that aren't stops: its padding, the glyph, "N links",
 * "play the path" and the close, with the gaps between them. */
const PILL_FIXED = 14 + 20 + 6 + 12 + 6 + 128 + 6 + 28 + 8
const CHEVRON = 6 + 12 + 6

function ReadyPath({
  path,
  room,
  glyph,
  close,
  children,
}: {
  path: Path
  room: number
  glyph: ReactNode
  close: ReactNode
  children: ReactNode
}) {
  const links = plural(path.links.length, 'link')
  const stops = useMemo(() => {
    const fixed = PILL_FIXED + links.length * 7.3
    const width = (list: readonly (Ref | { more: number })[]) =>
      list.reduce(
        (sum, stop, i) =>
          sum +
          (i > 0 ? CHEVRON : 0) +
          ('more' in stop ? textWidth(`… ${stop.more} more …`, 400) : textWidth(stop.title, i === 0 || i === list.length - 1 ? 500 : 400)),
        fixed,
      )
    return pillStops(path.nodes, (list) => width(list) <= room)
  }, [path, room, links])
  const collapsed = stops.length < path.nodes.length
  const pill = (
    <div role="group" aria-label="Path between two" className={`${PILL} gap-[6px]`}>
      {glyph}
      <ol aria-label="The stops" className="flex min-w-0 items-center gap-[6px]">
        {stops.map((stop, i) => (
          <Fragment key={'more' in stop ? 'more' : `${stop.id}:${i}`}>
            {i > 0 && (
              <li aria-hidden="true" className="flex shrink-0 text-[var(--color-ink-3)]">
                <Icon name="chevron-right" size={12} />
              </li>
            )}
            <li
              className={`min-w-0 truncate ${WORDS} ${
                'more' in stop
                  ? 'text-[var(--color-ink-2)]'
                  : i === 0 || i === stops.length - 1
                    ? 'font-medium text-[var(--color-ink)]'
                    : 'text-[var(--color-ink-2)]'
              }`}
            >
              {'more' in stop ? `… ${stop.more} more …` : stop.title}
            </li>
          </Fragment>
        ))}
      </ol>
      <span className="mono mx-[6px] shrink-0 text-[length:var(--text-mono)] text-[var(--color-ink-2)]">{links}</span>
      {children}
      {close}
    </div>
  )
  return collapsed ? <Tooltip label={path.nodes.map((n) => n.title).join(' › ')}>{pill}</Tooltip> : pill
}
