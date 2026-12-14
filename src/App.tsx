import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Centered } from './shell/Centered'
import { CloseNotice } from './shell/CloseNoticeDialog'
import { useServerReady, type ServerStatus } from './hooks/useServerReady'
import { ServerUpdateNotice, UpdateOfferProvider } from './shell/ServerUpdateNotice'
import { ToastProvider } from './ui/Toast'
import { useWsEvent } from './hooks/useWs'
import Canvas, { type CanvasHandle } from './canvas/Canvas'
import { GraphDataProvider } from './canvas/graphData'
import { useMapModeKeys, useMapModes } from './canvas/mapModes'
import { useOutwardStation } from './canvas/outward'
import { useGraph } from './canvas/graphContext'
import { resolveEdgeColorOverrides } from './canvas/edgeTypes'
import { resolveNodeSizeMultipliers } from './canvas/nodeTypes'
import { resolveEdgeWidthScale } from './canvas/edgeWidth'
import type { PlayerRow } from './canvas/mapChromeGeometry'
import { NEXT_REPEAT_MODE, usePlayback } from './playback/usePlayback'
import { useNativeMediaControls } from './playback/nativeMediaControls'
import { AppShell } from './shell/AppShell'
import { Rail } from './shell/Rail'
import { ConnectionIndicator } from './shell/ConnectionIndicator'
import { Capsule, type ViewMode } from './shell/Capsule'
import { IdlePlayer, Player } from './shell/Player'
import { LeftPanel, RightPanel } from './shell/SidePanel'
import { ShellLayoutContext, computeShellLayout, useWindowSize } from './shell/layout'
import { useAfterPanelResize, usePanelWidths } from './shell/panelWidths'
import { railOwner, type LeftView, type RailItem } from './shell/panels'
import { MapOptions } from './panels/MapOptions'
import { isSharedMapSetting, mapSwitchOn } from './panels/mapOptionSettings'
import { CollectionsPanel } from './panels/CollectionsPanel'
import { HealthPanel } from './panels/HealthPanel'
import { InsightsPanel } from './panels/InsightsPanel'
import { HistoryPanel } from './panels/HistoryPanel'
import { useMapDraws, useShownRoles } from './panels/mapShow'
import { SettingsPanel } from './panels/SettingsPanel'
import { AccountPanel } from './panels/AccountPanel'
import { DetailsPanel } from './panels/details/DetailsPanel'
import { DetailsPanelOpenContext } from './panels/details/detailsPanelContext'
import { useDetailsPanel } from './panels/details/useDetailsPanel'
import { performer, useNodeDetail } from './panels/useNodeDetail'
import { SearchPalette } from './search/SearchPalette'
import type { CommandContext } from './search/commands'
import { API_BASE, DEFAULT_SERVER_ORIGIN, SERVER_ORIGIN } from './config/serverHost'
import { useSettings } from './hooks/useSettings'
import { useTheme, type ResolvedTheme, type ThemePreference } from './hooks/useTheme'
import { useMapPresetHistory } from './hooks/useMapPresetHistory'
import type { ReplayGainMode, RepeatMode } from './playback/usePlayback'
import { LibraryView } from './library/LibraryView'
import { AddMusic } from './library/AddMusic'
import { useLookupsNotice } from './library/useLookupsNotice'
import { useAuth } from './auth/useAuth'
import { OwnerGate } from './auth/OwnerGate'
import { AccountContext, useAccount } from './auth/accountContext'
import { Button } from './ui/Button'
import { ErrorBoundary, RenderError } from './ui/ErrorBoundary'
import { useCoverColor, withAlpha } from './ui/coverColor'
import { LAUNCHED_OFFLINE } from './pwa/register'
import { ConnectScreen } from './connect/ConnectScreen'
import { useLegatoRenewal, useRelayTicketRenewal } from './connect/hooks'
import { useLegatoLinkReturn } from './connect/useLegatoLinkReturn'
import { useLegatoConnectReturn } from './connect/useLegatoConnectReturn'
import { OPEN_CONNECT_EVENT, openConnectScreen, type ConnectReason } from './connect/openConnect'
import { ServerUnreachableOverShell, ServerUnreachableWindow, type UnreachableView } from './connect/ServerUnreachable'
import { describeOutage, inferReason, outageFooter } from './connect/unreachable'
import { useConnectionPath } from './connect/connectionPath'
import { serverPathOf } from './connect/serverPath'
import { useReconnectEpoch } from './connect/reconnect'
import { UnreachableContext, useUnreachableInShell, type UnreachableSurface } from './connect/unreachableSurface'
import { IS_TAURI } from './config/runtime'
import { useInstallOffer } from './pwa/installOffer'
import { useCoverChanges } from './ui/coverVersion'
import { usePhoneLayout } from './phone/phoneLayout'
import { PhoneShell } from './phone/PhoneShell'
import { closePhoneNode, holdPhoneNode, openPhoneNode } from './phone/nodeDetail'
import { useAwayNotice, useNoticeAnnouncement, useWhereaboutsFeed } from './connect/useAwayNotice'
import { AwayNoticeDialog } from './connect/AwayNoticeDialog'
import { ImportMusic } from './library/importMusic/ImportMusic'
import { DeleteMusicHost } from './panels/DeleteMusic'
import { NoticeAnnouncer } from './connect/AwayNoticeParts'

/* "Shuffle library" queues this many tracks at most. The whole library would
 * mean resolving thousands of files before the first note; a few hundred is
 * hours of music and resolves at once. */
const SHUFFLE_LIBRARY_SIZE = 500

