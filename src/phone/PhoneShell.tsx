import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { AppShell } from '../shell/AppShell'
import { ShellLayoutContext, useWindowSize } from '../shell/layout'
import { ServerUnreachableOverShell, type UnreachableView } from '../connect/ServerUnreachable'
import type { AwayNoticeView } from '../connect/useAwayNotice'
import type { MapPresetHistory } from '../hooks/useMapPresetHistory'
import type { Settings } from '../hooks/useSettings'
import type { ThemePreference } from '../hooks/useTheme'
import { DeleteMusicHost } from '../panels/DeleteMusic'
import type { CommandContext } from '../search/commands'
import type { RailItem } from '../shell/panels'
import { NEXT_REPEAT_MODE, type RepeatMode, type usePlayback } from '../playback/usePlayback'
import { usePrefersReducedMotion } from '../ui/usePrefersReducedMotion'
import { AwayNoticeSheet } from './AwayNoticeSheet'
import { DOCK_ALONE, DOCK_INSET, DOCK_WITH_PLAYER, Dock } from './Dock'
import { MAP_CONTROLS_CLEARANCE, MapControls, MapToolColumn } from './MapControls'
import { MapOptionsBody, MapOptionsHeader } from './MapOptionsSheet'
import { MiniPlayer } from './MiniPlayer'
import { NowPlayingScreen } from './NowPlayingScreen'
import { PhoneCollections } from './PhoneCollections'
import { PhoneLibrary } from './PhoneLibrary'
import { TabRoot } from './PhonePage'
import { PhonePages } from './PhonePages'
import { SearchTab } from './PhoneSearch'
import { Sheet } from './Sheet'
import { TabBar } from './TabBar'
import {
  PHONE_TAB_TITLE,
  currentPhonePlace,
  popPhonePage,
  popPhonePageThen,
  pushPhoneEntry,
  pushPhonePage,
  selectPhoneTab,
  topPhoneEntry,
  usePhonePlace,
  type PhoneTab,
} from './navigation'
import { openPhoneNode } from './nodeDetail'
import { phonePlatform, phoneShellLayout } from './phoneLayout'
import { useSafeArea } from './safeArea'
import { usePhoneSearch } from './searchState'
import type { Detent } from './sheetGeometry'
import { usePlayingFrom, usePlayingTrack } from './usePlayingTrack'

/* The phone layout (#389; Legato v4, #643): the desktop app at phone width.
 * Four tabs, map, library, search and collections, each filling the
 * screen, under a floating dock that holds the mini player over the tab
 * row. App.tsx draws this instead of the desktop shell at 600px or
 * narrower, from the same workspace, so crossing the width keeps what's
 * playing, the queue and the selection.
 *
 * The map is the map tab's root, full bleed, with its controls over it.
 * Library, search and collections are pages of their own (PhoneLibrary,
 * PhoneSearch, PhoneCollections), each mounted the first time it's shown
 * and kept, so each keeps its scroll. Each tab has its own stack of pushed
 * pages (navigation.ts, PhonePages.tsx): a node's details, a playlist, You
 * and Settings and its children, up next. Back walks the tab showing.
 * The map options are a sheet over the map tab, because you watch the map
 * change behind them, and Now playing rises over everything.
 *
 * The node on top of a tab's stack is the map's selection: opening a node's
 * details selects it, and going back from them selects whatever's under
 * them, or nothing. Switching tabs leaves the selection alone. "Show on the
 * map" from any page shows the map tab and flies to the node, leaving the
 * page on its own tab. */

type Playback = ReturnType<typeof usePlayback>

type PhoneShellProps = {
  /** The map, full bleed. */
  stage: ReactNode
  /** First run's "Add your music", with no folder yet, in place of the map. */
  firstRun?: ReactNode
  playback: Playback
  /** The playing track's artist from the map's graph. */
  playingArtist: string | null
  canShuffle: boolean
  onShuffleLibrary: () => void
  /** Select a node and fly the map to it. */
  onFocusNode: (id: number) => void
  /** Light several nodes on the map and frame them, selecting nothing
   * (#468's Insights). */
  onFocusNodes: (ids: number[]) => void
  /** Select a node, or nothing, without moving the map. */
  onSelectNode: (id: number | null) => void
  /** Centre the map on a node above something so tall (CanvasHandle): for
   * the map's node card (#644). */
  onCentreNode: (id: number, options: { bottomInset: number; topInset?: number }) => void
  /** Frame the whole map (CanvasHandle.fitMap). */
  onFitMap?: () => void
  /** What search's commands read and run against (#641), as App.tsx builds
   * it for the palette. The phone answers its actions its own way. */
  commandContext: Omit<CommandContext, 'topResult'>
  selectedNodeId: number | null
  settings: Settings
  updateSettings: (partial: Settings) => Promise<void>
  /** The map's layout presets, for the map options sheet. */
  mapPresets: MapPresetHistory
  themePreference: ThemePreference
  onSetThemePreference: (preference: ThemePreference) => void
  /** ⌘K and / ask for search: the workspace's palette state, which the
   * phone answers with its search tab. */
  searchOpen: boolean
  onSearchOpenChange: (open: boolean) => void
  unreachable: UnreachableView | null
  /** #412's away-from-home notice, or null where it never shows. */
  awayNotice?: AwayNoticeView | null
}

