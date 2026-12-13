import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Button } from '../ui/Button'
import { CoverArt } from '../ui/CoverArt'
import { Tabs } from '../ui/Tabs'
import { TouchLayoutContext } from '../ui/touchLayout'
import { useMenu } from '../ui/useMenu'
import { formatCount, NO_VALUE } from '../ui/format'
import { useMapModes } from '../canvas/mapModes'
import { EmptyHistory } from '../panels/HistoryPanel'
import { MusicMenu } from '../panels/MusicMenu'
import {
  formatPlayTime,
  lowerName,
  replayOrder,
  sessionName,
  sessionSummary,
  TOP_RANGES,
  useHistory,
  useTopPlays,
  type HistorySession,
  type TopRange,
} from '../panels/historyData'
import type { usePlayback } from '../playback/usePlayback'
import { PageScroller } from './PhonePage'
import { heldTarget, holdAttributes, useTrackHold, type HoldTarget } from './trackHold'

/* History on the phone (Legato v4, #644; PhoneHistory), from You: what
 * the desktop's History panel shows (#642, HistoryPanel.tsx), from the same
 * data (historyData.ts), at the touch sizes. "History" in text-display, an
 * xl segmented control (recent, most played), then:
 *
 *   - recent: the newest session as a card, its name at 17/500 over the
 *     mono summary, with a primary "replay" and a secondary "trail on the
 *     map", which shows this session's trail (#639's listening trail, the
 *     device's, as the desktop's switch on the same card does) and switches
 *     to the map tab to see it; then its plays, newest first,
 *     as 52px rows of the time, a 40px cover, the title over the artist and
 *     the track's play count. Older sessions follow under a label each,
 *     paged in as the page scrolls.
 *   - most played (#672): what's on repeat, three plays or more in the
 *     last 30 days, then an xs control (30 days, a year, all time) over the
 *     5 most played artists and albums and the 50 most played tracks,
 *     ranked: Insights' Most played and On repeat, moved here.
 *
 * A tap on a track's or an album's row plays it; a hold opens its menu, the
 * row menu every track and album has, with its details (and a track's
 * album). A tap on an artist opens their page, which leads with play and
 * shuffle: an artist has no row menu to hold for, and the page is the way
 * to them. The playing track's rows sit on wash-2 with the title in the
 * accent. */

type Playback = ReturnType<typeof usePlayback>

type View = 'recent' | 'most'

const VIEWS = [
  { value: 'recent', label: 'recent' },
  { value: 'most', label: 'most played' },
] as const satisfies readonly { value: View; label: string }[]

type HistoryPageProps = {
  playback: Playback
  onOpenNode: (id: number) => void
  /** Shows the map tab, leaving History on its own. */
  onShowMap: () => void
  /** Specs name one, so times read the same on every machine. */
  locale?: string
}

export function HistoryPage({ playback, onOpenNode, onShowMap, locale }: HistoryPageProps) {
  const [view, setView] = useState<View>('recent')
  const { holdRef, menu } = useHistoryHold(playback, onOpenNode)
  return (
    <TouchLayoutContext.Provider value={true}>
      <PageScroller className="px-[16px]">
        <h1 className="text-display text-[var(--color-ink)]">History</h1>
        <Tabs label="History shows" options={VIEWS} value={view} onChange={setView} size="xl" className="mt-[12px] w-full" />
        <div ref={holdRef} className="[-webkit-touch-callout:none]">
          {view === 'recent' ? <Recent playback={playback} onShowMap={onShowMap} locale={locale} /> : <MostPlayed playback={playback} onOpenNode={onOpenNode} />}
        </div>
      </PageScroller>
      {menu}
    </TouchLayoutContext.Provider>
  )
}

/** A held row's menu: play next, add to queue, add to playlist (the shared
 * three, musicActions.tsx), then the track's details and its album. */
function useHistoryHold(playback: Playback, onOpenNode: (id: number) => void) {
  const [held, setHeld] = useState<HoldTarget | null>(null)
  const heldRow = useRef<HTMLElement | null>(null)
  const menu = useMenu({
    onClose: () => {
      heldRow.current?.removeAttribute('data-held')
      setHeld(null)
    },
  })
  const holdRef = useTrackHold((row) => {
    heldRow.current?.removeAttribute('data-held')
    row.setAttribute('data-held', '')
    heldRow.current = row
    setHeld(heldTarget(row))
    menu.openAt(row, { focus: 'menu', returnTo: null })
  })
  const albumId = held?.kind === 'track' ? held.albumId : null
  const node =
    held == null ? null : (
      <MusicMenu
        key={`${held.kind}:${held.id}`}
        menu={menu}
        target={{ kind: held.kind, id: held.id, title: held.title }}
        queueTracks={playback.queueTracks}
        size="sheet"
        placement="bottom"
        align="end"
        extra={[
          { label: 'details', onSelect: () => onOpenNode(held.id) },
          ...(albumId != null ? [{ label: 'go to album', onSelect: () => onOpenNode(albumId) }] : []),
        ]}
      />
    )
  return { holdRef, menu: node }
}