// How long "loading library…" waits to ask for the library's folders again
// when the answer didn't come, or wasn't a list.
const LIBRARY_ROOTS_RETRY_MS = 3000

const PANEL_LABEL: Record<RailItem, string> = {
  collections: 'Collections',
  history: 'History',
  health: 'Library health',
  insights: 'Insights',
  settings: 'Settings',
  account: 'Account',
}

function shuffled<T>(items: T[]): T[] {
  const out = [...items]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

// A right-hand panel that fails to draw says so and leaves the rest of the
// window running.
const panelError = (error: Error, reset: () => void) => (
  <RenderError title="This panel couldn't be drawn." error={error} action={<Button onClick={reset}>try again</Button>} />
)

function isTypingTarget(el: Element | null): boolean {
  if (!el) return false
  if (['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON'].includes(el.tagName)) return true
  return (el as HTMLElement).isContentEditable
}

// Whether the server has a music folder: true or false from a list, null
// from anything else. A 401 or a 500 answers with an error object, and
// taking that for "no folders" would put "Add your music" over a real
// library.
async function readHasLibrary(): Promise<boolean | null> {
  const roots: unknown = await fetch(`${API_BASE}/library-roots`)
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null)
  return Array.isArray(roots) ? roots.length > 0 : null
}

// Every way a scan reports itself. Adding a folder starts one, so any of
// these says there's a folder now, whatever became of its scan.
const SCAN_EVENTS = ['scan:progress', 'scan:done', 'scan:error', 'scan:paused', 'scan:canceled']

// The shell is the front door, first run included: with no music folder
// yet, its stage asks for one.
function MainApp() {
  // #136: per-device theme, applied (and kept applied) by the hook itself.
  // resolvedTheme threads down only to the places that swap a whole asset
  // (the logo) or have to repaint WebGL (the map).
  const theme = useTheme()
  const [hasLibrary, setHasLibrary] = useState<boolean | null>(null)
  const known = useRef(false)
  // #119: again after an outage, so a load it broke doesn't leave "loading
  // library…" up for good, and folders added elsewhere meanwhile show.
  const reconnects = useReconnectEpoch()

  useEffect(() => {
    let cancelled = false
    let retry: ReturnType<typeof setTimeout> | undefined
    const load = () => {
      void readHasLibrary().then((has) => {
        if (cancelled) return
        if (has !== null) {
          known.current = true
          setHasLibrary(has)
        } else if (!known.current) {
          // Nothing to show until it's known: ask again, rather than leave
          // "loading library…" up for good.
          retry = setTimeout(load, LIBRARY_ROOTS_RETRY_MS)
        }
      })
    }
    load()
    return () => {
      cancelled = true
      clearTimeout(retry)
    }
  }, [reconnects])

  // #528: the stage's own "Add your music" button was the only thing that
  // told this there's a library now. A first folder added from Settings,
  // which sits open beside that button, or from another device, said
  // nothing here. The graph still arrived, so search found the tracks and
  // they played, while the stage went on asking for music until a restart.
  // So while there's no library, a scan event means ask again. With one,
  // this listens for nothing and holds no socket.
  const asking = useRef(false)
  useWsEvent(hasLibrary === false ? SCAN_EVENTS : [], () => {
    // Progress comes many times a second; one answer is enough.
    if (asking.current) return
    asking.current = true
    void readHasLibrary().then((has) => {
      asking.current = false
      if (has) setHasLibrary(true)
    })
  })

  if (hasLibrary === null) return <Centered>loading library…</Centered>

  return (
    <GraphDataProvider>
      <Workspace
        hasLibrary={hasLibrary}
        onLibraryAdded={() => setHasLibrary(true)}
        resolvedTheme={theme.resolvedTheme}
        themePreference={theme.preference}
        onSetThemePreference={theme.setPreference}
      />
    </GraphDataProvider>
  )
}

/* Everything on screen once there's a library: the stage (map or library),
 * and the shell floating over it — rail, capsule, the two side panels, the
 * player and the search palette. This owns which of those are open; each
 * one owns what's inside it. */
