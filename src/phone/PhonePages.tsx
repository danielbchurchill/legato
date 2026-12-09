import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { Settings } from '../hooks/useSettings'
import type { ThemePreference } from '../hooks/useTheme'
import { DEFAULT_GAP_VIEW, type GapView } from '../panels/healthData'
import { AccountSettings } from '../panels/AccountSettings'
import { ImportPlaylist } from '../panels/ImportPlaylist'
import { InsightsPanel } from '../panels/InsightsPanel'
import { PlaylistPage } from '../panels/PlaylistPage'
import { Worklist } from '../panels/Worklists'
import { useMapDraws } from '../panels/mapShow'
import type { RepeatMode, usePlayback } from '../playback/usePlayback'
import { Button } from '../ui/Button'
import { ErrorBoundary, RenderError } from '../ui/ErrorBoundary'
import { Icon } from '../ui/Icon'
import { IconButton } from '../ui/IconButton'
import { TouchLayoutContext } from '../ui/touchLayout'
import { useCoverColor, withAlpha } from '../ui/coverColor'
import { HealthPage } from './HealthPage'
import { FavouritesView } from './PhoneCollections'
import { NodeBody, NodeHeader } from './PhoneNode'
import { BackRow, PageScroller, PhonePage } from './PhonePage'
import { SettingsPage } from './SettingsPage'
import { TrashPage } from './TrashPage'
import { UpNextList } from './UpNextList'
import { UpNextTransport } from './UpNextTransport'
import { YouPage } from './YouPage'
import {
  PHONE_TABS,
  PHONE_TAB_TITLE,
  popPhonePage,
  pushPhonePage,
  replacePhoneEntry,
  worklistOf,
  type PhoneEntry,
  type PhonePage as Page,
  type PhonePlace,
} from './navigation'
import { openPhoneNode, usePhoneNode } from './nodeDetail'
import type { PhonePlatform } from './phoneLayout'
import type { PlayingTrack } from './usePlayingTrack'

/* Every page pushed over a tab's root on the phone (Legato v4, #643), on
 * every tab's stack. Only the one on top of the tab showing is visible; the
 * rest stay mounted, hidden, so each keeps its scroll and its state when
 * it's uncovered or its tab comes back (PhonePage.tsx). Each is full height
 * under the dock, opaque on the canvas.
 *
 * Settings and the pages under it keep the platform's own top bars (#389):
 * iOS has a 44px bar with the back in the accent, labelled with what's
 * under the page, and Settings its 34/600 large title under it; Android has
 * a 64px app bar with its back arrow and a 22/500 title. A node's details,
 * You and up next have the handoff's 56px back row; a playlist and the
 * import form are the desktop's own pages, with their own back.
 *
 * Back pops the page, as the system's back does (navigation.ts). Anything
 * shown on the map from a page switches to the map tab and leaves the page
 * where it was on its own tab. Inside a page the layout is for a finger
 * (TouchLayoutContext): the desktop controls a page borrows take 44px
 * targets there. The map options and Now playing are the shell's: a sheet
 * over the map, and a screen over everything. */

type Playback = ReturnType<typeof usePlayback>

/* The pages that wear the platform's bar. */
type BarPage = Exclude<Page, 'you' | 'up-next' | 'now-playing'>

const PAGE_TITLE: Record<Exclude<Page, 'now-playing'>, string> = {
  you: 'You',
  settings: 'Settings',
  account: 'Account',
  health: 'Library health',
  insights: 'Insights',
  trash: 'Trash',
  'worklist:duplicates': 'Possible duplicates',
  'worklist:missing': 'Missing files',
  'worklist:enrichment': 'Enrichment to confirm',
  'worklist:tag-writes': 'Tag writes',
  'worklist:gaps': 'Metadata gaps',
  'worklist:artist-lines': 'Split and joined artists',
  'up-next': 'Up next',
}

/** An entry's key among its tab's: one per place on the stack. */
function entryKey(entry: PhoneEntry, index: number): string {
  const what =
    entry.kind === 'page'
      ? entry.page
      : entry.kind === 'node'
        ? `node:${entry.id}`
        : entry.kind === 'playlist'
          ? `playlist:${entry.playlistId}`
          : entry.kind
  return `${index}:${what}`
}