/** The time now, a minute at a time, so "Tonight" turns into "Yesterday
 *  evening" and "since" into "from" while the page is open. */
function useNow(): Date {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60_000)
    return () => clearInterval(timer)
  }, [])
  return now
}

function Recent({ playback, onShowMap, locale }: { playback: Playback; onShowMap: () => void; locale?: string }) {
  const modes = useMapModes()
  const { sessions, more, loadingMore, loadMore } = useHistory()
  const now = useNow()
  if (sessions == null) return null
  if (sessions.length === 0) return <EmptyHistory />
  const [newest, ...older] = sessions as [HistorySession, ...HistorySession[]]
  const name = sessionName(newest.startedAt, now, locale)
  const replay = (session: HistorySession) => void playback.playTracks(replayOrder(session), 0, { kind: 'session', sessionId: session.id })
  return (
    <>
      <div className="mt-[14px] rounded-[16px] border border-[var(--color-line)] bg-[var(--color-solid)] p-[14px]">
        <div className="flex flex-col gap-[2px]">
          <h2 className="truncate text-[17px] leading-[22px] font-medium text-[var(--color-ink)]">{name}</h2>
          <span className="mono text-[length:var(--text-mono)] text-[var(--color-ink-2)]">
            {sessionSummary(newest, { when: true, now, locale })}
          </span>
        </div>
        <div className="mt-[12px] flex items-center gap-[8px]">
          <Button
            variant="primary"
            size="sheet"
            icon="play"
            onClick={() => replay(newest)}
            disabled={playback.queueBusy}
            aria-label={`Replay ${lowerName(name)}`}
          >
            replay
          </Button>
          <Button
            variant="secondary"
            size="sheet"
            icon="history"
            onClick={() => {
              modes.setMode({ ...modes.mode, trail: 'session' })
              onShowMap()
            }}
            aria-label={`Show ${lowerName(name)}’s trail on the map`}
          >
            trail on the map
          </Button>
        </div>
      </div>
      <PlayRows session={newest} playback={playback} locale={locale} className="mt-[8px]" />
      {older.map((session) => (
        <section key={session.id} aria-label={sessionName(session.startedAt, now, locale)}>
          <div className="flex items-center justify-between gap-[8px] pt-[16px] pb-[4px]">
            <h3 className="min-w-0 truncate text-label text-[var(--color-ink-2)]">{lowerName(sessionName(session.startedAt, now, locale))}</h3>
            <span className="mono shrink-0 text-[length:var(--text-mono)] text-[var(--color-ink-2)]">{sessionSummary(session)}</span>
          </div>
          <PlayRows session={session} playback={playback} locale={locale} />
        </section>
      ))}
      {more && <MoreSentinel onVisible={loadMore} busy={loadingMore} />}
    </>
  )
}

function PlayRows({ session, playback, locale, className = '' }: { session: HistorySession; playback: Playback; locale?: string; className?: string }) {
  return (
    <ul className={`-mx-[8px] flex flex-col ${className}`}>
      {session.plays.map((play) => (
        <PlayedRow
          key={play.id}
          id={play.recordingNodeId}
          albumId={play.releaseNodeId}
          title={play.title}
          artist={play.artistTitle}
          lead={
            <span className="mono w-[34px] shrink-0 text-[length:var(--text-mono)] whitespace-nowrap text-[var(--color-ink-3)]">
              {formatPlayTime(play.startedAt, locale)}
            </span>
          }
          count={play.playCount}
          playback={playback}
        />
      ))}
    </ul>
  )
}

