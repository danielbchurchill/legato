import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { Button } from '../ui/Button'
import { CoverArt } from '../ui/CoverArt'
import { ErrorBoundary, RenderError } from '../ui/ErrorBoundary'
import { Icon } from '../ui/Icon'
import { IconButton } from '../ui/IconButton'
import { Menu } from '../ui/Menu'
import { Popover } from '../ui/Popover'
import { Skeleton } from '../ui/Skeleton'
import { Tabs } from '../ui/Tabs'
import { TouchLayoutContext } from '../ui/touchLayout'
import { useMenu, type MenuAction } from '../ui/useMenu'
import { useToast } from '../ui/toastContext'
import { useCoverColor, withAlpha } from '../ui/coverColor'
import { usePrefersReducedMotion } from '../ui/usePrefersReducedMotion'
import { useGraph } from '../canvas/graphContext'
import { releasePlacement, useIsPlaced } from '../canvas/placed'
import { CoverPicker } from '../panels/CoverPicker'
import { PlaylistPicker } from '../panels/AddToPlaylistButton'
import { MusicMenu } from '../panels/MusicMenu'
import { queueAndSay, queuedWords } from '../panels/musicActions'
import { useJsonState, useNodeDetails, type NodeDetailsData, type TracklistEntry } from '../panels/nodeDetailsData'
import { CreditsTab } from '../panels/details/CreditsTab'
import { DetailsTab } from '../panels/details/DetailsTab'
import { FavouriteButton } from '../panels/details/FavouriteButton'
import { Lyrics } from '../panels/details/LyricsTab'
import { PersonDetails } from '../panels/details/PersonDetails'
import { PersonTracks } from '../panels/details/PersonTracks'
import { PersonWorks } from '../panels/details/PersonWorks'
import { creditedElsewhere, everything, personKindLine, totalsLine, usePersonWorks, type PersonWorksData } from '../panels/details/personWorksData'
import { TAB_LABEL, resolveTab, tabsFor } from '../panels/details/detailsTabs'
import { TracksTab } from '../panels/details/TracksTab'
import type { DetailsTab as TabName } from '../shell/panels'
import type { QueuePlace, RepeatMode, TrackToPlay, usePlayback } from '../playback/usePlayback'
import { PlayingHeader } from './NowPlayingScreen'
import { PageScroller, PhonePage, UNDER_DOCK } from './PhonePage'
import { collapseProgress, usePhoneNodeTab } from './nodeDetail'
import type { HoldRef } from './trackHold'
import { PLAYING_STRIP_HEIGHT, PlayingStrip } from './UpNextTransport'
import { UpNextList } from './UpNextList'
import { useTrackHoldMenu } from './useTrackHoldMenu'
import { labelTotals, labelTotalsLine } from '../panels/details/labelTotals'

/* A node's details on the phone (Legato v4, #644; DESIGN.md "The phone
 * layout"): one page for every node, pushed on the tab showing, and the
 * playing track's page is the same page with a transport in its header.
 *
 *   - The top bar, 12px under the top inset, 44px controls: back, the node's
 *     ancestry as crumbs (14px, ink-2, only the nearest parent truncating),
 *     then "Show on the map" and more.
 *   - The page takes the cover's colour at 22% down its top 300px, over the
 *     canvas. A node without art, and a person, takes none.
 *   - A node with art has an 88px cover beside its kind line, its title
 *     (22/28 500) and its byline, then the actions at the sheet's 44px:
 *     play, and play next for a track or shuffle for anything else, then
 *     favourite and add to playlist. A person has no image slot: the name
 *     in text-display over a mono line of totals.
 *   - The tabs are the desktop's (details/detailsTabs.ts), and stick under
 *     the top bar as the page scrolls. Their bodies are the panel's own,
 *     drawn at the touch sizes (`sheet`).
 *
 * The page scrolls as one, header and all, so a long tracklist isn't stuck
 * under a cover. A crumb, the stepper and the byline move the page in place
 * (nodeDetail.ts): the cover holds still, the words change, and the visit is
 * still in the history. Until the next node has everything its header shows,
 * the last one stays up, whole, as W02's panel does.
 *
 * The playing track's page (`follows`) shows whatever is playing and moves
 * on with it; a page opened on a node is pinned to it. Whenever the node
 * shown is the playing track, the header is the transport's
 * (NowPlayingScreen.tsx): a 232px cover, the title block, the scrubber and
 * the transport. Scrolling collapses it to a 56px strip (UpNextTransport.tsx)
 * with the tabs stuck under it, tracking the scroll, or switching at a
 * threshold under reduced motion. */

type Playback = ReturnType<typeof usePlayback>

/** The top bar: 12px under the top inset, then 44px. */
export const TOP_BAR_HEIGHT = 56
/** The underline tabs at the phone's size, and the hairline under them. */
const TABS_HEIGHT = 41
/** The wash: the cover's colour at 22%, gone 300px down. */
const WASH_ALPHA = 0.22
const WASH_DEPTH = 300

