import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { Settings } from '../hooks/useSettings'
import type { ThemePreference } from '../hooks/useTheme'
import { DEFAULT_GAP_VIEW, type GapView } from '../panels/healthData'
import { AccountSettings } from '../panels/AccountSettings'
import { ImportPlaylist } from '../panels/ImportPlaylist'
import { PlaylistPage } from '../panels/PlaylistPage'
import { Worklist } from '../panels/Worklists'
import type { RepeatMode, usePlayback } from '../playback/usePlayback'
import { Icon } from '../ui/Icon'
import { TouchLayoutContext } from '../ui/touchLayout'
import { FoldersPage } from './FoldersPage'
import { HealthPage } from './HealthPage'
import { HistoryPage } from './HistoryPage'
import { InsightsPage } from './InsightsPage'
import { FavouritesView } from './PhoneCollections'
import { DetailsPage } from './PhoneNode'
import { BackRow, PageScroller, PhonePage } from './PhonePage'
import { SettingsPage } from './SettingsPage'
import { TrashPage } from './TrashPage'
import { YouPage } from './YouPage'
import {
  PHONE_TABS,
  PHONE_TAB_TITLE,
  pagesOf,
  popPhonePage,
  pushPhonePage,
  replacePhoneEntry,
  selectPhoneTab,
  worklistOf,
  type PhoneEntry,
  type PhonePage as Page,
  type PhonePlace,
  type PhoneTab,
} from './navigation'
import { openPhoneNode, visitPhoneNodeInPlace } from './nodeDetail'
import type { PhonePlatform } from './phoneLayout'

/* Every page pushed over a tab's root on the phone (Legato v4, #643, #644),
 * on every tab's stack. Only the one on top of the tab showing is visible;
 * the rest stay mounted, hidden, so each keeps its scroll and its state when
 * it's uncovered or its tab comes back (PhonePage.tsx). Each is full height
 * under the dock, opaque on the canvas.
 *
 * A node's details and the playing track's page are one page type
 * (PhoneNode.tsx). Visits made in place (a crumb, the stepper, a byline:
 * nodeDetail.ts) are entries of their own, so back walks them, but they're
 * drawn by the page under them rather than a page each, so the cover holds
 * still and the words change. History, Insights and Folders and tags, from
 * You, have the handoff's back row, as You and a node's details do.
 *
 * Settings and the pages under it keep the platform's own top bars (#389):
 * iOS has a 44px bar with the back in the accent, labelled with what's
 * under the page, and Settings its 34/600 large title under it; Android has
 * a 64px app bar with its back arrow and a 22/500 title. A playlist and the
 * import form are the desktop's own pages, with their own back.
 *
 * Back pops the page, as the system's back does (navigation.ts). Anything
 * shown on the map from a page switches to the map tab and leaves the page
 * where it was on its own tab. Inside a page the layout is for a finger
 * (TouchLayoutContext): the desktop controls a page borrows take 44px
 * targets there. The map options and the map's card are the shell's. */

type Playback = ReturnType<typeof usePlayback>

/* The pages that wear the platform's bar. */
type BarPage = Exclude<Page, 'you' | 'now-playing' | 'history' | 'insights' | 'folders'>

const PAGE_TITLE: Record<Exclude<Page, 'now-playing'>, string> = {
  you: 'You',
  settings: 'Settings',
  account: 'Account',
  health: 'Library health',
  insights: 'Insights',
  history: 'History',
  folders: 'Folders and tags',
  trash: 'Trash',
  'worklist:duplicates': 'Possible duplicates',
  'worklist:missing': 'Missing files',
  'worklist:enrichment': 'Enrichment to confirm',
  'worklist:tag-writes': 'Tag writes',
  'worklist:gaps': 'Metadata gaps',
  'worklist:artist-lines': 'Split and joined artists',
}