type PhonePagesProps = {
  place: PhonePlace
  platform: PhonePlatform
  settings: Settings
  updateSettings: (partial: Settings) => Promise<void>
  themePreference: ThemePreference
  onSetThemePreference: (preference: ThemePreference) => void
  playback: Playback
  track: PlayingTrack
  /** "Playing from …"'s source, for up next. */
  playingFrom: string | null
  repeatMode: RepeatMode
  onCycleRepeat: () => void
  onShuffleLibrary: () => void
  onOpenNowPlaying: () => void
  /** Show a node on the map: the map tab, flown there. */
  onShowOnMap: (id: number) => void
  /** Show nodes on the map: one selected, several lit together (#468). */
  onShowAllOnMap: (ids: number[]) => void
}

export function PhonePages(props: PhonePagesProps) {
  const { place } = props
  // The gaps list's filter and order. Kept here, under the pages, so they
  // survive the list being popped and pushed again, as the desktop's do.
  const [gapView, setGapView] = useState<GapView>(DEFAULT_GAP_VIEW)
  // What each node's page is called once it has loaded, so a page over it
  // can name it in its back.
  const [titles, setTitles] = useState<ReadonlyMap<string, string>>(new Map())
  const setTitle = (key: string, title: string) => setTitles((was) => (was.get(key) === title ? was : new Map(was).set(key, title)))

  return PHONE_TABS.flatMap((tab) => {
    const stack = place.stacks[tab]
    return stack.map((entry, index) => {
      if (entry.kind === 'map-options' || (entry.kind === 'page' && entry.page === 'now-playing')) return null
      const key = `${tab}:${entryKey(entry, index)}`
      const below = stack[index - 1]
      const back =
        below == null
          ? PHONE_TAB_TITLE[tab]
          : below.kind === 'node'
            ? (titles.get(`${tab}:${entryKey(below, index - 1)}`) ?? 'Back')
            : titleOf(below)
      const visible = tab === place.tab && index === stack.length - 1
      return (
        <PageFor
          key={key}
          entry={entry}
          back={back}
          visible={visible}
          gapView={gapView}
          onGapViewChange={setGapView}
          onTitle={(title) => setTitle(key, title)}
          {...props}
        />
      )
    })
  })
}

function titleOf(entry: PhoneEntry): string {
  switch (entry.kind) {
    case 'page':
      return entry.page === 'now-playing' ? 'Now playing' : PAGE_TITLE[entry.page]
    case 'favourites':
      return 'Favourites'
    case 'playlist':
      return 'Playlist'
    case 'import':
      return 'Import'
    case 'map-options':
      return 'Map'
    case 'node':
      return 'Back'
  }
}

type PageForProps = PhonePagesProps & {
  entry: PhoneEntry
  back: string
  visible: boolean
  gapView: GapView
  onGapViewChange: (view: GapView) => void
  onTitle: (title: string) => void
}

function PageFor({ entry, back, visible, ...props }: PageForProps) {
  const openNode = (id: number) => openPhoneNode(id, { push: true })
  switch (entry.kind) {
    case 'node':
      return <NodePage id={entry.id} back={back} visible={visible} {...props} />
    case 'favourites':
      return (
        <PhonePage label="Favourites" visible={visible}>
          <BackRow back={back} onBack={popPhonePage} />
          <PageScroller className="px-[16px]">
            <FavouritesView onOpenNode={openNode} />
          </PageScroller>
        </PhonePage>
      )
    case 'playlist':
      return (
        <PhonePage label="Playlist" visible={visible}>
          <Touch>
            <PageScroller className="px-[20px] pt-[8px]">
              <PlaylistPage playlistId={entry.playlistId} onBack={popPhonePage} onFocusNode={openNode} playback={props.playback} />
            </PageScroller>
          </Touch>
        </PhonePage>
      )
    case 'import':
      return (
        <PhonePage label="Import" visible={visible}>
          <Touch>
            <PageScroller className="px-[20px] pt-[8px]">
              {/* The playlist it made takes the form's place, so back from
               * it goes to the tab. */}
              <ImportPlaylist onBack={popPhonePage} onOpenPlaylist={(playlistId) => replacePhoneEntry({ kind: 'playlist', playlistId })} />
            </PageScroller>
          </Touch>
        </PhonePage>
      )
    case 'map-options':
      return null
    case 'page':
      if (entry.page === 'you') {
        return (
          <PhonePage label="You" visible={visible}>
            <BackRow back={back} onBack={popPhonePage} />
            <YouPage
              playback={props.playback}
              onOpenAccount={() => pushPhonePage('account')}
              onOpenHealth={() => pushPhonePage('health')}
              onOpenSettings={() => pushPhonePage('settings')}
            />
          </PhonePage>
        )
      }
      if (entry.page === 'up-next') return <UpNextPage back={back} visible={visible} {...props} />
      if (entry.page === 'now-playing') return null
      return <BarPageFrame page={entry.page} back={back} visible={visible} {...props} />
  }
}