function washOf(color: string | null): string | undefined {
  return color ? `linear-gradient(180deg, ${withAlpha(color, WASH_ALPHA)}, ${withAlpha(color, 0)} ${WASH_DEPTH}px)` : undefined
}

/** What's behind something that sits `below` px under the top bar for good
 * (a stuck row, the collapsed strip): the page's own wash at that depth,
 * on the canvas, so it covers what scrolls under it and still matches the
 * page around it. Read as CSS variables, so a class can put it on only
 * while it's stuck. */
function slice(wash: string | undefined, below: number): CSSProperties {
  return {
    '--slice-image': wash ?? 'none',
    '--slice-position': `0 calc(-1 * (env(safe-area-inset-top) + ${TOP_BAR_HEIGHT + below}px))`,
  } as CSSProperties
}
const SLICE =
  'bg-[var(--color-canvas)] [background-image:var(--slice-image)] [background-position:var(--slice-position)] [background-size:100%_300px] bg-no-repeat'
const SLICE_WHEN_STUCK =
  'data-[stuck]:bg-[var(--color-canvas)] data-[stuck]:[background-image:var(--slice-image)] data-[stuck]:[background-position:var(--slice-position)] data-[stuck]:[background-size:100%_300px] data-[stuck]:bg-no-repeat'


type Shown = { data: NodeDetailsData; albumTracks: TracklistEntry[] | null; works: PersonWorksData | null }

/** The node the page draws: `id`'s once everything its header shows has
 * come, and until then whatever it drew last. A person's works (W04,
 * #637), and an artist's, which decide their tabs, are waited for too. */
function useShown(id: number | null, playback: Playback): Shown | null {
  const fresh = useNodeDetails(id, playback)
  const albumId = fresh?.node.type === 'recording' ? fresh.albumId : null
  const albumTracks = useJsonState<TracklistEntry[]>(albumId != null ? `/nodes/${albumId}/tracklist` : null)
  const worksId = fresh != null && (fresh.node.type === 'credit' || fresh.node.type === 'artist') ? fresh.node.id : null
  const works = usePersonWorks(worksId, fresh?.node)
  const last = useRef<Shown | null>(null)
  if (fresh != null && fresh.node.id === id && fresh.settled && albumTracks.settled && works.settled) {
    last.current = { data: fresh, albumTracks: albumTracks.value, works: works.value }
  }
  return last.current
}

/** An album names its artist (the graph's subtitle) but has no edge to
 * them, so the crumb and the byline find the artist's node by that name,
 * as the desktop's panel does. */
function useWithArtist(data: NodeDetailsData | null): NodeDetailsData | null {
  const graph = useGraph()
  const artistId = data?.artistId ?? null
  const artistName = data?.artistName ?? null
  const found = useMemo(
    () => (artistId == null && artistName ? (graph.nodes.find((n) => n.type === 'artist' && n.title === artistName)?.id ?? null) : null),
    [graph.nodes, artistId, artistName],
  )
  return useMemo(() => (data == null || found == null ? data : { ...data, artistId: found }), [data, found])
}

export type DetailsPageProps = {
  /** The node shown: a pushed page's, the in-place visit on top of it, or
   * for the playing track's page, the playing track. */
  nodeId: number | null
  /** The playing track's page: it follows playback. */
  follows: boolean
  /** What's under the page, which back says it goes back to. */
  back: string
  visible: boolean
  /** Shown, still out of reach, under the playing page while a swipe drags
   * it down. */
  peek?: boolean
  playback: Playback
  repeatMode: RepeatMode
  onCycleRepeat: () => void
  onShuffleLibrary: () => void
  onShowOnMap: (id: number) => void
  onBack: () => void
  /** A link inside the page: a track, a credit, an album in a list. */
  onOpenNode: (id: number) => void
  /** A crumb, the stepper, the byline: the node in place (nodeDetail.ts). */
  onVisit: (id: number) => void
  onTitle: (title: string) => void
  /** A track's "all history". */
  onOpenHistory: () => void
  /** The playing page is being dragged down by its cover. */
  onPeek?: (peeking: boolean) => void
}

export function DetailsPage(props: DetailsPageProps) {
  const { nodeId, playback, visible, peek, follows } = props
  const shown = useShown(nodeId, playback)
  const data = useWithArtist(shown?.data ?? null)
  const node = data?.node ?? null
  const coverId = node == null ? nodeId : node.type === 'recording' && data?.albumId != null ? data.albumId : node.id
  // A person has no colour wash, photo or not (DESIGN.md, "People"), and a
  // record label has no art to take one from (#679).
  const color = useCoverColor(node?.type === 'credit' || node?.type === 'label' ? null : coverId)
  const wash = washOf(color)
  const title = node?.title ?? null
  const onTitleRef = useRef(props.onTitle)
  onTitleRef.current = props.onTitle
  useEffect(() => {
    if (title) onTitleRef.current(title)
  }, [title])

  return (
    <PhonePage label={title ?? (follows ? 'Now playing' : 'Details')} visible={visible} peek={peek} wash={wash}>
      <TouchLayoutContext.Provider value={true}>
        {shown == null || data == null ? (
          <>
            <TopBar back={props.back} onBack={props.onBack} crumbs={[]} onVisit={props.onVisit} />
            <PageSkeleton />
          </>
        ) : (
          <Loaded {...props} data={data} albumTracks={shown.albumTracks} works={shown.works} wash={wash} />
        )}
      </TouchLayoutContext.Provider>
    </PhonePage>
  )
}

