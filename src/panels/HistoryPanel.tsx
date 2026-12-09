import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react'
import { Button } from '../ui/Button'
import { CoverArt } from '../ui/CoverArt'
import { Icon } from '../ui/Icon'
import { IconButton } from '../ui/IconButton'
import { MoreButton, WithMenu } from '../ui/Menu'
import { Switch } from '../ui/Switch'
import { Tabs } from '../ui/Tabs'
import { useMapModes } from '../canvas/mapModes'
import { formatCount, NO_VALUE } from '../ui/format'
import { PanelHeader } from '../shell/SidePanel'
import type { usePlayback } from '../playback/usePlayback'
import { MusicMenu } from './MusicMenu'
import {
  formatPlayTime,
  lowerName,
  replayOrder,
  sessionName,
  sessionSummary,
  TOP_RANGES,
  useHistory,
  useTopTracks,
  type HistorySession,
  type TopRange,
} from './historyData'

/* History (#642): what you've listened to, in the left panel. "recent" is
 * your sessions, newest first: the newest as a card with its name, its
 * length and replay, then its plays; older ones under a label each, paged
 * in as the list scrolls. "most played" ranks tracks over 30 days, a year
 * or all time. A row plays its track, its title opens the track's details,
 * and its menu is a track row's own (MusicMenu). DESIGN.md, "Legato v4" ›
 * History and play counts. */

type Playback = ReturnType<typeof usePlayback>

type View = 'recent' | 'most'

const VIEWS = [
  { value: 'recent', label: 'recent' },
  { value: 'most', label: 'most played' },
] as const satisfies readonly { value: View; label: string }[]

type HistoryPanelProps = {
  playback: Playback
  /** Opens a track's details. */
  onOpenNode: (id: number) => void
  onClose: () => void
  /** The locale times and dates are written in; the device's unless given.
   *  Specs name one, so they read the same on every machine. */
  locale?: string
}

export function HistoryPanel({ playback, onOpenNode, onClose, locale }: HistoryPanelProps) {
  const [view, setView] = useState<View>('recent')
  return (
    <div className="flex flex-col">
      <PanelHeader title="History" actions={<IconButton icon="panel-left-collapse" label="Close the panel" onClick={onClose} />} />
      <Tabs label="History shows" options={VIEWS} value={view} onChange={setView} size="sm" className="mt-[12px] self-start" />
      {view === 'recent' ? (
        <Recent playback={playback} onOpenNode={onOpenNode} locale={locale} />
      ) : (
        <MostPlayed playback={playback} onOpenNode={onOpenNode} />
      )}
    </div>
  )
}

/** The time now, a minute at a time, so "Tonight" turns into "Yesterday
 *  evening" and "since" into "from" while the panel is open. */
function useNow(): Date {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60_000)
    return () => clearInterval(timer)
  }, [])
  return now
}

function Recent({ playback, onOpenNode, locale }: { playback: Playback; onOpenNode: (id: number) => void; locale?: string }) {
  const { sessions, more, loadingMore, loadMore } = useHistory()
  const now = useNow()
  // The listening trail (#639): the map toolbar's T, the same state.
  const modes = useMapModes()
  if (sessions == null) return null
  if (sessions.length === 0) return <EmptyHistory />
  const [newest, ...older] = sessions as [HistorySession, ...HistorySession[]]
  const name = sessionName(newest.startedAt, now, locale)
  const replay = (session: HistorySession) => void playback.playTracks(replayOrder(session), 0, { kind: 'session', sessionId: session.id })

  return (
    <>
      <div className="mt-[14px] flex flex-col rounded-[var(--radius-card)] bg-[var(--color-wash)] p-[12px]">
        <div className="flex items-center justify-between gap-[8px]">
          <h3 className="min-w-0 truncate text-heading text-[var(--color-ink)]">{name}</h3>
          <Button
            variant="secondary"
            size="sm"
            icon="play"
            onClick={() => replay(newest)}
            disabled={playback.queueBusy}
            aria-label={`Replay ${lowerName(name)}`}
          >
            replay
          </Button>
        </div>
        <span className="mono text-[length:var(--text-mono)] text-[var(--color-ink-2)]">
          <Summary text={sessionSummary(newest, { when: true, now, locale })} />
        </span>
        {/* The listening trail (#639) owns this switch's state: on shows
         * this session's trail, as the map toolbar's T does. */}
        <div className="mt-[10px] flex items-center justify-between gap-[8px]">
          <span className="min-w-0 text-[length:var(--text-secondary)] leading-[18px] text-[var(--color-ink)]">show its trail on the map</span>
          <Switch
            checked={modes.mode.trail != null}
            onChange={(on) => modes.setMode({ ...modes.mode, trail: on ? 'session' : null })}
            accessibilityLabel={`Show ${lowerName(name)}’s trail on the map`}
          />
        </div>
      </div>
      <PlayRows session={newest} playback={playback} onOpenNode={onOpenNode} locale={locale} className="mt-[8px]" />
      {older.map((session) => (
        <section key={session.id} aria-label={sessionName(session.startedAt, now, locale)}>
          <div className="flex items-center justify-between gap-[8px] pt-[14px] pb-[6px]">
            <h3 className="min-w-0 truncate text-label text-[var(--color-ink-2)]">
              {lowerName(sessionName(session.startedAt, now, locale))}
            </h3>
            <span className="mono shrink-0 text-[length:var(--text-mono)] text-[var(--color-ink-2)]">
              <Summary text={sessionSummary(session)} />
            </span>
          </div>
          <PlayRows session={session} playback={playback} onOpenNode={onOpenNode} locale={locale} />
        </section>
      ))}
      {more && <MoreSentinel onVisible={loadMore} busy={loadingMore} />}
    </>
  )
}