function Workspace({
  hasLibrary,
  onLibraryAdded,
  resolvedTheme,
  themePreference,
  onSetThemePreference,
}: {
  hasLibrary: boolean
  onLibraryAdded: () => void
  resolvedTheme: ResolvedTheme
  themePreference: ThemePreference
  onSetThemePreference: (preference: ThemePreference) => void
}) {
  const graph = useGraph()
  const account = useAccount()
  const unreachable = useUnreachableInShell()
  const [selectedNodeId, setSelectedNodeId] = useState<number | null>(null)
  const [leftView, setLeftView] = useState<LeftView | null>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  // #467: another device's change to the map options shows here live.
  const { settings, loaded: settingsLoaded, updateSettings } = useSettings({ live: isSharedMapSetting })
  // #127: held here rather than inside the map options popover, which
  // unmounts whenever it closes; its undo also answers Cmd/Ctrl+Z below.
  const mapPresets = useMapPresetHistory(settings, updateSettings)
  // #126: the map/library switch persists like every other settings toggle.
  const viewMode = (settings.viewMode as ViewMode) || 'map'
  const replaygainMode = (settings.replaygainMode as ReplayGainMode) || 'track'
  // #125: repeat is a persisted player setting; shuffle is per-queue and
  // lives inside usePlayback.
  const repeatMode = (settings.repeatMode as RepeatMode) || 'off'
  const playback = usePlayback(replaygainMode, repeatMode)
  // #640: play outward tops its queue up as tracks play, in either view.
  useOutwardStation(playback)
  useLookupsNotice()
  // #131: media keys and the OS's now-playing widget for native playback.
  // The browser's lock screen is usePlayback's own (mediaSession.ts).
  useNativeMediaControls({
    enabled: IS_TAURI,
    status: playback.status,
    title: playback.currentTitle,
    controls: {
      play: playback.resume,
      pause: playback.pause,
      next: playback.next,
      previous: playback.previous,
      seek: playback.seek,
      stop: playback.stop,
    },
  })
  // #412: the server's home/away answer for this device, and the notice it
  // brings when a device on Tailscale leaves home still streaming originals.
  // Never in the desktop app, which plays files from disk.
  useWhereaboutsFeed()
  const [awayAnnouncement, announceAway] = useNoticeAnnouncement()
  const awayNotice = useAwayNotice(playback, announceAway)
  // #128: the install offer, shown once after the first track plays. Over
  // plain http it says why there's none instead (#316).
  useInstallOffer()
  // #461: a cover changed on another device shows here without a reload.
  useCoverChanges()
  const canvasRef = useRef<CanvasHandle>(null)

  const windowSize = useWindowSize()
  // #389: at phone width the same workspace draws the phone layout instead.
  const phone = usePhoneLayout()
  // Legato v4 (#639): follow along, the queue as a route and the listening
  // trail, the device's (canvas/mapModes.ts). Both maps have them: the
  // desktop's toolbar and the phone's tool column set them (#644).
  const mapModes = useMapModes()
  const mapMode = mapModes.mode
  const playerVisible = playback.currentTitle != null
  // #634: the widths the side panels were dragged to, on this device.
  const panelWidths = usePanelWidths()
  // Legato v4 (#635): the right panel is the details of one node, the
  // playing track or one it's pinned to (panels/details/useDetailsPanel.ts).
  const details = useDetailsPanel(playback.status.currentRecordingNodeId, playerVisible)
  const layout = useMemo(
    () =>
      computeShellLayout(windowSize.width, windowSize.height, {
        leftOpen: leftView != null,
        rightOpen: details.open,
        panelWidths,
      }),
    [windowSize.width, windowSize.height, leftView, details.open, panelWidths],
  )

  // #46 "rebuild map": the server reseeds every node; a full Canvas remount
  // is the simplest way to show it, since the live graph sync deliberately
  // never moves a node it already tracks. The remount waits for a refetch
  // (#274): the graph data lives above the map, and a map remounted on the
  // old data would reopen on the saved layout the rebuild just cleared.
  const [rebuildEpoch, setRebuildEpoch] = useState(0)
  const refetchGraph = graph.refetch
  useWsEvent(['layout:rebuilt'], () => {
    const remount = () => setRebuildEpoch((e) => e + 1)
    void refetchGraph().then(remount, remount)
  })

  const dimOnHoverEnabled = settings.hoverDimEnabled !== 'false'
  const reducedMotionForced = settings.reducedMotionForced === 'true'

  // CSS motion has no access to a React setting, so the force-on override
  // is mirrored onto the root element for index.css to match against.
  useEffect(() => {
    if (reducedMotionForced) document.documentElement.dataset.reducedMotion = 'true'
    else delete document.documentElement.dataset.reducedMotion
  }, [reducedMotionForced])

  // Map options — read live by Canvas's reducers. Memoised so their
  // identity only changes when the settings they come from do.
  const showArtists = settings.showArtists !== 'false'
  const showReleases = settings.showReleases !== 'false'
  const showTracks = settings.showTracks !== 'false'
  const shownRoles = useShownRoles(settings)
  const mapDraws = useMapDraws(settings)
  const showArtistLabels = settings.showArtistLabels !== 'false'
  const showCreditLabels = settings.showCreditLabels !== 'false'
  const colourEdgesByType = mapSwitchOn(settings, 'colourEdgesByType')
  const edgeColorOverrides = useMemo(() => resolveEdgeColorOverrides(settings), [settings])
  const nodeSizeMultipliers = useMemo(() => resolveNodeSizeMultipliers(settings), [settings])
  const edgeWidthScale = resolveEdgeWidthScale(settings)
  const nodesLocked = settings.nodePositionsLocked === 'true'
  const forceCenterStrength = Number(settings.forceCenterStrength ?? '0.03')
  const forceRepelStrength = Number(settings.forceRepelStrength ?? '150')
  const forceLinkStrength = Number(settings.forceLinkStrength ?? '0.15')
  const linkDistance = Number(settings.linkDistance ?? '80')

  // A saved output device is applied on launch and on any change; Rust
  // falls back to the default device if the saved one is gone.
  useEffect(() => {
    if (settings.audioDevice) void playback.setAudioDevice(settings.audioDevice)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.audioDevice])

  const playingNodeId = playback.status.currentRecordingNodeId
  const playingArtist = playingNodeId != null ? (graph.byId.get(playingNodeId)?.subtitle ?? null) : null
  // #451: the player bar's artist line opens the artist. The graph's
  // subtitle names them, but only the track's own edges say which node they
  // are, so the bar reads the track once per track. The phone's shell reads
  // its own (usePlayingTrack).
  const { node: playingDetail } = useNodeDetail(!phone && playerVisible ? playingNodeId : null)
  const playingArtistId = playingDetail != null && playingDetail.id === playingNodeId ? (performer(playingDetail)?.other_id ?? null) : null

  const shuffleLibrary = useCallback(() => {
    const tracks = graph.nodes.filter((n) => n.type === 'recording')
    if (tracks.length === 0) return
    void playback.playLibrary(
      shuffled(tracks)
        .slice(0, SHUFFLE_LIBRARY_SIZE)
        .map((n) => ({ id: n.id, title: n.title })),
    )
  }, [graph.nodes, playback])

  const { openNode: openDetails, follow: followInDetails } = details

  // Every "go to this" in the app — a search result, a worklist row, the
  // player's artist — lands here. On the map that means select and fly: the
  // card shows the selection, or the details panel when it's open. In the
  // library there's no card to show, so the details panel opens instead.
  const focusNode = useCallback(
    (id: number) => {
      if (viewMode === 'map') {
        setSelectedNodeId(id)
        followInDetails(id)
        canvasRef.current?.flyToNode(id)
      } else {
        openDetails(id)
      }
    },
    [viewMode, openDetails, followInDetails],
  )

  // #634: the camera holds still while a panel's edge is dragged. Once it's
  // let go, a selected node left under the glass is flown to, once.
  useAfterPanelResize(() => {
    if (viewMode === 'map' && selectedNodeId != null) canvasRef.current?.revealNode(selectedNodeId)
  })

  const toggleRail = (item: RailItem) => setLeftView((current) => (railOwner(current) === item ? null : { kind: item }))

  // A selection on the map shows in the details panel while it's open. The
  // panel is pinned, not a view of the selection, so clearing the selection
  // leaves it where it is.
  const selectNode = (id: number | null) => {
    setSelectedNodeId(id)
    if (id != null) followInDetails(id)
  }

  // #468: "show on map" from Insights. One node is selected and flown to, as
  // every other "show on map" is. Several are lit together and framed, with
  // nothing selected (CanvasHandle.focusNodes): a bridge and the artists it
  // links, a family, a path. From the library view the map opens first, and
  // the set is lit once the map has drawn it.
  const pendingFocus = useRef<number[] | null>(null)
  const showOnMap = useCallback(
    (ids: number[]) => {
      if (ids.length === 0) return
      if (viewMode !== 'map') void updateSettings({ viewMode: 'map' })
      if (ids.length === 1) {
        setSelectedNodeId(ids[0]!)
        followInDetails(ids[0]!)
        canvasRef.current?.flyToNode(ids[0]!)
        return
      }
      setSelectedNodeId(null)
      if (viewMode === 'map') canvasRef.current?.focusNodes(ids)
      else pendingFocus.current = ids
    },
    [viewMode, updateSettings, followInDetails],
  )
  useEffect(() => {
    if (viewMode !== 'map' || pendingFocus.current == null) return
    const ids = pendingFocus.current
    let frames = 0
    let handle = 0
    // The map mounts, then draws its graph: a frame or two, up to two
    // seconds on a large library.
    const attempt = () => {
      if (canvasRef.current?.focusNodes(ids) || ++frames > 120) pendingFocus.current = null
      else handle = requestAnimationFrame(attempt)
    }
    handle = requestAnimationFrame(attempt)
    return () => cancelAnimationFrame(handle)
  }, [viewMode])

  // #389, #644: on the phone a tap on a node opens its card over the dock,
  // which selects it (PhoneShell), and a tap on the empty map closes it.
  const selectOnPhoneMap = (id: number | null) => {
    if (id != null) openPhoneNode(id)
    else if (!closePhoneNode()) selectNode(null)
  }

  // #641: what search's commands read and run against. The palette adds
  // its top result. The map's modes (#639) are there on both, so their
  // commands show in the phone's search tab too.
  const setMapMode = mapModes.setMode
  const stopPlayback = playback.stop
  const commandContext = useMemo(
    (): Omit<CommandContext, 'topResult'> => ({
      viewMode,
      playingNode: playingNodeId != null ? (graph.byId.get(playingNodeId) ?? null) : null,
      selectedNode: selectedNodeId != null ? (graph.byId.get(selectedNodeId) ?? null) : null,
      theme: resolvedTheme,
      layoutLocked: nodesLocked,
      ...(mapMode ? { mapMode } : {}),
      actions: {
        setViewMode: (mode) => void updateSettings({ viewMode: mode }),
        openLeft: (item) => setLeftView({ kind: item }),
        shuffleLibrary,
        fitMap: () => canvasRef.current?.fitMap(),
        openMapOptions: () => canvasRef.current?.openMapOptions(),
        setTheme: onSetThemePreference,
        setLayoutLocked: (locked) => void updateSettings({ nodePositionsLocked: String(locked) }),
        ...(mapMode ? { setMapMode } : {}),
        // "Stop" (#670) shows while the player has something loaded.
        ...(playerVisible ? { stop: () => void stopPlayback() } : {}),
      },
    }),
    [
      viewMode,
      playingNodeId,
      selectedNodeId,
      graph.byId,
      resolvedTheme,
      nodesLocked,
      mapMode,
      setMapMode,
      updateSettings,
      shuffleLibrary,
      onSetThemePreference,
      playerVisible,
      stopPlayback,
    ],
  )

  // F, R and T on the desktop's map, while no field has the focus.
  useMapModeKeys(mapModes.mode, setMapMode, !phone && viewMode === 'map' && hasLibrary && !searchOpen)

  // Escape unwinds one layer at a time: the right panel, then the
  // selection, then the left panel. The search palette and dialogs own
  // their own Escape and stop it before it gets here.
  const escapeRef = useRef<() => void>(() => {})
  escapeRef.current = () => {
    if (details.open) details.close()
    else if (selectedNodeId != null) setSelectedNodeId(null)
    else if (leftView != null) setLeftView(null)
  }

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      // #119: the connect screen covers the whole shell, and nothing under
      // it answers the keyboard, ⌘K included. The unreachable state sits
      // under the player on purpose, so buffered audio can still be paused:
      // under it, only what would open something it covers is held back.
      if (document.querySelector('[data-connect-screen]')) return
      // ⌘K / Ctrl-K opens search from anywhere, mid-typing included — it's
      // the one shortcut whose whole point is not having to go find a field.
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        if (!unreachable) setSearchOpen(true)
        return
      }
      if (searchOpen || e.defaultPrevented) return
      if (document.querySelector('[role="dialog"][aria-modal="true"], [role="alertdialog"]')) return

      // #127: the map's session undo. Yields to real text editing only —
      // a focused button must not swallow "click a preset, Cmd+Z it".
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'z') {
        const el = document.activeElement as HTMLElement | null
        const editingText = el?.tagName === 'INPUT' || el?.tagName === 'TEXTAREA' || el?.isContentEditable === true
        if (!editingText) {
          e.preventDefault()
          mapPresets.undo()
        }
        return
      }

      if (e.key === 'Escape') {
        if (document.activeElement && isTypingTarget(document.activeElement) && document.activeElement.tagName !== 'BUTTON') return
        escapeRef.current()
        return
      }

      // #641: ⌘, (Ctrl+, off a Mac) opens Settings, as the command says.
      // A focused button doesn't stop it; a field does.
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key === ',') {
        const el = document.activeElement
        if (el?.tagName !== 'BUTTON' && isTypingTarget(el)) return
        e.preventDefault()
        setLeftView({ kind: 'settings' })
        return
      }

      if (isTypingTarget(document.activeElement)) return

      if (e.code === 'Space') {
        e.preventDefault()
        if (playback.currentTitle == null) {
          // Nothing could start while the server's unreachable.
          if (!unreachable) shuffleLibrary()
          return
        }
        if (playback.status.playing) playback.pause()
        else playback.resume()
        return
      }
      if (e.key === '/') {
        e.preventDefault()
        if (!unreachable) setSearchOpen(true)
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [searchOpen, playback, mapPresets, shuffleLibrary, unreachable])

  // The details panel's wash: the shown node's cover colour at 22%, fading
  // out down its top 260px so the tab below the header sits on plain glass.
  // A node without art takes none. The playing track's cover, open at full
  // width (#674), takes it further down by as much as it adds to the header,
  // which the panel sets as --details-hero-grow while the tab scrolls.
  const rightColor = useCoverColor(details.shownId)
  const rightWash =
    rightColor == null
      ? undefined
      : `linear-gradient(180deg, ${withAlpha(rightColor, 0.22)}, ${withAlpha(rightColor, 0)} calc(260px + var(--details-hero-grow, 0px)))`

  const owner = railOwner(leftView)
  const leftContent = (() => {
    if (leftView == null) return null
    switch (leftView.kind) {
      case 'collections':
      case 'playlist':
      case 'import':
        return <CollectionsPanel view={leftView} onNavigate={setLeftView} onFocusNode={focusNode} playback={playback} />
      case 'health':
      case 'worklist':
        return <HealthPanel view={leftView} onNavigate={setLeftView} onFocusNode={focusNode} />
      case 'history':
        return <HistoryPanel playback={playback} onOpenNode={openDetails} onClose={() => setLeftView(null)} />
      case 'insights':
        return <InsightsPanel onOpenNode={openDetails} onShowOnMap={showOnMap} drawsNode={mapDraws} />
      case 'settings':
        return (
          <SettingsPanel
            settings={settings}
            updateSettings={updateSettings}
            onSetAudioDevice={playback.setAudioDevice}
            themePreference={themePreference}
            onSetThemePreference={onSetThemePreference}
          />
        )
      case 'account':
        return <AccountPanel />
    }
  })()

  const mapOptions = <MapOptions settings={settings} updateSettings={updateSettings} mapPresets={mapPresets} />

  const addMusic = (
    <AddMusic
      phone={phone}
      onAdded={() => {
        onLibraryAdded()
        // The first scan is drawn on the map as it runs.
        void updateSettings({ viewMode: 'map' })
      }}
    />
  )

  // What the player's row draws: the player, the idle pill, or nothing.
  // The idle pill is hidden while the map is still empty, and while the
  // server's unreachable (below). The map's toolbar and mini-map lift clear
  // of whichever it is, only where it reaches them (#675).
  const idleShown = !unreachable && graph.nodes.some((n) => n.type === 'recording')
  const playerRow: PlayerRow = playerVisible ? 'player' : idleShown ? 'idle' : 'none'

  // The map, for either shell. The phone's has no toolbar: pinch and double
  // tap zoom it.
  const renderMap = (toolbar: boolean) => (
    <Canvas
      key={rebuildEpoch}
      ref={canvasRef}
      selectedNodeId={selectedNodeId}
      onSelectNode={phone ? selectOnPhoneMap : selectNode}
      onHoldNode={phone ? holdPhoneNode : undefined}
      onOpenDetails={() => selectedNodeId != null && openDetails(selectedNodeId)}
      playback={playback}
      dimOnHoverEnabled={dimOnHoverEnabled}
      reducedMotionForced={reducedMotionForced}
      showArtists={showArtists}
      showReleases={showReleases}
      showTracks={showTracks}
      shownRoles={shownRoles}
      showArtistLabels={showArtistLabels}
      showCreditLabels={showCreditLabels}
      colourEdgesByType={colourEdgesByType}
      nodeSizeMultipliers={nodeSizeMultipliers}
      edgeColorOverrides={edgeColorOverrides}
      edgeWidthScale={edgeWidthScale}
      nodesLocked={nodesLocked}
      keepLinesClear={mapSwitchOn(settings, 'keepLinesClear')}
      forceCenterStrength={forceCenterStrength}
      forceRepelStrength={forceRepelStrength}
      forceLinkStrength={forceLinkStrength}
      linkDistance={linkDistance}
      onRestoreDefaults={mapPresets.restoreDefaults}
      mapOptions={mapOptions}
      toolbar={toolbar}
      theme={resolvedTheme}
      mapMode={mapMode}
      onMapModeChange={setMapMode}
      miniMap={mapModes.prefs.miniMap}
      playerRow={playerRow}
    />
  )

  if (phone) {
    // The map is always the phone's ground; the library is a tab in its
    // sheet. Its first run is the map's: "Add your music" on the bare stage.
    return (
      <>
        <PhoneShell
          stage={settingsLoaded && hasLibrary ? renderMap(false) : null}
          firstRun={settingsLoaded && !hasLibrary ? addMusic : undefined}
          playback={playback}
          playingArtist={playingArtist}
          canShuffle={!unreachable && graph.nodes.some((n) => n.type === 'recording')}
          onShuffleLibrary={shuffleLibrary}
          onFocusNode={(id) => {
            setSelectedNodeId(id)
            canvasRef.current?.flyToNode(id)
          }}
          onFocusNodes={(ids) => {
            setSelectedNodeId(null)
            canvasRef.current?.focusNodes(ids)
          }}
          onSelectNode={setSelectedNodeId}
          onCentreNode={(id, options) => canvasRef.current?.centreNodeAbove(id, options)}
          onFitMap={() => canvasRef.current?.fitMap()}
          commandContext={commandContext}
          selectedNodeId={selectedNodeId}
          settings={settings}
          updateSettings={updateSettings}
          mapPresets={mapPresets}
          themePreference={themePreference}
          onSetThemePreference={onSetThemePreference}
          searchOpen={searchOpen}
          onSearchOpenChange={setSearchOpen}
          unreachable={unreachable}
          awayNotice={awayNotice}
        />
        <NoticeAnnouncer message={awayAnnouncement} />
      </>
    )
  }

  return (
    <ShellLayoutContext.Provider value={layout}>
      <AppShell>
        {/* The stage waits for settings: they say which view it is, and the
         * map (#274) opens on its saved layout without settling, so force
         * settings or "show producers" arriving a moment later would set
         * it moving again. */}
        {!settingsLoaded ? null : !hasLibrary ? (
          // The library keeps its header over first run, as its frame
          // draws it; the map has no header to keep.
          viewMode === 'library' ? (
            <LibraryView
              selectedNodeId={selectedNodeId}
              onOpenNode={openDetails}
              playback={playback}
              settings={settings}
              updateSettings={updateSettings}
              firstRun={addMusic}
            />
          ) : (
            <div className="absolute inset-y-0" style={{ left: layout.leftOccupancy, right: layout.rightOccupancy }}>
              {addMusic}
            </div>
          )
        ) : viewMode === 'map' ? (
          // #635: no card over the map while the details panel shows the node.
          <DetailsPanelOpenContext.Provider value={details.open}>{renderMap(true)}</DetailsPanelOpenContext.Provider>
        ) : (
          <LibraryView
            selectedNodeId={selectedNodeId}
            onOpenNode={openDetails}
            playback={playback}
            settings={settings}
            updateSettings={updateSettings}
          />
        )}

        <Rail
          active={owner}
          onToggle={toggleRail}
          theme={resolvedTheme}
          account={account}
          accountLabel={account?.displayName ?? account?.email ?? 'Account'}
          status={
            <ConnectionIndicator
              embedded={EMBEDDED_SERVER}
              currentFileId={playback.status.currentFileId}
              streaming={playback.status.streaming}
              onOpenSettings={() => setLeftView({ kind: 'settings' })}
            />
          }
        />
        {leftView != null && owner != null && <LeftPanel label={PANEL_LABEL[owner]}>{leftContent}</LeftPanel>}

        <Capsule
          view={viewMode}
          onViewChange={(mode) => void updateSettings({ viewMode: mode })}
          onOpenSearch={() => setSearchOpen(true)}
          hidden={searchOpen}
        />

        {details.open && (
          // The header holds still and the tab scrolls under it, so the
          // panel itself never scrolls.
          <RightPanel label="Details" wash={rightWash} fill>
            {/* Not keyed by the node: moving between nodes keeps the panel,
             * and its cover, where they are. A tab that fails is caught
             * inside it, and clears itself on the next visit. */}
            <ErrorBoundary fallback={panelError}>
              <DetailsPanel
                panel={details}
                playback={playback}
                // From 440px: a 120px cover, 20/30 lyrics, a plays column.
                wide={layout.wide}
                onShuffleLibrary={shuffleLibrary}
                onShowOnMap={(id) => showOnMap([id])}
                onOpenHistory={() => setLeftView({ kind: 'history' })}
              />
            </ErrorBoundary>
          </RightPanel>
        )}

        {/* #119: over the stage and panels, under the player, so whatever's
         * buffered keeps playing and can still be paused. */}
        {unreachable && <ServerUnreachableOverShell view={unreachable} />}

        {/* #412: over the stage and panels too, under the player, which
         * stays playable inside its focus trap. */}
        {awayNotice && <AwayNoticeDialog view={awayNotice} />}

        {/* #530: adding music, the desktop app's and only the owner's. */}
        {IS_TAURI && account?.role === 'owner' && <ImportMusic />}

        {/* #593: deleting a track or an album asks here first, the owner's
         * alone. Details showing what went close. */}
        <DeleteMusicHost
          onDeleted={({ recordings, releases }) => {
            const gone = [...recordings, ...releases]
            if (selectedNodeId != null && gone.includes(selectedNodeId)) selectNode(null)
            details.forget(gone)
          }}
        />

        {playerVisible ? (
          <Player
            title={playback.currentTitle ?? ''}
            artist={playingArtist}
            artistId={playingArtistId}
            status={playback.status}
            shuffled={playback.shuffled}
            queueBusy={playback.queueBusy}
            repeatMode={repeatMode}
            problem={playback.problem}
            detailsOpen={details.onPlaying}
            onToggleDetails={details.togglePlaying}
            onFocusNode={focusNode}
            onResolveProblem={() => void playback.resolveProblem()}
            onPause={playback.pause}
            onResume={playback.resume}
            onSeek={playback.seek}
            onSetVolume={playback.setVolume}
            onNext={playback.next}
            onPrevious={playback.previous}
            onStop={playback.stop}
            onToggleShuffle={playback.toggleShuffle}
            onCycleRepeat={() => void updateSettings({ repeatMode: NEXT_REPEAT_MODE[repeatMode] })}
          />
        ) : (
          // Hidden while the map is still empty: there's nothing to
          // shuffle yet, and the first-scan card owns the bottom of the
          // screen's attention. Hidden while the server's unreachable too,
          // since nothing could start.
          idleShown && <IdlePlayer onShuffleLibrary={shuffleLibrary} busy={playback.queueBusy} />
        )}

        {searchOpen && (
          <SearchPalette
            onClose={() => setSearchOpen(false)}
            onOpen={(id) => {
              setSearchOpen(false)
              focusNode(id)
            }}
            onOpenPlaylist={(playlistId) => {
              setSearchOpen(false)
              setLeftView({ kind: 'playlist', playlistId })
            }}
            playback={playback}
            commandContext={commandContext}
          />
        )}
      </AppShell>
      <NoticeAnnouncer message={awayAnnouncement} />
    </ShellLayoutContext.Provider>
  )
}