type Crumb = { label: string; id: number | null }

function crumbsOf(data: NodeDetailsData): Crumb[] {
  const { node } = data
  const artist = data.artistName ? [{ label: data.artistName, id: data.artistId }] : []
  if (node.type === 'release') return artist
  if (node.type === 'recording') return [...artist, ...(data.albumName ? [{ label: data.albumName, id: data.albumId }] : [])]
  return []
}

/* The top bar: back, the crumbs, and the page's own actions at its right.
 * Back names what it goes back to for a screen reader; on screen it's the
 * chevron alone, beside the crumbs. */
function TopBar({
  back,
  onBack,
  crumbs,
  onVisit,
  children,
}: {
  back: string
  onBack: () => void
  crumbs: Crumb[]
  onVisit: (id: number) => void
  children?: ReactNode
}) {
  return (
    <div className="relative z-[3] flex h-[56px] shrink-0 items-center gap-[2px] px-[6px] pt-[12px]">
      <IconButton icon="chevron-left" label={`Back to ${back}`} size={44} iconSize={24} tone="ink" tooltip={false} onClick={onBack} />
      <nav aria-label="Where this is" className="flex min-w-0 flex-1 items-center gap-[2px]">
        {crumbs.map((crumb, i) => {
          // Only the nearest parent gives way.
          const nearest = i === crumbs.length - 1
          return (
            <span key={`${i}:${crumb.label}`} className={`flex min-w-0 items-center gap-[2px] ${nearest ? 'shrink' : 'shrink-0'}`}>
              {i > 0 && <Icon name="chevron-right" size={12} className="shrink-0 text-[var(--color-ink-3)]" />}
              {crumb.id != null ? (
                <button
                  type="button"
                  title={crumb.label}
                  onClick={() => onVisit(crumb.id!)}
                  className="flex h-[44px] min-w-0 items-center text-[14px] leading-[20px] text-[var(--color-ink-2)]"
                >
                  <span className="truncate">{crumb.label}</span>
                </button>
              ) : (
                <span title={crumb.label} className="truncate text-[14px] leading-[20px] text-[var(--color-ink-2)]">
                  {crumb.label}
                </span>
              )}
            </span>
          )
        })}
      </nav>
      {children}
    </div>
  )
}

function PageSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading" className="flex flex-col px-[16px] pt-[4px]">
      <div className="flex items-center gap-[14px]">
        <Skeleton className="size-[88px] rounded-[10px]" />
        <div className="flex flex-1 flex-col gap-[8px]">
          <Skeleton tone="faint" className="h-[12px] w-[40%] rounded-[6px]" />
          <Skeleton className="h-[20px] w-[75%] rounded-[6px]" />
          <Skeleton tone="faint" className="h-[14px] w-[45%] rounded-[6px]" />
        </div>
      </div>
      <div className="mt-[16px] flex gap-[8px]">
        <Skeleton className="h-[44px] w-[92px] rounded-full" />
        <Skeleton tone="faint" className="h-[44px] w-[112px] rounded-full" />
      </div>
      <div className="mt-[12px] h-[41px] border-b border-[var(--color-line)]" />
    </div>
  )
}

const tabError = (error: Error, reset: () => void) => (
  <RenderError title="This tab couldn't be drawn." error={error} action={<Button onClick={reset}>try again</Button>} />
)

