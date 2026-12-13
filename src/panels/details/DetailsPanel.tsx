import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Button } from '../../ui/Button'
import { ErrorBoundary, RenderError } from '../../ui/ErrorBoundary'
import { ScrollArea } from '../../ui/ScrollArea'
import { useGraph } from '../../canvas/graphContext'
import { Skeleton } from '../../ui/Skeleton'
import type { DetailsTab as TabName } from '../../shell/panels'
import type { usePlayback } from '../../playback/usePlayback'
import { CoverPicker } from '../CoverPicker'
import { useJsonState, useNodeDetails, type NodeDetailsData, type TracklistEntry } from '../nodeDetailsData'
import { Breadcrumb, type Crumb } from './Breadcrumb'
import { CreditsTab } from './CreditsTab'
import { DetailsHeader } from './DetailsHeader'
import { DetailsTab } from './DetailsTab'
import { resolveTab, tabsFor } from './detailsTabs'
import { LYRICS_FADE, Lyrics } from './LyricsTab'
import { PersonDetails } from './PersonDetails'
import { PersonTracks } from './PersonTracks'
import { PersonWorks } from './PersonWorks'
import { creditedElsewhere, usePersonWorks, type PersonWorksData } from './personWorksData'
import { TracksTab } from './TracksTab'
import { UpNextTab } from './UpNextTab'
import { heroCoverSize, useHeroCollapse } from './heroCollapse'
import { useFadeIn } from './useFadeIn'
import type { DetailsPanelState } from './useDetailsPanel'
import type { Visit } from './useDetailsHistory'

/* The one details panel (Legato v4, #635; DESIGN.md, "One details panel"
 * and "A track and its album"). It shows one node: the playing track, which
 * it follows as playback moves on, or a node it's pinned to. Its header is
 * the same for every node with art; its tabs depend on what the node is.
 *
 * Moving between nodes is one place, not a page each:
 *
 *   - Nothing is torn down to go somewhere. Until the next node has all its
 *     header shows (its summary, credits, a record's tracks, a track's
 *     album), the last one stays up, whole, and then the words fade to the
 *     new ones. A track's cover is its album's, so between an album and its
 *     tracks the image doesn't change or move at all.
 *   - Back and forward walk the panel's own history (useDetailsHistory.ts)
 *     and land on each visit's tab where it was scrolled to. A node seen
 *     this session draws at once from what was last drawn of it, and
 *     catches up quietly.
 *
 * The header holds still and the tab's body scrolls under it, so a long
 * tracklist never takes the cover off screen. The playing track's is the
 * exception (#674): its cover opens at the panel's full width and collapses
 * into the same header as the tab scrolls (heroCollapse.ts), and then holds
 * still like any other. */

type Playback = ReturnType<typeof usePlayback>

type Content = { data: NodeDetailsData; albumTracks: TracklistEntry[] | null; works: PersonWorksData | null }
type Shown = Content & { visit: Visit }

// Nodes drawn this session, kept to draw again at once.
const REMEMBERED = 30

/** What the panel draws: the visit's node once all of it has come, and
 * until then whatever it drew last. */
function useShown(visit: Visit | null, shownId: number | null, playback: Playback): Shown | null {
  const fresh = useNodeDetails(shownId, playback)
  // A track's place on its album: its position in the kind line, and the
  // stepper's neighbours.
  const albumId = fresh?.node.type === 'recording' ? fresh.albumId : null
  const albumTracks = useJsonState<TracklistEntry[]>(albumId != null ? `/nodes/${albumId}/tracklist` : null)
  // A person's works (#637), and an artist's, whose tabs depend on whether
  // they're credited on someone else's record.
  const worksId = fresh != null && (fresh.node.type === 'credit' || fresh.node.type === 'artist') ? fresh.node.id : null
  const works = usePersonWorks(worksId, fresh?.node)
  const remembered = useRef(new Map<number, Content>())
  const last = useRef<Shown | null>(null)

  if (fresh != null && fresh.node.id === shownId && fresh.settled && albumTracks.settled && works.settled) {
    const map = remembered.current
    map.delete(shownId)
    map.set(shownId, { data: fresh, albumTracks: albumTracks.value, works: works.value })
    if (map.size > REMEMBERED) map.delete(map.keys().next().value!)
  }
  const content = shownId != null ? remembered.current.get(shownId) : undefined
  if (visit != null && content != null) last.current = { ...content, visit }
  return last.current
}