/** An entry's key among its tab's: one per place on the stack. */
function entryKey(entry: PhoneEntry, index: number): string {
  const what =
    entry.kind === 'page'
      ? entry.page
      : entry.kind === 'node' || entry.kind === 'card'
        ? `${entry.kind}:${entry.id}`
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
  repeatMode: RepeatMode
  onCycleRepeat: () => void
  onShuffleLibrary: () => void
  /** Show a node on the map: the map tab, flown there. */
  onShowOnMap: (id: number) => void
  /** Show nodes on the map: one selected, several lit together (#468). */
  onShowAllOnMap: (ids: number[]) => void
  /** The playing track's page is being dragged down: show what's under it. */
  peeking: boolean
  onPeek: (peeking: boolean) => void
}

export function PhonePages(props: PhonePagesProps) {
  const { place, peeking } = props
  // The gaps list's filter and order. Kept here, under the pages, so they
  // survive the list being popped and pushed again, as the desktop's do.
  const [gapView, setGapView] = useState<GapView>(DEFAULT_GAP_VIEW)
  // What each node's page is called once it has loaded, so a page over it
  // can name it in its back.
  const [titles, setTitles] = useState<ReadonlyMap<string, string>>(new Map())
  const setTitle = (key: string, title: string) => setTitles((was) => (was.get(key) === title ? was : new Map(was).set(key, title)))

  return PHONE_TABS.flatMap((tab) => {
    const stack = place.stacks[tab]
    const pages = pagesOf(stack)
    return pages.map(({ base, top }, i) => {
      const entry = stack[base]!
      if (entry.kind === 'map-options' || entry.kind === 'card') return null
      const key = `${tab}:${entryKey(entry, base)}`
      const under = pages[i - 1]
      const back = under == null ? PHONE_TAB_TITLE[tab] : backName(tab, stack, under.base, titles)
      const showing = tab === place.tab
      const visible = showing && i === pages.length - 1
      // The page under the playing track's, while it's dragged down.
      const peek = showing && peeking && i === pages.length - 2
      return (
        <PageFor
          key={key}
          tab={tab}
          entry={entry}
          shown={stack[top]!}
          back={back}
          visible={visible}
          peek={peek}
          gapView={gapView}
          onGapViewChange={setGapView}
          onTitle={(title) => setTitle(key, title)}
          {...props}
        />
      )
    })
  })
}

function backName(tab: PhoneTab, stack: readonly PhoneEntry[], index: number, titles: ReadonlyMap<string, string>): string {
  const entry = stack[index]!
  if (entry.kind === 'node' || (entry.kind === 'page' && entry.page === 'now-playing')) {
    return titles.get(`${tab}:${entryKey(entry, index)}`) ?? (entry.kind === 'node' ? 'Back' : 'Now playing')
  }
  return titleOf(entry)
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
    case 'card':
      return 'Map'
    case 'node':
      return 'Back'
  }
}

type PageForProps = PhonePagesProps & {
  tab: PhoneTab
  entry: PhoneEntry
  /** The entry the page shows: itself, or the in-place visit on top of it. */
  shown: PhoneEntry
  back: string
  visible: boolean
  peek: boolean
  gapView: GapView
  onGapViewChange: (view: GapView) => void
  onTitle: (title: string) => void
}