function Loaded({
  data,
  albumTracks,
  works,
  wash,
  follows,
  back,
  playback,
  repeatMode,
  onCycleRepeat,
  onShuffleLibrary,
  onShowOnMap,
  onBack,
  onOpenNode,
  onVisit,
  onOpenHistory,
  onPeek,
}: DetailsPageProps & { data: NodeDetailsData; albumTracks: TracklistEntry[] | null; works: PersonWorksData | null; wash: string | undefined }) {
  const { node } = data
  const playingId = playback.status.currentRecordingNodeId
  const playing = playback.currentTitle != null && node.id === playingId
  const tabs = tabsFor(node.type, playing, works)
  // A person plays everything they worked on, album by album (#637).
  const personTracks = node.type === 'credit' && works ? everything(works) : null
  // The playing page keeps its tab as the track changes; a pinned page
  // keeps each node's, so going back in place finds the tab it had.
  const pinned = usePhoneNodeTab(node.id)
  const [followed, setFollowed] = useState<TabName | null>(null)
  const chosen = follows ? followed : pinned.tab
  const setChosen = follows ? setFollowed : pinned.setTab
  const tab = resolveTab(tabs, chosen)
  const [coverOpen, setCoverOpen] = useState(false)
  const [editAsked, setEditAsked] = useState(false)
  const reduced = usePrefersReducedMotion()

  const scrollerRef = useRef<HTMLDivElement>(null)
  const sentinelRef = useRef<HTMLDivElement>(null)
  const tabsRef = useRef<HTMLDivElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const stripRef = useRef<HTMLDivElement>(null)
  const stick = playing ? PLAYING_STRIP_HEIGHT : 0
  useCollapse({ scrollerRef, sentinelRef, tabsRef, bodyRef, stripRef, stick, reduced, collapsing: playing })
  useScrollPlaces(scrollerRef, sentinelRef, node.id, tab, stick)

  const { holdRef, menu: holdMenu } = useTrackHoldMenu({
    playback,
    onOpenNode,
    ownAlbumId: node.type === 'release' ? node.id : null,
  })

  const crumbs = crumbsOf(data)
  // #461: a record's cover, or a track's album's.
  const coverTarget = node.type === 'recording' ? (data.albumId ?? node.id) : node.id
  const editTags = () => {
    setChosen('details')
    setEditAsked(true)
  }
  // The stepper keeps the tab: what the next track is set to before it
  // shows.
  const step = (id: number) => {
    if (!follows) pinned.setTabOf(id, tab)
    onVisit(id)
  }

  let body: ReactNode
  switch (tab) {
    case 'next':
      body = <UpNextList playback={playback} albumTitle={data.albumName} onShuffleLibrary={onShuffleLibrary} />
      break
    case 'lyrics':
      body = (
        <>
          {playing && <LyricsLead scrollerRef={scrollerRef} tabsRef={tabsRef} stick={stick} />}
          <Lyrics
          panel
          wide
          follow={playing}
          nodeId={node.id}
          positionMs={playing ? playback.status.positionMs : 0}
          scroller={scrollerRef as RefObject<HTMLElement | null>}
          />
        </>
      )
      break
    case 'tracks':
    case 'albums':
      // A person's tracks, by album with their roles, and an artist's once
      // they're credited on someone else's record (W04, #637).
      if (tab === 'tracks' && works && (node.type === 'credit' || creditedElsewhere(works))) {
        body = <PersonTracks works={works} playback={playback} onFocusNode={onOpenNode} sheet holdRef={holdRef as HoldRef} />
        break
      }
      body = (
        <TracksTab
          sheet
          holdRef={holdRef as HoldRef}
          node={node}
          tracklist={data.tracklist}
          playback={playback}
          onFocusNode={onOpenNode}
          list={tab}
          artistTracks={data.credits.tracks}
        />
      )
      break
    case 'credits':
      body = <CreditsTab sheet node={node} people={data.credits.people} reload={data.reload} onFocusNode={onOpenNode} />
      break
    case 'details':
      if (node.type === 'credit' && works) {
        body = <PersonDetails works={works} sheet />
        break
      }
      body = (
        <div className="-mx-[8px]">
          <DetailsTab
            key={node.id}
            data={data}
            editAsked={editAsked}
            onEditStarted={() => setEditAsked(false)}
            onOpenNode={onOpenNode}
            onChangeCover={() => setCoverOpen(true)}
            onOpenHistory={node.type === 'recording' ? onOpenHistory : undefined}
          />
        </div>
      )
      break
    case 'works':
      body = works ? <PersonWorks works={works} onFocusNode={onOpenNode} sheet /> : null
      break
  }

  return (
    <>
      <TopBar back={back} onBack={onBack} crumbs={crumbs} onVisit={onVisit}>
        <IconButton icon="target" label="Show on the map" size={44} iconSize={22} tone="ink" tooltip={false} onClick={() => onShowOnMap(node.id)} />
        <More data={data} playback={playback} personTracks={personTracks} onEditTags={editTags} onChangeCover={() => setCoverOpen(true)} />
      </TopBar>
      <div className="relative flex min-h-0 flex-1 flex-col">
        {playing && (
          <div
            ref={stripRef}
            className={`absolute inset-x-0 top-0 z-[2] px-[16px] ${SLICE}`}
            style={{ ...slice(wash, 0), opacity: 0, visibility: 'hidden' }}
          >
            <PlayingStrip playback={playback} nodeId={coverId(data)} artist={data.artistName} />
          </div>
        )}
        <PageScroller ref={scrollerRef} className={`px-[16px] ${tab === 'lyrics' ? 'scrollbar-none' : ''}`}>
          {playing ? (
            <PlayingHeader
              data={data}
              albumTracks={albumTracks}
              coverId={coverId(data)}
              playback={playback}
              repeatMode={repeatMode}
              onCycleRepeat={onCycleRepeat}
              onVisit={onVisit}
              onDismiss={onBack}
              onPeek={onPeek}
            />
          ) : (
            <NodeHeader
              data={data}
              albumTracks={albumTracks}
              works={works}
              personTracks={personTracks}
              playback={playback}
              onVisit={onVisit}
              onStep={step}
            />
          )}
          {/* The gap over the tabs, whose end is where the tabs sit until
           * they stick. */}
          <div ref={sentinelRef} aria-hidden="true" className={playing ? 'h-[6px]' : 'h-[12px]'} />
          <div
            ref={tabsRef}
            className={`group/tabs sticky z-[1] -mx-[16px] px-[16px] ${SLICE_WHEN_STUCK}`}
            style={{ ...slice(wash, stick), top: stick }}
          >
            <Tabs
              label="Details"
              variant="underline"
              size="md"
              options={tabs.map((value) => ({ value, label: TAB_LABEL[value] }))}
              value={tab}
              onChange={setChosen}
              className="w-full border-b border-[var(--color-line)]"
            />
            {tab === 'lyrics' && (
              // The lyrics' top fade, under the tabs once they've stuck:
              // the page behind them, fading out over 28px.
              <div
                aria-hidden="true"
                className={`pointer-events-none absolute inset-x-0 top-full hidden h-[28px] [mask-image:linear-gradient(black,transparent)] group-data-[stuck]/tabs:block ${SLICE}`}
                style={slice(wash, stick + TABS_HEIGHT)}
              />
            )}
          </div>
          <div ref={bodyRef} className={tab === 'next' || tab === 'lyrics' ? '-mx-[8px]' : ''}>
            <ErrorBoundary key={`${node.id}:${tab}`} fallback={tabError}>
              {body}
            </ErrorBoundary>
          </div>
        </PageScroller>
        {tab === 'lyrics' && (
          // And the bottom one, ending where the dock starts.
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 h-[56px] bg-[var(--color-canvas)] [mask-image:linear-gradient(transparent,black)]"
            style={{ bottom: `calc(${UNDER_DOCK} - 21px)` }}
          />
        )}
      </div>
      {holdMenu}
      {(node.type === 'release' || node.type === 'recording') && (
        <CoverPicker open={coverOpen} onClose={() => setCoverOpen(false)} nodeId={coverTarget} sheet />
      )}
    </>
  )
}