function Touch({ children }: { children: ReactNode }) {
  return <TouchLayoutContext.Provider value={true}>{children}</TouchLayoutContext.Provider>
}

/* ---- A node's details ---------------------------------------------------- */

/* The details as v2's sheet drew them, on a page of their own: the 88px
 * cover, kind and year, title and byline, the 44px actions and the tabs,
 * over a wash of the cover's colour (PhoneNode.tsx). Over them, back and
 * "Show on the map". A link inside (its album, its artist, a credit) pushes
 * over it, so back walks back through them. */
function NodePage({
  id,
  back,
  visible,
  playback,
  onShowOnMap,
  onTitle,
}: Pick<PageForProps, 'back' | 'visible' | 'playback' | 'onShowOnMap' | 'onTitle'> & { id: number }) {
  const node = usePhoneNode(id, playback)
  const title = node.details?.node.title ?? null
  const onTitleRef = useRef(onTitle)
  onTitleRef.current = onTitle
  useEffect(() => {
    if (title) onTitleRef.current(title)
  }, [title])
  const openLink = (to: number) => openPhoneNode(to, { push: true })
  // The handoff's wash: the cover's colour at 22%, from the top of the page
  // down 300px, behind the back row too. The header's own, drawn for v2's
  // sheet with its rounded top, is hidden below in its favour.
  const color = useCoverColor(id)
  return (
    <PhonePage
      label={title ?? 'Details'}
      visible={visible}
      wash={color ? `linear-gradient(180deg, ${withAlpha(color, 0.22)}, ${withAlpha(color, 0)} 300px)` : undefined}
    >
      <BackRow back={back} onBack={popPhonePage}>
        <IconButton icon="target" label="Show on the map" size={44} iconSize={22} tooltip={false} onClick={() => onShowOnMap(id)} />
      </BackRow>
      <PageScroller>
        <div className="relative [&>div[aria-hidden='true']:first-child]:hidden">
          <NodeHeader node={node} playback={playback} onOpenNode={openLink} />
          <NodeBody node={node} playback={playback} onOpenNode={openLink} />
        </div>
      </PageScroller>
    </PhonePage>
  )
}

/* ---- Up next ----------------------------------------------------------- */

const listError = (error: Error, reset: () => void) => (
  <div className="p-[20px]">
    <RenderError title="Up next couldn't be drawn." error={error} action={<Button onClick={reset}>try again</Button>} />
  </div>
)

/* The queue, until it's a tab of the playing track's page (#644): v2's up
 * next, the full transport over the list, the cover's colour washing down
 * the top 300px. The dock's mini player folds away while it's open, since
 * the transport is here. */
function UpNextPage({
  back,
  visible,
  playback,
  track,
  playingFrom,
  repeatMode,
  onCycleRepeat,
  onShuffleLibrary,
  onOpenNowPlaying,
}: Pick<
  PageForProps,
  'back' | 'visible' | 'playback' | 'track' | 'playingFrom' | 'repeatMode' | 'onCycleRepeat' | 'onShuffleLibrary' | 'onOpenNowPlaying'
>) {
  const color = useCoverColor(playback.currentTitle != null ? track.nodeId : null)
  return (
    <PhonePage
      label="Up next"
      visible={visible}
      wash={color ? `linear-gradient(180deg, ${withAlpha(color, 0.38)} 0%, transparent 300px)` : undefined}
    >
      <BackRow back={back} onBack={popPhonePage} />
      <PageScroller>
        {playback.currentTitle != null && (
          <UpNextTransport
            playback={playback}
            track={track}
            repeatMode={repeatMode}
            onCycleRepeat={onCycleRepeat}
            onOpenNowPlaying={onOpenNowPlaying}
          />
        )}
        <div className="mx-[20px] mt-[10px] border-t border-[var(--color-line)]">
          <ErrorBoundary fallback={listError}>
            <UpNextList playback={playback} from={playingFrom} onShuffleLibrary={onShuffleLibrary} />
          </ErrorBoundary>
        </div>
      </PageScroller>
    </PhonePage>
  )
}

/* ---- Settings and its children ----------------------------------------- */