/** A session's summary, wrapping only between its parts, so a narrow
 *  panel never leaves "pm" on a line of its own. */
function Summary({ text }: { text: string }) {
  return text.split(' · ').map((part, i) => (
    <Fragment key={i}>
      {i > 0 && ' · '}
      <span className="whitespace-nowrap">{part}</span>
    </Fragment>
  ))
}

function PlayRows({
  session,
  playback,
  onOpenNode,
  locale,
  className = '',
}: {
  session: HistorySession
  playback: Playback
  onOpenNode: (id: number) => void
  locale?: string
  className?: string
}) {
  return (
    <ul className={`-mx-[8px] flex flex-col ${className}`}>
      {session.plays.map((play) => (
        <TrackRow
          key={play.id}
          id={play.recordingNodeId}
          title={play.title}
          artist={play.artistTitle}
          lead={
            <span className="mono w-[34px] shrink-0 text-[length:var(--text-mono)] whitespace-nowrap text-[var(--color-ink-3)]">
              {formatPlayTime(play.startedAt, locale)}
            </span>
          }
          count={play.playCount}
          playback={playback}
          onOpenNode={onOpenNode}
        />
      ))}
    </ul>
  )
}

/** Fetches the next page once the end of the list scrolls into view. */
function MoreSentinel({ onVisible, busy }: { onVisible: () => void; busy: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  const latest = useRef(onVisible)
  latest.current = onVisible
  const observable = typeof IntersectionObserver !== 'undefined'
  useEffect(() => {
    const el = ref.current
    if (!el || !observable) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) latest.current()
      },
      { rootMargin: '0px 0px 400px 0px' },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [observable])
  return (
    <div ref={ref} className="flex h-[44px] items-center justify-center">
      {!observable && (
        <Button onClick={onVisible} disabled={busy}>
          older
        </Button>
      )}
    </div>
  )
}

function MostPlayed({ playback, onOpenNode }: { playback: Playback; onOpenNode: (id: number) => void }) {
  const [range, setRange] = useState<TopRange>('30d')
  const tracks = useTopTracks(range)
  return (
    <>
      <Tabs label="Most played over" options={TOP_RANGES} value={range} onChange={setRange} size="xs" className="mt-[14px] self-start" />
      {tracks != null &&
        (tracks.length === 0 ? (
          range === 'all' ? (
            <EmptyHistory />
          ) : (
            <p className="mt-[24px] text-center text-[length:var(--text-secondary)] text-[var(--color-ink-2)]">
              Nothing played in the last {range === '30d' ? '30 days' : 'year'}.
            </p>
          )
        ) : (
          <ol className="-mx-[8px] mt-[8px] flex flex-col">
            {tracks.map((track, i) => (
              <TrackRow
                key={track.recordingNodeId}
                id={track.recordingNodeId}
                title={track.title}
                artist={track.artistTitle}
                lead={
                  <span className="mono w-[22px] shrink-0 text-right text-[length:var(--text-mono)] text-[var(--color-ink-3)]">
                    {i + 1}
                  </span>
                }
                count={track.playCount}
                countTone="ink-2"
                playback={playback}
                onOpenNode={onOpenNode}
              />
            ))}
          </ol>
        ))}
    </>
  )
}