// Issue #117: how long "starting legato-server…" waits before it offers
// another server. The desktop app's own server is usually up in a second or
// two, and a link there from the first frame would be noise.
const OFFER_ANOTHER_SERVER_MS = 5000
// Issue #119: how long the desktop app's own server gets to start before
// the window says it hasn't. A migration's backup of a big library can take
// a while, and until then "starting" is the truth.
const EMBEDDED_START_GRACE_MS = 15_000

// The desktop app's own server, which it started (server_process.rs).
const EMBEDDED_SERVER = IS_TAURI && SERVER_ORIGIN === DEFAULT_SERVER_ORIGIN

const connectElsewhere = () => openConnectScreen('unreachable')

// The time, to the minute, while `active`: the unreachable state's words
// depend on it ("at 11:49 PM" gains a date after midnight, and "asleep"
// becomes "offline" after an hour).
function useMinuteClock(active: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    // oxlint-disable-next-line react/set-state-in-effect
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(timer)
  }, [active])
  return now
}

// What the unreachable state says, worked out from what useServerReady saw
// and the time now. Built again only when the words change, not on every
// failed check or every tick of the clock: the shell reads it through
// context, and a new object each time would re-render the whole workspace
// under the state.
function useUnreachableView({ outage, name, everConnected, retrying, retry }: ServerStatus): UnreachableView | null {
  const clock = useMinuteClock(outage != null)
  // #118: the path the indicator shows, so the two can't disagree.
  const path = serverPathOf(useConnectionPath(), EMBEDDED_SERVER)
  const copy = useMemo(() => {
    if (!outage) return null
    // The clock last ticked before the outage began, on the first render
    // with it.
    const now = Math.max(clock, outage.since)
    const reason = inferReason({ ...outage, path }, now)
    return describeOutage(reason, {
      path,
      name,
      host: new URL(SERVER_ORIGIN).host,
      lastSeenAt: outage.lastSeenAt,
      everConnected,
      now,
    })
  }, [outage, name, everConnected, clock, path])
  const { title, why, hint } = copy ?? { title: null, why: null, hint: null }
  return useMemo(() => {
    if (!outage || title == null || why == null) return null
    return {
      title,
      why,
      hint,
      footer: outageFooter({ everConnected, triedAt: outage.triedAt }),
      retrying,
      onRetry: retry,
      onConnectElsewhere: connectElsewhere,
    }
  }, [outage, title, why, hint, everConnected, retrying, retry])
}