/** Fetches the next page once the end of the list scrolls near. */
function MoreSentinel({ onVisible, busy }: { onVisible: () => void; busy: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  const latest = useRef(onVisible)
  latest.current = onVisible
  const observable = typeof IntersectionObserver !== 'undefined'
  useEffect(() => {
    const el = ref.current
    if (!el || !observable) return
    const observer = new IntersectionObserver((entries) => entries.some((entry) => entry.isIntersecting) && latest.current(), {
      rootMargin: '0px 0px 400px 0px',
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [observable])
  return (
    <div ref={ref} className="flex h-[52px] items-center justify-center">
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
    <div className="flex items-center justify-between gap-[8px] pt-[16px] pb-[4px]">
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
  return (
    <>
      {/* On repeat has a window of its own, whatever the range below. */}
      {top != null && top.onRepeat.length > 0 && (
        <section aria-label="On repeat">
          <ListHead label="on repeat" aside="last 30 days" />
          <ul className="-mx-[8px] flex flex-col">
            {top.onRepeat.map((track) => (
              <PlayedRow
                key={track.recordingNodeId}
                id={track.recordingNodeId}
                albumId={track.releaseNodeId}
                title={track.title}
                artist={track.artistTitle}
                count={track.playCount}
                countTone="ink-2"
                playback={playback}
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
                      kind="artist"
                      id={artist.nodeId}
                      albumId={null}
                      title={artist.title}
                      lead={<Rank n={i + 1} />}
                      count={artist.playCount}
                      countTone="ink-2"
                      onTap={() => onOpenNode(artist.nodeId)}
                      playback={playback}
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
                      kind="album"
                      id={album.nodeId}
                      albumId={null}
                      title={album.title}
                      artist={album.artistTitle}
                      lead={<Rank n={i + 1} />}
                      count={album.playCount}
                      countTone="ink-2"
                      onTap={() => void playback.playAlbum(album.nodeId)}
                      playback={playback}
                    />
                  ))}
                </ol>
              </section>
            )}
            <section aria-label="Tracks">
              <ListHead label="tracks" />
              <ol className="-mx-[8px] flex flex-col">
                {top.tracks.map((track, i) => (
                  <PlayedRow
                    key={track.recordingNodeId}
                    id={track.recordingNodeId}
                    albumId={track.releaseNodeId}
                    title={track.title}
                    artist={track.artistTitle}
                    lead={<Rank n={i + 1} />}
                    count={track.playCount}
                    countTone="ink-2"
                    playback={playback}
                  />
                ))}
              </ol>
            </section>
          </>
        ))}
    </>
  )
}

/* A played track, 52px: what leads it (the time or the rank), a 40px
 * cover, the title over the artist, and its plays. A tap plays it; a hold
 * opens its menu (useHistoryHold). Most played's albums are the same row,
 * playing the album and holding for its menu, and its artists too, round
 * and named alone, a tap opening their page (#672). */
function PlayedRow({
  kind = 'track',
  id,
  albumId,
  title,
  artist,
  lead,
  count,
  countTone = 'ink-3',
  onTap,
  playback,
}: {
  kind?: 'track' | 'album' | 'artist'
  id: number
  albumId: number | null
  title: string
  artist?: string | null
  lead?: ReactNode
  count: number
  countTone?: 'ink-2' | 'ink-3'
  /** What a tap does, when it isn't playing the track. */
  onTap?: () => void
  playback: Playback
}) {
  const playing = kind === 'track' && playback.status.currentRecordingNodeId === id
  const hold = kind === 'artist' ? {} : holdAttributes(kind === 'album' ? { kind, id, title } : { kind, id, albumId, title })
  return (
    <li
      {...hold}
      className={`rounded-[var(--radius-control)] data-[held]:bg-[var(--color-wash-2)] ${playing ? 'bg-[var(--color-wash-2)]' : ''}`}
    >
      <button
        type="button"
        onClick={onTap ?? (() => void playback.playNode(id, title))}
        disabled={kind !== 'artist' && playback.queueBusy}
        aria-label={kind === 'artist' ? `Open ${title}` : `Play ${title}`}
        className="flex min-h-[52px] w-full items-center gap-[12px] px-[8px] text-left"
      >
        {lead}
        <CoverArt nodeId={id} size="thumb" radius={kind === 'artist' ? 'round' : 'sm'} className="size-[40px] shrink-0" />
        <span className="flex min-w-0 flex-1 flex-col">
          <span
            className={`truncate text-[16px] leading-[22px] ${playing ? 'font-medium text-[var(--color-accent)]' : 'text-[var(--color-ink)]'}`}
          >
            {title}
          </span>
          {kind !== 'artist' && <span className="truncate text-secondary text-[var(--color-ink-2)]">{artist ?? NO_VALUE}</span>}
        </span>
        <span className={`mono shrink-0 text-[length:var(--text-mono)] ${countTone === 'ink-2' ? 'text-[var(--color-ink-2)]' : 'text-[var(--color-ink-3)]'}`}>
          {count > 0 ? formatCount(count) : ''}
        </span>
      </button>
    </li>
  )
}