/** A track's art is its album's: the same URL, so the same image. */
function coverId(data: NodeDetailsData): number {
  return data.node.type === 'recording' && data.albumId != null ? data.albumId : data.node.id
}

/* ---- The header for anything but the playing track ---------------------- */

/** "track 9 of 9 · 1965" for a track on an album, and the node's own kind
 * line for anything else; a person's roles. */
function kindLine(data: NodeDetailsData, albumTracks: TracklistEntry[] | null): string {
  const { node, summary } = data
  if (node.type !== 'recording') return data.kindLine
  const at = albumTracks?.findIndex((t) => t.id === node.id) ?? -1
  const position = at >= 0 && albumTracks ? `track ${at + 1} of ${albumTracks.length}` : 'track'
  const year = summary && summary.kind === 'recording' ? (summary.releaseDate?.slice(0, 4) ?? null) : null
  return [position, year].filter(Boolean).join(' · ')
}

function NodeHeader({
  data,
  albumTracks,
  works,
  personTracks,
  playback,
  onVisit,
  onStep,
}: {
  data: NodeDetailsData
  albumTracks: TracklistEntry[] | null
  works: PersonWorksData | null
  personTracks: TrackToPlay[] | null
  playback: Playback
  onVisit: (id: number) => void
  onStep: (id: number) => void
}) {
  const { node } = data
  const words = useFadeWords(node.id)
  const person = node.type === 'credit'
  const label = node.type === 'label'
  const { edges } = useGraph()
  // A person has no image slot (PhonePerson): the kind line, the name in
  // text-display and the mono totals. One with a picture of their own
  // (W04's hasImage) has the header everyone else does, the photo round
  // and the totals where the byline goes. A record label never has art, so
  // it has the same header, with what it put out as its totals (#679).
  if ((person && works?.hasImage !== true) || label) {
    const totals = label ? labelTotalsLine(labelTotals(edges, node.id)) : works ? totalsLine(works.totals) : null
    return (
      <>
        <div ref={words} className="mt-[4px] flex flex-col gap-[2px]">
          <span className="text-secondary text-[var(--color-ink-2)]">{person ? personKindLine(works, data.kindLine) : data.kindLine}</span>
          <h1 className="text-display [overflow-wrap:anywhere] text-[var(--color-ink)]">{node.title}</h1>
          {totals && <span className="mono mt-[4px] text-mono text-[var(--color-ink-2)]">{totals}</span>}
        </div>
        <Actions data={data} playback={playback} personTracks={personTracks} />
      </>
    )
  }
  const track = node.type === 'recording'
  const at = track && albumTracks ? albumTracks.findIndex((t) => t.id === node.id) : -1
  const previous = at > 0 && albumTracks ? albumTracks[at - 1] : null
  const next = at >= 0 && albumTracks && at < albumTracks.length - 1 ? albumTracks[at + 1] : null
  return (
    <>
      <div className="mt-[4px] flex items-center gap-[14px]">
        <CoverArt
          nodeId={coverId(data)}
          size="thumb"
          radius={node.type === 'artist' || person ? 'round' : 'hero'}
          alt={`Cover art for ${node.title}`}
          className="size-[88px] shrink-0"
        />
        <div ref={words} className="flex min-w-0 flex-1 flex-col gap-[2px]">
          <span className="flex min-h-[18px] items-center gap-[4px] text-secondary text-[var(--color-ink-2)]">
            <span className="min-w-0 truncate">{person ? personKindLine(works, data.kindLine) : kindLine(data, albumTracks)}</span>
            {track && albumTracks && albumTracks.length > 1 && (
              <span className="ml-auto flex shrink-0">
                <IconButton
                  icon="chevron-left"
                  label="Previous track on this album"
                  size={28}
                  iconSize={16}
                  tooltip={false}
                  className="touch-target"
                  disabled={previous == null}
                  onClick={() => previous && onStep(previous.id)}
                />
                <IconButton
                  icon="chevron-right"
                  label="Next track on this album"
                  size={28}
                  iconSize={16}
                  tooltip={false}
                  className="touch-target"
                  disabled={next == null}
                  onClick={() => next && onStep(next.id)}
                />
              </span>
            )}
          </span>
          <h1 className="line-clamp-2 text-[22px] leading-[28px] font-medium [overflow-wrap:anywhere] text-[var(--color-ink)]">
            {node.title}
          </h1>
          {person ? (
            works && <span className="mono text-mono text-[var(--color-ink-2)]">{totalsLine(works.totals)}</span>
          ) : (
            <Byline data={data} onVisit={onVisit} />
          )}
        </div>
      </div>
      <Actions data={data} playback={playback} personTracks={personTracks} />
    </>
  )
}