export function PhoneShell({
  stage,
  firstRun,
  playback,
  playingArtist,
  canShuffle,
  onShuffleLibrary,
  onFocusNode,
  onFocusNodes,
  onSelectNode,
  onFitMap,
  commandContext,
  settings,
  updateSettings,
  mapPresets,
  themePreference,
  onSetThemePreference,
  searchOpen,
  onSearchOpenChange,
  unreachable,
  awayNotice = null,
}: PhoneShellProps) {
  const place = usePhonePlace()
  const { tab } = place
  const top = topPhoneEntry(place)
  const platform = useMemo(() => phonePlatform(), [])
  const reduced = usePrefersReducedMotion()

  // A tab's root mounts the first time it's shown, and stays.
  const [visited, setVisited] = useState<ReadonlySet<PhoneTab>>(() => new Set([tab]))
  if (!visited.has(tab)) setVisited(new Set(visited).add(tab))

  // The query stays while the tab's away, so coming back finds it.
  const search = usePhoneSearch(visited.has('search'))
  const searchInput = useRef<HTMLInputElement>(null)

  const track = usePlayingTrack(playback, playingArtist)
  const playingFrom = usePlayingFrom(playback, track.album)
  const repeatMode = (settings.repeatMode as RepeatMode) || 'off'
  const cycleRepeat = () => void updateSettings({ repeatMode: NEXT_REPEAT_MODE[repeatMode] })

  // Now playing stays mounted while it slides away.
  const nowPlayingOpen = top?.kind === 'page' && top.page === 'now-playing'
  const [nowPlayingShown, setNowPlayingShown] = useState(nowPlayingOpen)
  if (nowPlayingOpen && !nowPlayingShown) setNowPlayingShown(true)
  const openNowPlaying = useCallback(() => pushPhonePage('now-playing'), [])
  const openUpNext = useCallback(() => pushPhonePage('up-next'), [])
  // With nothing playing there's nothing to show: a reload, or the queue
  // running out.
  const nothingPlaying = playback.currentTitle == null
  useEffect(() => {
    if (nowPlayingOpen && nothingPlaying) popPhonePage()
  }, [nowPlayingOpen, nothingPlaying])

  // The mini player folds away while up next, which has the full transport,
  // is showing: the playing track's page, until #644 builds it.
  const withMiniPlayer = !(top?.kind === 'page' && top.page === 'up-next')
  const dock = withMiniPlayer ? DOCK_WITH_PLAYER : DOCK_ALONE

  const safe = useSafeArea()
  const windowSize = useWindowSize()
  const mapTop = safe.top + MAP_CONTROLS_CLEARANCE
  const dockTop = safe.bottom + DOCK_INSET + dock
  const layout = useMemo(() => phoneShellLayout(windowSize.width, windowSize.height, dockTop, mapTop), [windowSize, dockTop, mapTop])

  // The map shows on its tab with nothing over it but the options' sheet.
  const mapOptionsOpen = tab === 'map' && top?.kind === 'map-options'
  const mapShowing = tab === 'map' && (top == null || mapOptionsOpen)

  // The selection follows the node on top of the tab showing, as its stack
  // changes, not as tabs switch.
  const topNodeId = top?.kind === 'node' ? top.id : null
  const followed = useRef({ tab, topNodeId })
  useEffect(() => {
    const before = followed.current
    followed.current = { tab, topNodeId }
    if (before.tab !== tab || before.topNodeId === topNodeId) return
    onSelectNode(topNodeId)
  }, [tab, topNodeId, onSelectNode])

  // "Show on the map": the map tab, its own stack closed so the map shows,
  // then the map flies, once the switch has drawn and the selection above
  // has followed it.
  const toShow = useRef<readonly number[] | null>(null)
  const [showAsked, setShowAsked] = useState(0)
  useEffect(() => {
    const ids = toShow.current
    if (ids == null || !mapShowing) return
    toShow.current = null
    if (ids.length === 1) onFocusNode(ids[0]!)
    else onFocusNodes([...ids])
  }, [showAsked, mapShowing, onFocusNode, onFocusNodes])
  const showOnMap = useCallback((ids: readonly number[]) => {
    toShow.current = ids
    selectPhoneTab('map', { clear: true })
    setShowAsked((n) => n + 1)
  }, [])

  // The tabs. A tap on the selected one scrolls what it shows to its top,
  // or fits the map.
  const shellRef = useRef<HTMLDivElement>(null)
  const selectTab = (next: PhoneTab) => {
    if (next === tab) {
      if (mapShowing) onFitMap?.()
      else {
        const scroller = shellRef.current?.querySelector<HTMLElement>('[data-phone-visible] [data-tab-scroller]')
        scroller?.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' })
      }
      return
    }
    // The search field takes the focus in the tap that shows it, so a phone
    // brings its keyboard up: iOS only does that for a focus inside the tap.
    flushSync(() => selectPhoneTab(next))
    if (next === 'search' && currentPhonePlace().stacks.search.length === 0) searchInput.current?.focus()
  }
  const selectTabRef = useRef(selectTab)
  selectTabRef.current = selectTab

  // ⌘K or / on a phone with a keyboard opens the search tab.
  useEffect(() => {
    if (!searchOpen) return
    onSearchOpenChange(false)
    if (currentPhonePlace().tab === 'search') searchInput.current?.focus()
    else selectTabRef.current('search')
  }, [searchOpen, onSearchOpenChange])

  // Escape goes back, as back does. A field, a menu and a dialog answer
  // their own; Now playing closes itself.
  const canGoBack = top != null && !nowPlayingOpen
  useEffect(() => {
    if (!canGoBack) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      const el = document.activeElement
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return
      if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]')) return
      e.preventDefault()
      popPhonePage()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [canGoBack])

  // Search's commands (#641), with the phone's own answers to what they
  // ask: the desktop's view switch and rail panels are tabs and pages here.
  // The map is a tab away whatever shows, so the map's own commands apply,
  // as on the desktop's map: "Fit the map" and "Map options" are listed,
  // "Go to the map" isn't. Each that shows something goes where it is.
  const phoneCommands = useMemo((): Omit<CommandContext, 'topResult'> => {
    const showMap = () => selectPhoneTab('map', { clear: true })
    const openOnPhone = (item: RailItem) => {
      if (item === 'collections') return selectPhoneTab('collections')
      // History is reached from You (#644).
      pushPhonePage(item === 'history' ? 'you' : item)
    }
    return {
      ...commandContext,
      viewMode: 'map',
      actions: {
        ...commandContext.actions,
        setViewMode: (mode) => (mode === 'map' ? showMap() : selectPhoneTab('library')),
        openLeft: openOnPhone,
        fitMap: () => {
          showMap()
          onFitMap?.()
        },
        openMapOptions: () => {
          showMap()
          pushPhoneEntry({ kind: 'map-options' })
        },
      },
    }
  }, [commandContext, onFitMap])

  const openYou = () => pushPhonePage('you')
  const openNode = (id: number) => openPhoneNode(id, { push: true })
  const openPlaylist = (playlistId: number) => pushPhoneEntry({ kind: 'playlist', playlistId })
  const rootShows = (t: PhoneTab) => tab === t && top == null

  return (
    <ShellLayoutContext.Provider value={layout}>
      <AppShell>
        {/* Under Now playing, everything is out of reach. */}
        <div
          ref={shellRef}
          data-phone-shell
          inert={nowPlayingOpen}
          className="absolute inset-0"
          style={{ '--dock-height': `${dock}px` } as CSSProperties}
        >
          {/* The map tab's root: the map, full bleed, under everything. */}
          <div className="absolute inset-0" inert={!mapShowing} aria-hidden={!mapShowing || undefined}>
            {stage}
            {/* Between the controls over the map and the dock, so nothing of
             * it starts under either. */}
            {firstRun != null && (
              <div className="absolute inset-x-0" style={{ top: mapTop, bottom: dockTop }}>
                {firstRun}
              </div>
            )}
            <MapControls
              settings={settings}
              updateSettings={updateSettings}
              onOpenMapOptions={() => pushPhoneEntry({ kind: 'map-options' })}
              onOpenYou={openYou}
            />
            {stage != null && onFitMap && (
              <MapToolColumn onFit={onFitMap} dockTop={`calc(env(safe-area-inset-bottom) + ${DOCK_INSET + dock}px)`} />
            )}
          </div>

          {visited.has('library') && (
            <TabRoot label={PHONE_TAB_TITLE.library} visible={rootShows('library')}>
              <PhoneLibrary
                onOpenNode={openNode}
                playback={playback}
                noLibrary={firstRun != null}
                onShowMap={() => selectPhoneTab('map', { clear: true })}
                onOpenYou={openYou}
              />
            </TabRoot>
          )}
          {visited.has('search') && (
            <TabRoot label={PHONE_TAB_TITLE.search} visible={rootShows('search')}>
              <SearchTab
                search={search}
                playback={playback}
                inputRef={searchInput}
                onOpenYou={openYou}
                onOpenNode={openNode}
                onOpenPlaylist={openPlaylist}
                commandContext={phoneCommands}
              />
            </TabRoot>
          )}
          {visited.has('collections') && (
            <TabRoot label={PHONE_TAB_TITLE.collections} visible={rootShows('collections')}>
              <PhoneCollections onOpenYou={openYou} />
            </TabRoot>
          )}

          <PhonePages
            place={place}
            platform={platform}
            settings={settings}
            updateSettings={updateSettings}
            themePreference={themePreference}
            onSetThemePreference={onSetThemePreference}
            playback={playback}
            track={track}
            playingFrom={playingFrom}
            repeatMode={repeatMode}
            onCycleRepeat={cycleRepeat}
            onShuffleLibrary={onShuffleLibrary}
            onOpenNowPlaying={openNowPlaying}
            onShowOnMap={(id) => showOnMap([id])}
            onShowAllOnMap={showOnMap}
          />

          {/* Over whatever page shows, under the dock, so whatever's
           * buffered can still be paused (#119). */}
          {unreachable && (
            <div className="absolute inset-0 z-[35]">
              <ServerUnreachableOverShell view={unreachable} />
            </div>
          )}
        </div>

        <div inert={nowPlayingOpen}>
          <Dock
            miniPlayer={
              withMiniPlayer ? (
                <MiniPlayer
                  playback={playback}
                  artist={playingArtist}
                  canShuffle={canShuffle}
                  onShuffleLibrary={onShuffleLibrary}
                  onOpenNowPlaying={openNowPlaying}
                  onOpenUpNext={openUpNext}
                />
              ) : null
            }
            tabBar={<TabBar tab={tab} onSelect={selectTab} />}
          />
        </div>

        {mapOptionsOpen && <MapOptionsOverMap settings={settings} updateSettings={updateSettings} mapPresets={mapPresets} />}

        {/* Each way out closes it first, a back in the history, and only
         * then goes on: opening a node adds an entry of its own. */}
        {nowPlayingShown && (
          <div className="absolute inset-0 z-50">
            <NowPlayingScreen
              open={nowPlayingOpen}
              onClose={popPhonePage}
              onClosed={() => setNowPlayingShown(false)}
              playback={playback}
              track={track}
              from={playingFrom}
              platform={platform}
              repeatMode={repeatMode}
              onCycleRepeat={cycleRepeat}
              onShowOnMap={(id) => popPhonePageThen(() => showOnMap([id]))}
              onOpenNode={(id) => popPhonePageThen(() => openPhoneNode(id, { push: true }))}
              onOpenUpNext={() => popPhonePageThen(openUpNext)}
            />
          </div>
        )}

        {/* #593: a delete from a hold menu or a node's More asks here, over
         * everything. A node's details showing what went go back. */}
        <DeleteMusicHost
          onDeleted={({ recordings, releases }) => {
            const gone = new Set([...recordings, ...releases])
            const now = topPhoneEntry()
            if (now?.kind === 'node' && gone.has(now.id)) popPhonePage()
          }}
        />

        {/* #412: over everything above, a page and Now playing alike. */}
        {awayNotice && <AwayNoticeSheet view={awayNotice} playback={playback} track={track} />}
      </AppShell>
    </ShellLayoutContext.Provider>
  )
}

/* The map options (#467): the one sheet left, over the map tab and its
 * dock, so the map they change shows above them. It opens at medium; a drag
 * down past it, a tap on the dim, Done and back all close it. */
function MapOptionsOverMap({
  settings,
  updateSettings,
  mapPresets,
}: {
  settings: Settings
  updateSettings: (partial: Settings) => Promise<void>
  mapPresets: MapPresetHistory
}) {
  const [detent, setDetent] = useState<Detent>('medium')
  return (
    <div className="pointer-events-none absolute inset-0 z-[45]">
      <Sheet
        label="Map options"
        detent={detent}
        onDetentChange={(next) => (next === 'peek' ? popPhonePage() : setDetent(next))}
        header={<MapOptionsHeader onDone={popPhonePage} />}
      >
        <MapOptionsBody settings={settings} updateSettings={updateSettings} mapPresets={mapPresets} />
      </Sheet>
    </div>
  )
}