/** The body's scroll position, saved into each visit as it's left and put
 * back on the way in. Content that's still arriving (a tracklist) is waited
 * for, for a moment, unless someone scrolls first. Another tab opens at its
 * top, under the playing track's cover as collapsed as it was (`held`). */
function useScrollPlace(
  scrollerRef: { current: HTMLDivElement | null },
  place: { key: number; id: number; tab: TabName; scroll: number; held: number },
  /** Changes when the scroller is another element (the lyrics have their own). */
  scrollerKey: string,
) {
  const previous = useRef<typeof place | null>(null)
  const pending = useRef<{ top: number; until: number } | null>(null)

  const apply = useCallback(() => {
    const el = scrollerRef.current
    const want = pending.current
    if (!el || !want) return
    el.scrollTop = want.top
    if (Math.abs(el.scrollTop - want.top) < 1 || performance.now() > want.until) pending.current = null
  }, [scrollerRef])

  useLayoutEffect(() => {
    const before = previous.current
    previous.current = place
    let top: number
    if (before == null || before.key !== place.key) top = place.scroll
    else if (before.id !== place.id) top = 0
    else if (before.tab !== place.tab) top = place.held
    else return
    pending.current = { top, until: performance.now() + 1500 }
    apply()
  })

  // Whatever arrives late grows the content: try again then.
  useEffect(() => {
    const el = scrollerRef.current
    const content = el?.firstElementChild
    if (!el || !content || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(apply)
    observer.observe(content)
    const stop = () => (pending.current = null)
    el.addEventListener('wheel', stop, { passive: true })
    el.addEventListener('touchstart', stop, { passive: true })
    el.addEventListener('keydown', stop)
    return () => {
      observer.disconnect()
      el.removeEventListener('wheel', stop)
      el.removeEventListener('touchstart', stop)
      el.removeEventListener('keydown', stop)
    }
  }, [scrollerRef, scrollerKey, apply])
}

type DetailsPanelProps = {
  panel: DetailsPanelState
  playback: Playback
  /** 440px and wider: a 120px cover, 20/30 lyrics and a plays column. */
  wide: boolean
  onShuffleLibrary: () => void
  onShowOnMap: (id: number) => void
  /** Opens History in the left panel: a track's "all history". */
  onOpenHistory?: () => void
}

export function DetailsPanel({ panel, playback, wide, onShuffleLibrary, onShowOnMap, onOpenHistory }: DetailsPanelProps) {
  const { history } = panel
  const shown = useShown(history.current, panel.shownId, playback)
  const scrollerRef = useRef<HTMLDivElement | null>(null)

  // Each step away saves where the body was scrolled.
  const { readScroll: readScrollRef } = history
  useEffect(() => {
    readScrollRef.current = () => scrollerRef.current?.scrollTop ?? 0
    return () => {
      readScrollRef.current = null
    }
  }, [readScrollRef])

  if (shown == null) return <PanelSkeleton panel={panel} />
  return (
    <Panel
      shown={shown}
      panel={panel}
      playback={playback}
      wide={wide}
      scrollerRef={scrollerRef}
      onShuffleLibrary={onShuffleLibrary}
      onShowOnMap={onShowOnMap}
      onOpenHistory={onOpenHistory}
    />
  )
}

/** An album names its artist (the graph's subtitle) but has no edge to
 * them, so the crumb and the byline find the artist's node by that name. */
function useWithArtist(data: NodeDetailsData): NodeDetailsData {
  const graph = useGraph()
  const { artistId, artistName } = data
  const found = useMemo(
    () => (artistId == null && artistName ? (graph.nodes.find((n) => n.type === 'artist' && n.title === artistName)?.id ?? null) : null),
    [graph.nodes, artistId, artistName],
  )
  return useMemo(() => (found == null ? data : { ...data, artistId: found }), [data, found])
}

function Panel({
  shown,
  panel,
  playback,
  wide,
  scrollerRef,
  onShuffleLibrary,
  onShowOnMap,
  onOpenHistory,
}: DetailsPanelProps & { shown: Shown; scrollerRef: { current: HTMLDivElement | null } }) {
  const { history } = panel
  const { albumTracks, works, visit } = shown
  const data = useWithArtist(shown.data)
  const { node } = data
  const playingId = playback.status.currentRecordingNodeId
  const playing = playingId != null && node.id === playingId
  const tabs = tabsFor(node.type, playing, works)
  // The visit on screen is the current one, whose tab can change; or, while
  // the next node loads, the one before it, as it was.
  const current = history.current?.key === visit.key ? history.current : visit
  const tab = resolveTab(tabs, current.tab)
  const [coverOpen, setCoverOpen] = useState(false)
  // "edit tags" from the header's more, until the details tab has opened
  // the editor.
  const [editAsked, setEditAsked] = useState(false)

  const scrollerKey = tab === 'lyrics' ? 'lyrics' : 'body'
  const bodyKey = `${visit.key}:${node.id}:${tab}`
  const body = useFadeIn<HTMLDivElement>(bodyKey)
  // The playing track's cover at full width (#674); and, while the panel
  // follows playback, the track before it until the next one has come, so
  // the cover doesn't close and open again between them.
  const hero = node.type === 'recording' && (playing || visit.focus.kind === 'playing')
  const headerRef = useRef<HTMLDivElement>(null)
  const roomRef = useRef<HTMLDivElement>(null)
  const collapsed = useHeroCollapse(
    { header: headerRef, scroller: scrollerRef, room: roomRef, body },
    hero,
    heroCoverSize(wide),
    scrollerKey,
    node.id,
  )
  useScrollPlace(scrollerRef, { key: visit.key, id: node.id, tab, scroll: visit.scroll, held: hero ? collapsed.current : 0 }, scrollerKey)

  const open = (id: number) => history.visit({ kind: 'node', id })
  const crumbs: Crumb[] =
    node.type === 'release'
      ? data.artistName
        ? [{ label: data.artistName, id: data.artistId }]
        : []
      : node.type === 'recording'
        ? [
            ...(data.artistName ? [{ label: data.artistName, id: data.artistId }] : []),
            ...(data.albumName ? [{ label: data.albumName, id: data.albumId }] : []),
          ]
        : []
  // #461: a record's cover, or a track's album's.
  const coverTarget = node.type === 'recording' ? (data.albumId ?? node.id) : node.id

  let content: ReactNode
  switch (tab) {
    case 'next':
      content = <UpNextTab playback={playback} albumTitle={data.albumName} onShuffleLibrary={onShuffleLibrary} />
      break
    case 'lyrics':
      content = (
        <Lyrics
          panel
          wide={wide}
          follow={playing}
          nodeId={node.id}
          positionMs={playing ? playback.status.positionMs : 0}
          scroller={scrollerRef}
        />
      )
      break
    case 'tracks':
    case 'albums':
      // A person's tracks, by album with their roles (#637), and an
      // artist's once they're credited on someone else's record.
      if (tab === 'tracks' && works && (node.type === 'credit' || creditedElsewhere(works))) {
        content = <PersonTracks works={works} playback={playback} onFocusNode={open} />
        break
      }
      content = (
        <TracksTab
          node={node}
          tracklist={data.tracklist}
          playback={playback}
          onFocusNode={open}
          list={tab}
          artistTracks={data.credits.tracks}
          wide={wide}
        />
      )
      break
    case 'credits':
      content = <CreditsTab node={node} people={data.credits.people} reload={data.reload} onFocusNode={open} />
      break
    case 'details':
      if (node.type === 'credit' && works) {
        content = <PersonDetails works={works} />
        break
      }
      content = (
        <DetailsTab
          key={node.id}
          data={data}
          editAsked={editAsked}
          onEditStarted={() => setEditAsked(false)}
          onOpenNode={open}
          onChangeCover={() => setCoverOpen(true)}
          onOpenHistory={onOpenHistory}
        />
      )
      break
    case 'works':
      content = works ? <PersonWorks works={works} onFocusNode={open} /> : null
      break
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Breadcrumb
        crumbs={crumbs}
        canBack={history.canBack}
        canForward={history.canForward}
        onBack={history.back}
        onForward={history.forward}
        onOpenNode={open}
        playingTitle={!playing && playingId != null ? (playback.currentTitle ?? '') : null}
        audible={playback.status.playing}
        onPlaying={() => history.visit({ kind: 'playing' })}
        onClose={panel.close}
      />
      <DetailsHeader
        data={data}
        albumTracks={albumTracks}
        works={works}
        playing={playing}
        hero={hero}
        headerRef={headerRef}
        playback={playback}
        wide={wide}
        tabs={tabs}
        tab={tab}
        onTabChange={history.setTab}
        onOpenNode={open}
        onStep={(id) => history.visit({ kind: 'node', id }, tab)}
        onShowOnMap={onShowOnMap}
        onEditTags={() => {
          history.setTab('details')
          setEditAsked(true)
        }}
        onChangeCover={() => setCoverOpen(true)}
      />
      <ScrollArea
        key={scrollerKey}
        reveal={tab === 'lyrics' ? 'hover' : 'scroll'}
        viewportRef={scrollerRef}
        className="-mx-[12px] -mb-[12px] min-h-0 flex-1"
        viewportClassName={tab === 'lyrics' ? LYRICS_FADE : ''}
        contentClassName="px-[12px] pb-[12px]"
      >
        {/* Under the open hero: as tall as its collapse, and empty. */}
        <div ref={roomRef} aria-hidden="true" />
        <div ref={body}>
          <ErrorBoundary key={bodyKey} fallback={tabError}>
            {content}
          </ErrorBoundary>
        </div>
      </ScrollArea>
      {(node.type === 'release' || node.type === 'recording') && (
        <CoverPicker open={coverOpen} onClose={() => setCoverOpen(false)} nodeId={coverTarget} />
      )}
    </div>
  )
}

const tabError = (error: Error, reset: () => void) => (
  <RenderError title="This tab couldn't be drawn." error={error} action={<Button onClick={reset}>try again</Button>} />
)

/* The first node, before it has come: the breadcrumb's back, forward and
 * close, and the header's shapes. */
function PanelSkeleton({ panel }: { panel: DetailsPanelState }) {
  const { history } = panel
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Breadcrumb
        crumbs={[]}
        canBack={history.canBack}
        canForward={history.canForward}
        onBack={history.back}
        onForward={history.forward}
        onOpenNode={() => {}}
        playingTitle={null}
        audible={false}
        onPlaying={() => {}}
        onClose={panel.close}
      />
      <div aria-busy="true" aria-label="Loading" className="flex flex-col">
        <div className="mt-[8px] flex items-center gap-[12px]">
          <Skeleton className="size-[96px] rounded-[var(--radius-art)]" />
          <div className="flex flex-1 flex-col gap-[8px]">
            <Skeleton tone="faint" className="h-[12px] w-[40%] rounded-[6px]" />
            <Skeleton className="h-[18px] w-[75%] rounded-[6px]" />
            <Skeleton tone="faint" className="h-[12px] w-[50%] rounded-[6px]" />
          </div>
        </div>
        <div className="mt-[12px] flex gap-[8px]">
          <Skeleton className="h-[32px] w-[84px] rounded-full" />
          <Skeleton tone="faint" className="h-[32px] w-[96px] rounded-full" />
        </div>
        <div className="mt-[12px] h-[29px] border-b border-[var(--color-line)]" />
      </div>
    </div>
  )
}