/* Who it's by, and for a track the album it's on: 15px in ink-2, each name
 * moving the page in place. The album gives way first. */
export function Byline({ data, onVisit, className = '' }: { data: NodeDetailsData; onVisit: (id: number) => void; className?: string }) {
  const names = [
    data.artistName ? { name: data.artistName, id: data.artistId } : null,
    data.node.type === 'recording' && data.albumName ? { name: data.albumName, id: data.albumId } : null,
  ].filter((n): n is { name: string; id: number | null } => n != null)
  if (names.length === 0) return null
  return (
    <p className={`flex min-w-0 text-[15px] leading-[20px] text-[var(--color-ink-2)] ${className}`}>
      {names.map((n, i) => (
        <span key={i} className={`flex min-w-0 ${i === 0 && names.length > 1 ? 'max-w-[70%] shrink-0' : ''}`}>
          {i > 0 && (
            <span aria-hidden="true" className="shrink-0 whitespace-pre">
              {' · '}
            </span>
          )}
          {n.id != null ? (
            <button type="button" title={n.name} onClick={() => onVisit(n.id!)} className="touch-target min-w-0 truncate text-left">
              {n.name}
            </button>
          ) : (
            <span title={n.name} className="min-w-0 truncate">
              {n.name}
            </span>
          )}
        </span>
      ))}
    </p>
  )
}

/* The actions, 16px under the header: play, then play next for a track or
 * shuffle for anything else, at the sheet's 44px; favourite and add to
 * playlist at the right in 44px targets. */
function Actions({ data, playback, personTracks }: { data: NodeDetailsData; playback: Playback; personTracks: TrackToPlay[] | null }) {
  const { node } = data
  const toast = useToast()
  const busy = playback.queueBusy
  // A person plays everything they worked on, album by album (#637).
  const credited = node.type === 'credit' ? (personTracks ?? []) : null
  const canPlay = credited ? credited.length > 0 : data.canPlay
  const canShuffle = credited ? credited.length > 1 : data.canShuffle
  const play = credited ? () => void playback.playTracks(credited, 0, null) : data.play
  return (
    <div className="mt-[16px] flex items-center gap-[8px]">
      {canPlay && (
        <Button variant="primary" size="sheet" icon="play" onClick={play} disabled={busy}>
          play
        </Button>
      )}
      {node.type === 'recording' ? (
        <Button
          variant="secondary"
          size="sheet"
          disabled={busy}
          onClick={() => void queueAndSay({ kind: 'track', id: node.id, title: node.title }, 'next', playback.queueTracks, toast)}
        >
          play next
        </Button>
      ) : (
        canShuffle && (
          <Button
            variant="secondary"
            size="sheet"
            icon="arrow-swap"
            onClick={credited ? () => void playback.playTracks(shuffled(credited), 0, null) : data.shuffle}
            disabled={busy}
          >
            shuffle
          </Button>
        )
      )}
      <span className="ml-auto flex">
        <FavouriteButton node={node} sheet />
        {(node.type === 'recording' || node.type === 'release') && (
          <AddToPlaylist addition={node.type === 'release' ? { albumId: node.id } : { nodeId: node.id }} />
        )}
      </span>
    </div>
  )
}

function shuffled<T>(items: T[]): T[] {
  const out = [...items]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[out[i], out[j]] = [out[j]!, out[i]!]
  }
  return out
}

/** Add to playlist in a 44px target: the playlist picker at the phone's
 * size, hanging from it. */
