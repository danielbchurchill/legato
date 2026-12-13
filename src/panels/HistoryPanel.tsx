import { Fragment, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { Button } from '../ui/Button'
import { CoverArt } from '../ui/CoverArt'
import { Icon } from '../ui/Icon'
import { IconButton } from '../ui/IconButton'
import { MoreButton, WithMenu } from '../ui/Menu'
import { Switch } from '../ui/Switch'
import { Tabs } from '../ui/Tabs'
import { useMapModes } from '../canvas/mapModes'
import { GraphDataContext } from '../canvas/graphContext'
import { formatCount, NO_VALUE } from '../ui/format'
import { PanelHeader } from '../shell/SidePanel'
import type { usePlayback } from '../playback/usePlayback'
import { MusicMenu } from './MusicMenu'
import {
  formatPlayTime,
  lowerName,
  playArtist,
  replayOrder,
  sessionName,
  sessionSummary,
  TOP_RANGES,
  useHistory,
  useTopPlays,
  type HistorySession,
  type TopRange,
} from './historyData'

/* History (#642): what you've listened to, in the left panel. "recent" is
 * your sessions, newest first: the newest as a card with its name, its
 * length and replay, then its plays; older ones under a label each, paged
 * in as the list scrolls. "most played" leads with what's on repeat (three
 * plays or more in the last 30 days), then ranks artists, albums and tracks
 * over 30 days, a year or all time (#672: Insights' Most played and On
 * repeat, moved here). A row plays what it is, its title opens its details,
 * and a track's or an album's menu is its row menu (MusicMenu). DESIGN.md,
 * "Legato v4" › History and play counts. */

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

/** A list's lowercase label, with what it covers at the right. */
function ListHead({ label, aside }: { label: string; aside?: string }) {
  return (
    <div className="flex items-center justify-between gap-[8px] pt-[14px] pb-[6px]">
      <h3 className="min-w-0 truncate text-label text-[var(--color-ink-2)]">{label}</h3>
      {aside && <span className="mono shrink-0 text-[length:var(--text-mono)] text-[var(--color-ink-2)]">{aside}</span>}
    </div>
  )
}

function Rank({ n }: { n: number }) {
  return <span className="mono w-[22px] shrink-0 text-right text-[length:var(--text-mono)] text-[var(--color-ink-3)]">{n}</span>
}

function MostPlayed({ playback, onOpenNode }: { playback: Playback; onOpenNode: (id: number) => void }) {
  const [range, setRange] = useState<TopRange>('30d')
  const top = useTopPlays(range)
  // An artist's tracks are named by id; the map knows their titles.
  const graph = useContext(GraphDataContext)
  const titleOf = (id: number) => graph?.byId.get(id)?.title ?? ''
  return (
    <>
      {/* On repeat has a window of its own, whatever the range below. */}
      {top != null && top.onRepeat.length > 0 && (
        <section aria-label="On repeat">
          <ListHead label="on repeat" aside="last 30 days" />
          <ul className="-mx-[8px] flex flex-col">
            {top.onRepeat.map((track) => (
              <TrackRow
                key={track.recordingNodeId}
                id={track.recordingNodeId}
                title={track.title}
                artist={track.artistTitle}
                count={track.playCount}
                countTone="ink-2"
                playback={playback}
                onOpenNode={onOpenNode}
              />
            ))}
          </ul>
        </section>
      )}
      <Tabs label="Most played over" options={TOP_RANGES} value={range} onChange={setRange} size="xs" className="mt-[14px] self-start" />
      {top != null &&
        (top.tracks.length === 0 ? (
          range === 'all' ? (
            <EmptyHistory />
          ) : (
            <p className="mt-[24px] text-center text-[length:var(--text-secondary)] text-[var(--color-ink-2)]">
              Nothing played in the last {range === '30d' ? '30 days' : 'year'}.
            </p>
          )
        ) : (
          <>
            {top.artists.length > 0 && (
              <section aria-label="Artists">
                <ListHead label="artists" />
                <ol className="-mx-[8px] flex flex-col">
                  {top.artists.map((artist, i) => (
                    <PlayedRow
                      key={artist.nodeId}
                      target={{ kind: 'artist', id: artist.nodeId, title: artist.title }}
                      lead={<Rank n={i + 1} />}
                      count={artist.playCount}
                      countTone="ink-2"
                      onPlay={() => void playArtist(playback, { id: artist.nodeId, title: artist.title }, titleOf)}
                      playback={playback}
                      onOpenNode={onOpenNode}
                    />
                  ))}
                </ol>
              </section>
            )}
            {top.albums.length > 0 && (
              <section aria-label="Albums">
                <ListHead label="albums" />
                <ol className="-mx-[8px] flex flex-col">
                  {top.albums.map((album, i) => (
                    <PlayedRow
                      key={album.nodeId}
                      target={{ kind: 'album', id: album.nodeId, title: album.title }}
                      subtitle={album.artistTitle ?? NO_VALUE}
                      lead={<Rank n={i + 1} />}
                      count={album.playCount}
                      countTone="ink-2"
                      onPlay={() => void playback.playAlbum(album.nodeId)}
                      playback={playback}
                      onOpenNode={onOpenNode}
                    />
                  ))}
                </ol>
              </section>
            )}
            <section aria-label="Tracks">
              <ListHead label="tracks" />
              <ol className="-mx-[8px] flex flex-col">
                {top.tracks.map((track, i) => (
                  <TrackRow
                    key={track.recordingNodeId}
                    id={track.recordingNodeId}
                    title={track.title}
                    artist={track.artistTitle}
                    lead={<Rank n={i + 1} />}
                    count={track.playCount}
                    countTone="ink-2"
                    playback={playback}
                    onOpenNode={onOpenNode}
                  />
                ))}
              </ol>
            </section>
          </>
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
  return (
    <PlayedRow
      target={{ kind: 'track', id, title }}
      subtitle={artist ?? NO_VALUE}
      lead={lead}
      count={count}
      countTone={countTone}
      onPlay={() => void playback.playNode(id, title)}
      playback={playback}
      onOpenNode={onOpenNode}
    />
  )
}

/* Any of most played's rows (#672): a track, an album, its cover and its
 * artist under its title, or an artist, round, with their name alone. Each
 * plays what it is and its title opens its details. A track's and an
 * album's more is their row menu; an artist has none, so their count
 * stays. */
function PlayedRow({
  target,
  subtitle,
  lead,
  count,
  countTone = 'ink-3',
  onPlay,
  playback,
  onOpenNode,
}: {
  target: { kind: 'track' | 'album' | 'artist'; id: number; title: string }
  subtitle?: string
  lead?: ReactNode
  count: number
  countTone?: keyof typeof COUNT_TONE
  onPlay: () => void
  playback: Playback
  onOpenNode: (id: number) => void
}) {
  const { kind, id, title } = target
  const playing = kind === 'track' && playback.status.currentRecordingNodeId === id
  const menuTarget = kind === 'artist' ? null : { kind, id, title }
  return (
    <WithMenu>
      {(menu) => (
        <li
          {...(menuTarget ? menu.rowProps : {})}
          className={`group relative flex min-h-[44px] items-center gap-[10px] rounded-[var(--radius-control)] px-[8px] transition-colors duration-[var(--motion-fast)] ${
            playing ? 'bg-[var(--color-wash-2)]' : 'hover:bg-[var(--color-wash)]'
          }`}
        >
          <button
            type="button"
            aria-label={`Play ${title}`}
            onClick={onPlay}
            disabled={playback.queueBusy}
            className="absolute inset-0 rounded-[inherit]"
          />
          {lead}
          <CoverArt
            nodeId={id}
            size="thumb"
            radius={kind === 'artist' ? 'round' : 'sm'}
            className="pointer-events-none relative size-[32px]"
          />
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
            {subtitle != null && <span className="truncate text-small text-[var(--color-ink-2)]">{subtitle}</span>}
          </span>
          <span
            className={`mono relative shrink-0 text-[length:var(--text-mono)] ${COUNT_TONE[countTone]} ${
              !menuTarget ? '' : menu.open ? 'hidden' : 'group-focus-within:hidden group-hover:hidden'
            }`}
          >
            {count > 0 ? formatCount(count) : ''}
          </span>
          {menuTarget && (
            <>
              <span className={`relative items-center ${menu.open ? 'flex' : 'hidden group-focus-within:flex group-hover:flex'}`}>
                <MoreButton menu={menu} />
              </span>
              <MusicMenu menu={menu} target={menuTarget} queueTracks={playback.queueTracks} />
            </>
          )}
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