function BarPageFrame({
  page,
  back,
  visible,
  platform,
  settings,
  updateSettings,
  themePreference,
  onSetThemePreference,
  onShowOnMap,
  onShowAllOnMap,
  gapView,
  onGapViewChange,
}: Omit<PageForProps, 'entry'> & { page: BarPage }) {
  const worklist = worklistOf(page)
  let content: ReactNode
  if (worklist) {
    content = (
      <div className="pt-[8px]">
        <Worklist kind={worklist} gapView={gapView} onGapViewChange={onGapViewChange} onFocusNode={onShowOnMap} />
      </div>
    )
  } else if (page === 'settings') {
    content = (
      <SettingsPage
        settings={settings}
        updateSettings={updateSettings}
        themePreference={themePreference}
        onSetThemePreference={onSetThemePreference}
      />
    )
  } else if (page === 'account') {
    content = <AccountSettings />
  } else if (page === 'trash') {
    content = <TrashPage />
  } else if (page === 'insights') {
    // A name opens its details over Insights, and back comes back to it.
    content = <PhoneInsights settings={settings} onOpenNode={(id) => openPhoneNode(id, { push: true })} onShowOnMap={onShowAllOnMap} />
  } else {
    content = (
      <HealthPage
        onOpen={(list, field) => {
          if (list === 'gaps') onGapViewChange({ ...gapView, kinds: field ? [field] : DEFAULT_GAP_VIEW.kinds })
          pushPhonePage(`worklist:${list}`)
        }}
      />
    )
  }

  return (
    <PageFrame page={page} platform={platform} back={back} visible={visible}>
      {content}
    </PageFrame>
  )
}

function PageFrame({
  page,
  platform,
  back,
  visible,
  children,
}: {
  page: BarPage
  platform: PhonePlatform
  back: string
  visible: boolean
  children: ReactNode
}) {
  const title = PAGE_TITLE[page]
  const ios = platform === 'ios'

  // iOS says "Back" when the previous page's title doesn't fit beside this
  // one's, rather than cutting it short. Its accessible name keeps it.
  const backLabel = useRef<HTMLSpanElement>(null)
  const [backFits, setBackFits] = useState(true)
  useLayoutEffect(() => {
    const label = backLabel.current
    if (label && label.scrollWidth > label.clientWidth) setBackFits(false)
  }, [])

  return (
    <PhonePage label={title} visible={visible}>
      {ios ? (
        <header className="grid h-[44px] shrink-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center px-[8px]">
          <button
            type="button"
            aria-label={`Back to ${back}`}
            onClick={popPhonePage}
            className="flex h-[44px] max-w-full min-w-0 items-center gap-[2px] justify-self-start rounded-[10px] pr-[8px] text-[17px] text-[var(--color-accent)]"
          >
            <Icon name="chevron-left" size={26} className="shrink-0" />
            <span ref={backLabel} className="truncate">
              {backFits ? back : 'Back'}
            </span>
          </button>
          {/* Settings' title is the large one under the bar. */}
          {page !== 'settings' && (
            <h1 className="max-w-[calc(100vw-112px)] truncate text-[17px] font-semibold text-[var(--color-ink)]">{title}</h1>
          )}
        </header>
      ) : (
        <header className="flex h-[64px] shrink-0 items-center gap-[8px] px-[8px]">
          <button
            type="button"
            aria-label={`Back to ${back}`}
            onClick={popPhonePage}
            className="grid size-[48px] shrink-0 place-items-center rounded-full text-[var(--color-ink)]"
          >
            <Icon name="arrow-left" size={24} />
          </button>
          <h1 className="truncate text-[22px] leading-[28px] font-medium text-[var(--color-ink)]">{title}</h1>
        </header>
      )}
      <PageScroller className="px-[16px]">
        {ios && page === 'settings' && (
          <h1 className="px-[4px] pb-[12px] text-[34px] leading-[41px] font-semibold text-[var(--color-ink)]">{title}</h1>
        )}
        <Touch>{children}</Touch>
      </PageScroller>
    </PhonePage>
  )
}

/* Insights' page, which says what the map leaves out by the map options'
 * chips: a person by their roles, read from the map's graph (#592). */
function PhoneInsights({
  settings,
  onOpenNode,
  onShowOnMap,
}: {
  settings: Settings
  onOpenNode: (id: number) => void
  onShowOnMap: (ids: number[]) => void
}) {
  const drawsNode = useMapDraws(settings)
  return <InsightsPanel phone onOpenNode={onOpenNode} onShowOnMap={onShowOnMap} drawsNode={drawsNode} />
}