export function AddToPlaylist({ addition }: { addition: { albumId: number } | { nodeId: number } }) {
  return (
    <Popover
      label="Add to playlist"
      placement="bottom"
      align="end"
      className="w-[min(280px,calc(100vw-32px))] p-[8px]"
      trigger={({ open, ...trigger }) => (
        <IconButton
          icon="add"
          label={'albumId' in addition ? 'Add album to playlist' : 'Add to playlist'}
          size={44}
          iconSize={22}
          tone="ink-2"
          tooltip={false}
          active={open}
          {...trigger}
        />
      )}
    >
      {(close) => <PlaylistPicker {...addition} onDone={close} sheet />}
    </Popover>
  )
}

/* "more" in the top bar: the shared row menu at the phone's size (#588,
 * musicActions.tsx), then edit tags, which opens the details tab's editor,
 * and change cover. An artist's is edit tags alone. A person's is play next
 * and add to queue for everything they worked on, as the desktop's is
 * (#637). A node dragged into place on the map adds "release placement"
 * (#638), which gives it back to the layout. The playing track's page adds
 * stop (#670). */
function More({
  data,
  playback,
  personTracks,
  onEditTags,
  onChangeCover,
}: {
  data: NodeDetailsData
  playback: Playback
  personTracks: TrackToPlay[] | null
  onEditTags: () => void
  onChangeCover: () => void
}) {
  const menu = useMenu()
  const toast = useToast()
  const { node } = data
  const placed = useIsPlaced(node.id)
  const { ref, ...trigger } = menu.triggerProps
  const queueAll = async (where: QueuePlace) => {
    const outcome = await playback.queueTracks(personTracks ?? [], where).catch(() => null)
    toast.show(queuedWords({ kind: 'album', id: node.id, title: node.title }, outcome))
  }
  // #670: the playing track's page has stop here, after the queue's own
  // items, because a sixth 44px button doesn't fit its transport row at
  // 320px wide. It empties the queue, so the page closes and the dock goes
  // back to "Nothing playing".
  const playing = playback.currentTitle != null && node.id === playback.status.currentRecordingNodeId
  const extra: MenuAction[] = [
    ...(playing ? [{ label: 'stop', onSelect: () => void playback.stop() }] : []),
    ...(personTracks && personTracks.length > 0
      ? [
          { label: 'play next', onSelect: () => void queueAll('next') },
          { label: 'add to queue', onSelect: () => void queueAll('end') },
        ]
      : []),
    ...(node.type === 'credit' ? [] : [{ label: 'edit tags', onSelect: onEditTags }]),
    ...(node.type === 'release' || node.type === 'recording' ? [{ label: 'change cover', onSelect: onChangeCover }] : []),
    ...(placed
      ? [
          {
            label: 'release placement',
            onSelect: () =>
              void releasePlacement(node.id).then((ok) => {
                if (!ok) toast.show({ title: "couldn't release it", description: "couldn't reach Legato's server." })
              }),
          },
        ]
      : []),
  ]
  const music = node.type === 'release' || node.type === 'recording'
  if (!music && extra.length === 0) return null
  return (
    <>
      <button
        type="button"
        ref={ref}
        {...trigger}
        aria-label="More"
        className={`grid size-[44px] shrink-0 place-items-center rounded-[14px] transition-colors duration-[var(--motion-fast)] ${
          menu.open ? 'bg-[var(--color-wash-2)] text-[var(--color-ink)]' : 'text-[var(--color-ink)]'
        }`}
      >
        <Icon name="more" size={22} />
      </button>
      {music ? (
        <MusicMenu
          menu={menu}
          target={{ kind: node.type === 'release' ? 'album' : 'track', id: node.id, title: node.title }}
          queueTracks={playback.queueTracks}
          size="sheet"
          placement="bottom"
          align="end"
          extra={extra}
        />
      ) : (
        menu.open && (
          <Menu menu={menu} label={node.type === 'artist' ? 'Artist' : 'Person'} items={extra} size="sheet" placement="bottom" align="end" />
        )
      )}
    </>
  )
}

/* ---- Words that change in place ------------------------------------------ */

/** Fades the words in as the node changes, over --motion-fast, through the
 * Web Animations API (W02's rule: one thing moves, and it's the words).
 * Nothing under reduced motion. */
function useFadeWords(key: number | string) {
  const ref = useRef<HTMLDivElement>(null)
  const reduced = usePrefersReducedMotion()
  const first = useRef(true)
  useLayoutEffect(() => {
    if (first.current) {
      first.current = false
      return
    }
    const el = ref.current
    if (!el || reduced || typeof el.animate !== 'function') return
    el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 120, easing: 'cubic-bezier(0.2, 0, 0, 1)' })
  }, [key, reduced])
  return ref
}

/* ---- Scrolling ------------------------------------------------------------ */

