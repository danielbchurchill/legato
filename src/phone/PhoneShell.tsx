import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { clearSelection, useSelection } from '../canvas/lasso'
import { useMapModes } from '../canvas/mapModes'
import { usePath } from '../canvas/pathBetween'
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
import { MapBars } from './MapBars'
import { MapOptionsBody, MapOptionsHeader } from './MapOptionsSheet'
import { MapTools } from './MapTools'
import { MiniPlayer } from './MiniPlayer'
import { CARD_GAP, NodeCardSheet } from './NodeCardSheet'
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
  pagesOf,
  popPhonePage,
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
import { usePlayingTrack } from './usePlayingTrack'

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
 * pages (navigation.ts, PhonePages.tsx): a node's details, the playing
 * track's page, a playlist, You and what it holds, Settings and its
 * children. Back walks the tab showing. The map options are a sheet over
 * the map tab, because you watch the map change behind them, and a tap on
 * a node opens its card over the dock (#644), a hold its map actions.
 *
 * The node on top of a tab's stack, a card's or a page's, is the map's
 * selection: opening it selects it, and going back from it selects
 * whatever's under it, or nothing. Switching tabs leaves the selection
 * alone. "Show on the map" from any page shows the map tab with the node's
 * card, leaving the page on its own tab. */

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
  /** Centre the map on a node above something so tall (CanvasHandle): the
   * map's node card (#644). */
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
  onCentreNode,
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
  // Follow along, the queue as a route and the listening trail (#639), the
  // device's: the tool column sets them, and the map App.tsx draws reads them.
  const mapModes = useMapModes()
  const repeatMode = (settings.repeatMode as RepeatMode) || 'off'
  const cycleRepeat = () => void updateSettings({ repeatMode: NEXT_REPEAT_MODE[repeatMode] })

  // The playing track's page (#644): the mini player's cover, its words and
  // a swipe up it all open it, on up next, its first tab.
  const playingPageOpen = top?.kind === 'page' && top.page === 'now-playing'
  const openPlaying = useCallback(() => pushPhonePage('now-playing'), [])
  // With nothing playing there's nothing to show: a reload, or the queue
  // running out.
  const nothingPlaying = playback.currentTitle == null
  useEffect(() => {
    if (playingPageOpen && nothingPlaying) popPhonePage()
  }, [playingPageOpen, nothingPlaying])

  // The mini player folds away while the page on top draws the transport:
  // the playing track's page, or any page whose node is the playing track.
  const playingId = nothingPlaying ? null : playback.status.currentRecordingNodeId
  const withMiniPlayer = !(playingPageOpen || (top?.kind === 'node' && top.id === playingId))
  const dock = withMiniPlayer ? DOCK_WITH_PLAYER : DOCK_ALONE
  // While the playing page is dragged down by its cover, the page under it
  // shows.
  const [peeking, setPeeking] = useState(false)

  // The map shows on its tab with nothing over it but the options' sheet
  // or a node's card.
  const mapOptionsOpen = tab === 'map' && top?.kind === 'map-options'
  const card = tab === 'map' && top?.kind === 'card' ? top : null
  const mapShowing = tab === 'map' && (top == null || mapOptionsOpen || card != null)

  // The path between two and the selection (#640), shown on a phone where
  // a card sits (MapBars.tsx), with nothing over the map's root.
  const path = usePath()
  const selection = useSelection()
  const selecting = mapModes.mode.selecting
  const barsShown = tab === 'map' && top == null && (path != null || selection.length > 0 || selecting)
  const [barsHeight, setBarsHeight] = useState(0)
  const barsReserve = barsShown && barsHeight > 0 ? CARD_GAP + barsHeight : 0
  const leaveSelection = useCallback(() => {
    clearSelection()
    if (mapModes.mode.selecting) mapModes.setMode({ ...mapModes.mode, selecting: false })
  }, [mapModes])

  const safe = useSafeArea()
  const windowSize = useWindowSize()
  const mapTop = safe.top + MAP_CONTROLS_CLEARANCE
  const dockTop = safe.bottom + DOCK_INSET + dock
  // The map keeps what it frames (a path, the playing track it follows)
  // clear of a bar over it, as it does of the dock.
  const layout = useMemo(
    () => phoneShellLayout(windowSize.width, windowSize.height, dockTop + barsReserve, mapTop),
    [windowSize, dockTop, barsReserve, mapTop],
  )

  // The selection follows the node on top of the tab showing, a card's or a
  // page's, as its stack changes, not as tabs switch.
  const topNodeId = top?.kind === 'node' || top?.kind === 'card' ? top.id : null
  const followed = useRef({ tab, topNodeId })
  useEffect(() => {
    const before = followed.current
    followed.current = { tab, topNodeId }
    if (before.tab !== tab || before.topNodeId === topNodeId) return
    onSelectNode(topNodeId)
  }, [tab, topNodeId, onSelectNode])

  // The card centres its node in the map left above it, once it has been
  // measured, and again for another node or the other kind of card.
  // Its height is kept with the card it was measured on, so another card
  // never centres by the last one's.
  const cardKey = card ? `${card.id}:${card.tools ? 'tools' : 'card'}` : null
  const [cardSize, setCardSize] = useState<{ key: string; height: number } | null>(null)
  const cardHeight = cardSize != null && cardSize.key === cardKey ? cardSize.height : null
  const measureCard = useCallback((height: number) => cardKey != null && setCardSize({ key: cardKey, height }), [cardKey])
  const cardBottom = safe.bottom + DOCK_INSET + dock + CARD_GAP
  const centred = useRef<string | null>(null)
  useEffect(() => {
    if (card == null) centred.current = null
    if (card == null || cardHeight == null || centred.current === cardKey) return
    centred.current = cardKey
    onCentreNode(card.id, { bottomInset: cardBottom + cardHeight, topInset: mapTop })
  }, [card, cardKey, cardHeight, cardBottom, mapTop, onCentreNode])

  // A path asked for away from the map (search's command, Insights) shows
  // the map, where it's drawn. One asked for on the map, from a hold's
  // "Path from here to…", is already there.
  const pathKey = path ? `${path.from}:${path.to}` : null
  const pathSeen = useRef(pathKey)
  useEffect(() => {
    if (pathKey === pathSeen.current) return
    pathSeen.current = pathKey
    if (pathKey != null && !mapShowing) selectPhoneTab('map', { clear: true })
  }, [pathKey, mapShowing])

  // "Show on the map": the map tab, its own stack closed so the map shows,
  // with the node's card (which centres it), or several nodes lit and
  // framed together once the switch has drawn.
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
    selectPhoneTab('map', { clear: true })
    if (ids.length === 1) {
      pushPhoneEntry({ kind: 'card', id: ids[0]! })
      return
    }
    toShow.current = ids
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

  // Escape goes back, as back does: a card, a page, the playing track's
  // page. A field, a menu and a dialog answer their own.
  const canGoBack = top != null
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
      pushPhonePage(item)
    }
    return {
      ...commandContext,
      viewMode: 'map',
      actions: {
        ...commandContext.actions,
        setViewMode: (mode) => (mode === 'map' ? showMap() : selectPhoneTab('library')),
        // "Select several" from search shows the map it selects on.
        ...(commandContext.actions.setMapMode
          ? {
              setMapMode: (mode) => {
                if (mode.selecting && !commandContext.mapMode?.selecting) showMap()
                commandContext.actions.setMapMode!(mode)
              },
            }
          : {}),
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
  // "details" on the card: the node's page, or for the playing track, the
  // playing track's page, which follows the music on.
  const openDetails = (id: number) => (id === playingId ? openPlaying() : openPhoneNode(id, { push: true }))
  const openNode = (id: number) => openPhoneNode(id, { push: true })
  const openPlaylist = (playlistId: number) => pushPhoneEntry({ kind: 'playlist', playlistId })
  const rootShows = (t: PhoneTab) => tab === t && top == null
  // Under the playing page while it's dragged down, when it's the tab's
  // only page.
  const rootPeeks = (t: PhoneTab) => tab === t && peeking && pagesOf(place.stacks[t]).length === 1

  return (
    <ShellLayoutContext.Provider value={layout}>
      <AppShell>
        <div
          ref={shellRef}
          data-phone-shell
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
              <MapToolColumn
                mode={mapModes.mode}
                onModeChange={mapModes.setMode}
                onFit={onFitMap}
                dockTop={`calc(env(safe-area-inset-bottom) + ${DOCK_INSET + dock + (card != null && cardHeight != null ? CARD_GAP + cardHeight : barsReserve)}px)`}
              />
            )}
            {barsShown && (
              <MapBars
                bottom={`calc(env(safe-area-inset-bottom) + ${DOCK_INSET + dock + CARD_GAP}px)`}
                onHeight={setBarsHeight}
                path={path}
                selection={selection.length > 0 || selecting ? selection : null}
                settings={settings}
                playback={playback}
                onLeaveSelection={leaveSelection}
              />
            )}
            {/* A tap on a node: its card, 8px above the dock; a hold: its
             * map actions there (#644). */}
            {card != null &&
              (card.tools ? (
                <MapTools
                  key={`tools:${card.id}`}
                  nodeId={card.id}
                  bottom={`calc(env(safe-area-inset-bottom) + ${DOCK_INSET + dock + CARD_GAP}px)`}
                  playback={playback}
                  onHeight={measureCard}
                  onClose={popPhonePage}
                  onDetails={() => openDetails(card.id)}
                />
              ) : (
                <NodeCardSheet
                  key={`card:${card.id}`}
                  nodeId={card.id}
                  bottom={`calc(env(safe-area-inset-bottom) + ${DOCK_INSET + dock + CARD_GAP}px)`}
                  playback={playback}
                  onHeight={measureCard}
                  onClose={popPhonePage}
                  onDetails={() => openDetails(card.id)}
                />
              ))}
          </div>

          {visited.has('library') && (
            <TabRoot label={PHONE_TAB_TITLE.library} visible={rootShows('library')} peek={rootPeeks('library')}>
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
            <TabRoot label={PHONE_TAB_TITLE.search} visible={rootShows('search')} peek={rootPeeks('search')}>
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
            <TabRoot label={PHONE_TAB_TITLE.collections} visible={rootShows('collections')} peek={rootPeeks('collections')}>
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
            repeatMode={repeatMode}
            onCycleRepeat={cycleRepeat}
            onShuffleLibrary={onShuffleLibrary}
            onShowOnMap={(id) => showOnMap([id])}
            onShowAllOnMap={showOnMap}
            peeking={peeking}
            onPeek={setPeeking}
          />

          {/* Over whatever page shows, under the dock, so whatever's
           * buffered can still be paused (#119). */}
          {unreachable && (
            <div className="absolute inset-0 z-[35]">
              <ServerUnreachableOverShell view={unreachable} />
            </div>
          )}
        </div>

        <Dock
          miniPlayer={
            withMiniPlayer ? (
              <MiniPlayer
                playback={playback}
                artist={playingArtist}
                canShuffle={canShuffle}
                onShuffleLibrary={onShuffleLibrary}
                onOpenNowPlaying={openPlaying}
                onOpenUpNext={openPlaying}
              />
            ) : null
          }
          tabBar={<TabBar tab={tab} onSelect={selectTab} />}
        />

        {mapOptionsOpen && <MapOptionsOverMap settings={settings} updateSettings={updateSettings} mapPresets={mapPresets} />}

        {/* #593: a delete from a hold menu or a node's More asks here, over
         * everything. A node's details showing what went go back. */}
        <DeleteMusicHost
          onDeleted={({ recordings, releases }) => {
            const gone = new Set([...recordings, ...releases])
            const now = topPhoneEntry()
            if ((now?.kind === 'node' || now?.kind === 'card') && gone.has(now.id)) popPhonePage()
          }}
        />

        {/* #412: over everything above, every page and card alike. */}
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