function PageFor({ entry, shown, back, visible, peek, ...props }: PageForProps) {
  const openNode = (id: number) => openPhoneNode(id, { push: true })
  const { playback } = props
  switch (entry.kind) {
    case 'node':
    case 'page': {
      if (entry.kind === 'node' || entry.page === 'now-playing') {
        const follows = shown.kind === 'page'
        const playingId = playback.currentTitle != null ? playback.status.currentRecordingNodeId : null
        return (
          <DetailsPage
            nodeId={shown.kind === 'node' ? shown.id : playingId}
            follows={follows}
            back={back}
            visible={visible}
            peek={peek}
            playback={playback}
            repeatMode={props.repeatMode}
            onCycleRepeat={props.onCycleRepeat}
            onShuffleLibrary={props.onShuffleLibrary}
            onShowOnMap={props.onShowOnMap}
            onBack={popPhonePage}
            onOpenNode={openNode}
            onVisit={visitPhoneNodeInPlace}
            onTitle={props.onTitle}
            onOpenHistory={() => pushPhonePage('history')}
            onPeek={props.onPeek}
          />
        )
      }
      return <PagePage page={entry.page} back={back} visible={visible} peek={peek} {...props} />
    }
    case 'favourites':
      return (
        <PhonePage label="Favourites" visible={visible} peek={peek}>
          <BackRow back={back} onBack={popPhonePage} />
          <PageScroller className="px-[16px]">
            <FavouritesView onOpenNode={openNode} />
          </PageScroller>
        </PhonePage>
      )
    case 'playlist':
      return (
        <PhonePage label="Playlist" visible={visible} peek={peek}>
          <Touch>
            <PageScroller className="px-[20px] pt-[8px]">
              <PlaylistPage playlistId={entry.playlistId} onBack={popPhonePage} onFocusNode={openNode} playback={playback} />
            </PageScroller>
          </Touch>
        </PhonePage>
      )
    case 'import':
      return (
        <PhonePage label="Import" visible={visible} peek={peek}>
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
    case 'card':
      return null
  }
}

function Touch({ children }: { children: ReactNode }) {
  return <TouchLayoutContext.Provider value={true}>{children}</TouchLayoutContext.Provider>
}

/* A page that isn't a node: You and its places, or Settings and its
 * children. */
function PagePage({
  page,
  back,
  visible,
  peek,
  ...props
}: Omit<PageForProps, 'entry' | 'shown'> & { page: Exclude<Page, 'now-playing'> }) {
  const openNode = (id: number) => openPhoneNode(id, { push: true })
  switch (page) {
    case 'you':
      return (
        <PhonePage label="You" visible={visible} peek={peek}>
          <BackRow back={back} onBack={popPhonePage} />
          <YouPage
            playback={props.playback}
            onOpenAccount={() => pushPhonePage('account')}
            onOpenHealth={() => pushPhonePage('health')}
            onOpenSettings={() => pushPhonePage('settings')}
            onOpenHistory={() => pushPhonePage('history')}
            onOpenInsights={() => pushPhonePage('insights')}
            onOpenFolders={() => pushPhonePage('folders')}
          />
        </PhonePage>
      )
    case 'history':
      return (
        <PhonePage label="History" visible={visible} peek={peek}>
          <BackRow back={back} onBack={popPhonePage} />
          <HistoryPage playback={props.playback} onOpenNode={openNode} onShowMap={() => selectPhoneTab('map', { clear: true })} />
        </PhonePage>
      )
    case 'insights':
      return (
        <PhonePage label="Insights" visible={visible} peek={peek}>
          <BackRow back={back} onBack={popPhonePage} />
          <InsightsPage settings={props.settings} onOpenNode={openNode} onShowOnMap={props.onShowAllOnMap} />
        </PhonePage>
      )
    case 'folders':
      return (
        <PhonePage label="Folders and tags" visible={visible} peek={peek}>
          <BackRow back={back} onBack={popPhonePage} />
          <FoldersPage onOpenWorklist={(list) => pushPhonePage(`worklist:${list}`)} />
        </PhonePage>
      )
    default:
      return <BarPageFrame page={page} back={back} visible={visible} peek={peek} {...props} />
  }
}

/* ---- Settings and its children ----------------------------------------- */

function BarPageFrame({
  page,
  back,
  visible,
  peek,
  platform,
  settings,
  updateSettings,
  themePreference,
  onSetThemePreference,
  onShowOnMap,
  gapView,
  onGapViewChange,
}: Omit<PageForProps, 'entry' | 'shown'> & { page: BarPage }) {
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
    <PageFrame page={page} platform={platform} back={back} visible={visible} peek={peek}>
      {content}
    </PageFrame>
  )
}

function PageFrame({
  page,
  platform,
  back,
  visible,
  peek,
  children,
}: {
  page: BarPage
  platform: PhonePlatform
  back: string
  visible: boolean
  peek: boolean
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
    <PhonePage label={title} visible={visible} peek={peek}>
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