/** "Nothing played yet". No illustration: History is a list, and an empty
 * one only needs to say what will fill it. */
export function EmptyHistory() {
  return (
    <div className="flex flex-col items-center gap-[10px] px-[12px] pt-[48px] text-center">
      <span className="text-heading text-[var(--color-ink)]">Nothing played yet</span>
      <span className="text-[length:var(--text-secondary)] leading-[18px] [text-wrap:pretty] text-[var(--color-ink-2)]">
        Tracks you play collect here, with how often.
      </span>
    </div>
  )
}

const COUNT_TONE = { 'ink-2': 'text-[var(--color-ink-2)]', 'ink-3': 'text-[var(--color-ink-3)]' } as const

/* A played track, 44px: what leads it (the time, a rank, or nothing), a
 * 32px cover, the title over the artist, and its plays. The row plays the
 * track; the title, a button of its own above the row's, opens its
 * details. Hovering swaps the count for the more button, as a playlist's
 * rows swap their duration (#447). The playing track's row is on wash-2
 * with its title in the accent. Collections' "recently played" draws these
 * too. */
export function TrackRow({
  id,
  title,
  artist,
  lead,
  count,
  countTone = 'ink-3',
  playback,
  onOpenNode,
}: {
  id: number
  title: string
  artist: string | null
  lead?: ReactNode
  count: number
  countTone?: keyof typeof COUNT_TONE
  playback: Playback
  onOpenNode: (id: number) => void
}) {
  const playing = playback.status.currentRecordingNodeId === id
  return (
    <WithMenu>
      {(menu) => (
        <li
          {...menu.rowProps}
          className={`group relative flex min-h-[44px] items-center gap-[10px] rounded-[var(--radius-control)] px-[8px] transition-colors duration-[var(--motion-fast)] ${
            playing ? 'bg-[var(--color-wash-2)]' : 'hover:bg-[var(--color-wash)]'
          }`}
        >
          <button
            type="button"
            aria-label={`Play ${title}`}
            onClick={() => void playback.playNode(id, title)}
            disabled={playback.queueBusy}
            className="absolute inset-0 rounded-[inherit]"
          />
          {lead}
          <CoverArt nodeId={id} size="thumb" radius="sm" className="pointer-events-none relative size-[32px]" />
          <span className="pointer-events-none relative flex min-w-0 flex-1 flex-col">
            <button
              type="button"
              onClick={() => onOpenNode(id)}
              title={title}
              className={`pointer-events-auto max-w-full self-start truncate text-left text-[length:var(--text-body)] leading-[20px] hover:underline ${
                playing ? 'font-medium text-[var(--color-accent)]' : 'text-[var(--color-ink)]'
              }`}
            >
              {title}
            </button>
            <span className="truncate text-small text-[var(--color-ink-2)]">{artist ?? NO_VALUE}</span>
          </span>
          <span
            className={`mono relative shrink-0 text-[length:var(--text-mono)] ${COUNT_TONE[countTone]} ${
              menu.open ? 'hidden' : 'group-focus-within:hidden group-hover:hidden'
            }`}
          >
            {count > 0 ? formatCount(count) : ''}
          </span>
          <span className={`relative items-center ${menu.open ? 'flex' : 'hidden group-focus-within:flex group-hover:flex'}`}>
            <MoreButton menu={menu} />
          </span>
          <MusicMenu menu={menu} target={{ kind: 'track', id, title }} queueTracks={playback.queueTracks} />
        </li>
      )}
    </WithMenu>
  )
}

/** A small text link with a trailing chevron: "history ›". */
export function ChevronLink({ children, onClick }: { children: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex items-center gap-[4px] text-[length:var(--text-secondary)] leading-[18px] font-medium whitespace-nowrap text-[var(--color-ink-2)] transition-colors duration-[var(--motion-fast)] hover:text-[var(--color-ink)]"
    >
      {children}
      <Icon name="chevron-right" size={16} />
    </button>
  )
}