function useUnreachableSurface(view: UnreachableView | null): { surface: UnreachableSurface; claimed: boolean } {
  const [claims, setClaims] = useState(0)
  const claim = useCallback(() => {
    setClaims((n) => n + 1)
    return () => setClaims((n) => n - 1)
  }, [])
  const surface = useMemo(() => ({ view, claim }), [view, claim])
  return { surface, claimed: claims > 0 }
}

function useConnectScreen(): { reason: ConnectReason | null; close: () => void } {
  const [reason, setReason] = useState<ConnectReason | null>(null)
  useEffect(() => {
    const open = (event: Event) => setReason((event as CustomEvent<ConnectReason>).detail ?? 'switch')
    window.addEventListener(OPEN_CONNECT_EVENT, open)
    return () => window.removeEventListener(OPEN_CONNECT_EVENT, open)
  }, [])
  return { reason, close: () => setReason(null) }
}

function useAfter(ms: number, active: boolean): boolean {
  const [elapsed, setElapsed] = useState(false)
  useEffect(() => {
    if (!active) return
    const timer = setTimeout(() => setElapsed(true), ms)
    return () => clearTimeout(timer)
  }, [ms, active])
  return elapsed
}

export default function App() {
  const connection = useServerReady()
  const { ready, everConnected, server } = connection
  const path = serverPathOf(useConnectionPath(), EMBEDDED_SERVER)
  const connect = useConnectScreen()
  useLegatoConnectReturn()
  const { resolvedTheme } = useTheme()
  const chosen = SERVER_ORIGIN !== DEFAULT_SERVER_ORIGIN
  const offerAnother = useAfter(OFFER_ANOTHER_SERVER_MS, !ready) || chosen || everConnected || LAUNCHED_OFFLINE
  const embeddedHadTime = useAfter(EMBEDDED_START_GRACE_MS, !everConnected)
  const unreachable = useUnreachableView(connection)
  const { surface, claimed } = useUnreachableSurface(unreachable)
  // One element for the life of the window, so a render of App (a try
  // again, the connect screen opening) doesn't render the whole workspace
  // again: React leaves an element it has already rendered alone.
  const app = useMemo(() => <MainApp />, [])

  // Before the first connection: the wait for the server, or the
  // unreachable state once it's clear the server isn't answering, with the
  // desktop app's own server given time to start first (#119). After it,
  // the app stays mounted through an outage: the queue and the web player
  // live in it, and anything buffered keeps playing. The shell draws the
  // unreachable state over itself; anything else (the sign-in check,
  // loading the library) gets the whole window.
  let main: ReactNode
  if (everConnected) {
    main = (
      <ToastProvider>
        {/* A server older than migration 0029 has no owner gate and no
         * /auth/status to ask, so it runs ungated exactly as before,
         * with the notice saying to update it. The gate is there either
         * way, so updating the server (and the restart that takes) doesn't
         * remount the app and lose the queue. */}
        <UpdateOfferProvider server={server} name={connection.name}>
          <OwnerGated gated={!server?.outOfDate}>{app}</OwnerGated>
          <ServerUpdateNotice />
        </UpdateOfferProvider>
      </ToastProvider>
    )
  } else if (!unreachable || (path === 'embedded' && !embeddedHadTime)) {
    // #128: an installed web app launched with the server out of reach
    // runs the service worker's cached shell, and "starting" would be a
    // lie there: no browser starts a server. It still polls, so the app
    // comes up by itself once the server answers. #117: the link is the
    // way out when the server this client points at isn't there.
    main = (
      <Centered>
        {path === 'embedded' ? 'starting Legato…' : 'connecting…'}
        {offerAnother && <Button onClick={() => openConnectScreen('unreachable')}>connect to a different server</Button>}
      </Centered>
    )
  }
  const unreachableWindow = unreachable && !claimed && (everConnected || main == null)

  // Back goes to whatever was there before: the app, a sign-in screen, or
  // the wait for a server that isn't answering. It's drawn over that rather
  // than in its place (#119), so going back finds the app as it was left:
  // the same queue, and anything still playing. It keeps one place in the
  // tree whatever is under it, so the server answering for the first time
  // while it's open doesn't remount it and lose what was typed.
  return (
    <UnreachableContext.Provider value={surface}>
      {main}
      {unreachableWindow && <ServerUnreachableWindow view={unreachable} theme={resolvedTheme} />}
      {connect.reason && (
        <div role="dialog" aria-modal="true" aria-label="Connect to a server" data-connect-screen className="relative z-50">
          <ConnectScreen theme={resolvedTheme} reason={connect.reason} onClose={connect.close} />
        </div>
      )}
      {/* #552: what the desktop app's first close does, over whatever is
       * showing, the first run and the sign-in included. */}
      <CloseNotice />
    </UnreachableContext.Provider>
  )
}