type CollapseRefs = {
  scrollerRef: RefObject<HTMLDivElement | null>
  sentinelRef: RefObject<HTMLDivElement | null>
  tabsRef: RefObject<HTMLDivElement | null>
  bodyRef: RefObject<HTMLDivElement | null>
  stripRef: RefObject<HTMLDivElement | null>
  /** Where the tabs stick, under the top bar: under the strip on the
   * playing track's page. */
  stick: number
  reduced: boolean
  /** The playing track's header, which collapses into the strip. */
  collapsing: boolean
}

/** Marks the tabs stuck (they take the page's colour behind them then),
 * fades the collapsed strip in and out as the page scrolls, and keeps the
 * body tall enough that the tabs can always stick, so switching tabs never
 * opens the header again. Written to the DOM, so a scroll doesn't render. */
function useCollapse({ scrollerRef, sentinelRef, tabsRef, bodyRef, stripRef, stick, reduced, collapsing }: CollapseRefs) {
  useEffect(() => {
    const scroller = scrollerRef.current
    const sentinel = sentinelRef.current
    const tabs = tabsRef.current
    if (!scroller || !sentinel || !tabs) return
    const update = () => {
      const top = sentinel.offsetTop + sentinel.offsetHeight
      const stuck = scroller.scrollTop >= top - stick - 0.5 && scroller.scrollTop > 0
      if (stuck) tabs.setAttribute('data-stuck', '')
      else tabs.removeAttribute('data-stuck')
      const strip = stripRef.current
      if (strip && collapsing) {
        const p = collapseProgress(scroller.scrollTop, top, stick, reduced)
        strip.style.opacity = String(p)
        strip.style.visibility = p > 0 ? 'visible' : 'hidden'
        if (p < 1) strip.setAttribute('inert', '')
        else strip.removeAttribute('inert')
      }
    }
    const fit = () => {
      const body = bodyRef.current
      if (body) {
        const pad = Number.parseFloat(getComputedStyle(scroller).paddingBottom) || 0
        body.style.minHeight = `${Math.max(0, scroller.clientHeight - stick - tabs.offsetHeight - pad)}px`
      }
      update()
    }
    fit()
    scroller.addEventListener('scroll', update, { passive: true })
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fit)
    observer?.observe(scroller)
    return () => {
      scroller.removeEventListener('scroll', update)
      observer?.disconnect()
    }
  }, [scrollerRef, sentinelRef, tabsRef, bodyRef, stripRef, stick, reduced, collapsing])
}

/** The space over the playing track's lyrics. The follow puts the sung
 * line's middle a third of the way down the page's scroller
 * (useLyricsFollow), so the lyrics start low enough that the first line
 * is there just as the header has collapsed, less the list's own 18px and
 * half a 30px line; following the song then keeps it collapsed, as
 * PhoneLyrics draws it. Before the first line the page sits at its top.
 * Sized in a layout effect of its own, ahead of the lyrics' follow. */
function LyricsLead({
  scrollerRef,
  tabsRef,
  stick,
}: {
  scrollerRef: RefObject<HTMLDivElement | null>
  tabsRef: RefObject<HTMLDivElement | null>
  stick: number
}) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const scroller = scrollerRef.current
    const tabs = tabsRef.current
    const lead = ref.current
    if (!scroller || !tabs || !lead) return
    const size = () => {
      lead.style.height = `${Math.max(0, Math.round(scroller.clientHeight / 3 - stick - tabs.offsetHeight - 18 - 15))}px`
    }
    size()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(size)
    observer.observe(scroller)
    return () => observer.disconnect()
  }, [scrollerRef, tabsRef, stick])
  return <div ref={ref} aria-hidden="true" />
}

/** Where each node was scrolled to, kept as the page moves in place, and
 * put back on the way back to it. A new tab shows its top, keeping a
 * collapsed header collapsed. */
function useScrollPlaces(
  scrollerRef: RefObject<HTMLDivElement | null>,
  sentinelRef: RefObject<HTMLDivElement | null>,
  id: number,
  tab: TabName,
  stick: number,
) {
  const places = useRef(new Map<number, number>())
  const last = useRef<{ id: number; tab: TabName; top: number } | null>(null)
  useEffect(() => {
    const scroller = scrollerRef.current
    if (!scroller) return
    const onScroll = () => {
      if (last.current) last.current.top = scroller.scrollTop
    }
    scroller.addEventListener('scroll', onScroll, { passive: true })
    return () => scroller.removeEventListener('scroll', onScroll)
  }, [scrollerRef])
  useLayoutEffect(() => {
    const scroller = scrollerRef.current
    const before = last.current
    last.current = { id, tab, top: scroller?.scrollTop ?? 0 }
    if (!scroller || before == null) return
    if (before.id !== id) {
      places.current.set(before.id, before.top)
      scroller.scrollTop = places.current.get(id) ?? 0
    } else if (before.tab !== tab) {
      const sentinel = sentinelRef.current
      const stuckAt = (sentinel ? sentinel.offsetTop + sentinel.offsetHeight : 0) - stick
      if (scroller.scrollTop > stuckAt) scroller.scrollTop = stuckAt
    }
    last.current.top = scroller.scrollTop
  }, [scrollerRef, sentinelRef, id, tab, stick])
}