// Issue #112: nothing past this point renders until the server has an
// owner and this client holds a session for them. Ungated, for a server too
// old to have an owner, it renders the app as it is. The app sits at the
// same place in the tree either way (#119): a server updated underneath a
// running client flips `gated`, and that mustn't remount the app.
function OwnerGated({ gated, children }: { gated: boolean; children: ReactNode }) {
  const { state, refresh, acceptSession } = useAuth()
  // The same store MainApp's useTheme() reads, not a second copy of the
  // preference, so the two can't disagree (#282).
  const { resolvedTheme } = useTheme()
  useLegatoRenewal(state.kind === 'signed-in')
  useRelayTicketRenewal()
  useLegatoLinkReturn(state.kind === 'signed-in')

  // A server that has just gained its gate is asked again: what the old one
  // said about sign-in (nothing, or a 404) no longer holds.
  const wasGated = useRef(gated)
  useEffect(() => {
    if (gated && !wasGated.current) void refresh()
    wasGated.current = gated
  }, [gated, refresh])

  const user = state.kind === 'signed-in' ? state.status.user : null
  if (!gated || state.kind === 'signed-in') return <AccountContext.Provider value={user}>{children}</AccountContext.Provider>

  switch (state.kind) {
    case 'checking':
      return <Centered>checking sign-in…</Centered>
    case 'unreachable':
      return (
        <Centered>
          <p className="max-w-[420px] text-[var(--color-ink-2)]">
            The server is running but didn't answer the sign-in check ({state.message}).
          </p>
          <Button variant="secondary" onClick={() => void refresh()}>
            Try again
          </Button>
        </Centered>
      )
    case 'needs-owner':
    case 'needs-sign-in':
      return (
        <>
          <OwnerGate
            mode={state.kind === 'needs-owner' ? 'create-owner' : 'sign-in'}
            status={state.status}
            theme={resolvedTheme}
            onSession={acceptSession}
          />
          {/* #117: this may not be the server someone meant to open. */}
          <div className="fixed inset-x-0 bottom-[24px] flex justify-center">
            <Button onClick={() => openConnectScreen('signed-out')}>connect to a different server</Button>
          </div>
        </>
      )
  }
}
