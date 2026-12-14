import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { CoverArt } from '../ui/CoverArt'
import { Equaliser } from '../ui/Equaliser'
import { Icon } from '../ui/Icon'
import { IconButton } from '../ui/IconButton'
import { Kbd } from '../ui/Kbd'
import { PlayCircle } from '../ui/PlayCircle'
import { isMenuKey, useMenu, type MenuHandle } from '../ui/useMenu'
import { useToast } from '../ui/toastContext'
import { SectionLabel } from '../ui/SectionLabel'
import { formatDuration, plural } from '../ui/format'
import { useShellLayout } from '../shell/layout'
import { useGraph } from '../canvas/graphContext'
import type { usePlayback } from '../playback/usePlayback'
import { AddToPlaylistButton } from '../panels/AddToPlaylistButton'
import { MusicMenu } from '../panels/MusicMenu'
import { queueAndSay } from '../panels/musicActions'
import {
  GROUP_LIMIT,
  groupResults,
  musicTarget,
  paletteGroups,
  playItem,
  useReleaseYears,
  useSearchPeople,
  useSearchRelations,
  useSearchResults,
  type Item,
} from './searchData'
import { labelTotalsLine } from '../panels/details/labelTotals'
import { SUGGESTED_LIMIT, commandOptionId, runCommand, useCommandRows, type CommandContext, type CommandRow } from './commands'
import { DeskCommandRow } from './CommandRow'
import { addRecentSearch, useRecentSearches } from './recents'

/* The search palette: ⌘K from anywhere, or a click on the capsule. It opens
 * in the capsule's place, over a dimmed and lightly blurred app, on an
 * opaque surface — results are read, not glanced through, and the map
 * moving behind them would only compete.
 *
 * It's presentation over the existing search (searchData.ts): /search's
 * full-text index finds the matches, and everything shown about them —
 * covers, artists, albums, durations, counts — comes from the graph the
 * client already holds. The phone's search shows the same results its own
 * way.
 *
 * Legato v4 (#641) draws it as DeskSearch does: one column, at most 640px.
 * A 52px field, then a 64px top result with its play circle, then the
 * groups as 44px rows, each up to its limit and then an "all N" row that
 * opens the rest in place, since there are no filter chips, then commands,
 * then a 36px footer.
 *
 * Keys: ↑↓ move through every row in display order, ↵ opens, ⇧↵ plays,
 * ⌘↵ adds to the queue, ⌥↵ opens a track's playlist picker, esc closes.
 * A track's or an album's menu (#588: play next, add to queue, add to
 * playlist) opens from a right-click on its row, from "more" on the
 * cursor's row, or with Shift+F10 or the Menu key in the field, for the
 * cursor's row; the field takes the focus back when it closes.
 *
 * It runs commands too (commands.ts). They're the last group, after
 * playlists, because a name typed is usually music: up to four, then "all
 * commands". ↵ on a command runs it and closes the palette, except a
 * toggle, which flips and stays open so its new state shows. A query with
 * ">" first lists commands alone, every one when nothing follows. An empty
 * query lists the last results opened from search on this device
 * (recents.ts), then four commands, the most recently run first. */

const GROUP_LABEL: Record<Item['kind'], string> = {
  artist: 'artists',
  release: 'albums',
  recording: 'tracks',
  credit: 'credits',
  label: 'labels',
  playlist: 'playlists',
}

type SearchPaletteProps = {
  onClose: () => void
  onOpen: (id: number) => void
  onOpenPlaylist: (id: number) => void
  playback: ReturnType<typeof usePlayback>
  /** What the app's commands read and run against; the palette adds its
   * top result. */
  commandContext: Omit<CommandContext, 'topResult'>
}

/* One row the cursor can be on: a result, a command, a music group's "all
 * N", or the commands group's "all commands". */
type Entry =
  | { key: string; kind: 'item'; item: Item }
  | { key: string; kind: 'command'; row: CommandRow }
  | { key: string; kind: 'all-music'; type: Item['kind'] }
  | { key: string; kind: 'all-commands' }

const ALL_COMMANDS_KEY = 'all-commands'
const commandKey = (row: CommandRow) => `c:${row.command.id}`
const allMusicKey = (type: Item['kind']) => `all-${type}`
const NO_KINDS: ReadonlySet<Item['kind']> = new Set()

export function SearchPalette({ onClose, onOpen, onOpenPlaylist, playback, commandContext }: SearchPaletteProps) {
  const layout = useShellLayout()
  const graph = useGraph()
  const [query, setQuery] = useState('')
  // The cursor's row, by key, so a list that changes under it (a toggle's
  // state, a group arriving) leaves it where it was. None is the first row.
  const [cursorKey, setCursorKey] = useState<string | null>(null)
  // "all commands" pressed, for this query.
  const [allCommands, setAllCommands] = useState(false)
  // The music groups whose "all N" was pressed, for this query.
  const [expanded, setExpanded] = useState<ReadonlySet<Item['kind']>>(NO_KINDS)
  // The track whose playlist picker is open (#447).
  const [pickingFor, setPickingFor] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const toast = useToast()
  // One menu for the list, for whichever row asked for it (#588).
  const menu = useMenu()
  const [menuFor, setMenuFor] = useState<Item | null>(null)
  const { hits, pending, items, playlists } = useSearchResults(query)
  const relations = useSearchRelations()
  const people = useSearchPeople(relations)

  const { top } = groupResults(items, 'all')
  const groups = paletteGroups(items, top, expanded)
  const topNode = top && top.kind !== 'playlist' ? (graph.byId.get(top.id) ?? null) : null
  const commandCtx: CommandContext = { ...commandContext, topResult: topNode }
  const { commandsOnly, text, rows: commandRows } = useCommandRows(query, commandCtx)
  const empty = !commandsOnly && !text
  // The last results opened from search, on an empty query, while the
  // library still has them.
  const allRecents = useRecentSearches()
  const recents = empty
    ? allRecents.filter((item) =>
        item.kind === 'playlist' ? playlists.length === 0 || playlists.some((p) => p.id === item.id) : graph.byId.has(item.id),
      )
    : []
  // A query's commands show four until "all commands"; ">" and an empty
  // query show what they have.
  const commandsCut = !empty && !commandsOnly && !allCommands && commandRows.length > SUGGESTED_LIMIT
  const visibleCommands = commandsCut ? commandRows.slice(0, SUGGESTED_LIMIT) : commandRows

  const music = !empty && !commandsOnly
  const shownGroups = music ? groups.filter((g) => g.rows.length > 0) : []
  const musicRows = empty ? recents : music ? [...(top ? [top] : []), ...shownGroups.flatMap((g) => g.rows)] : []
  const entries: Entry[] = [
    ...(empty
      ? recents.map((item): Entry => ({ key: item.key, kind: 'item', item }))
      : [
          ...(music && top ? [{ key: top.key, kind: 'item', item: top } as const] : []),
          ...shownGroups.flatMap((g): Entry[] => [
            ...g.rows.map((item): Entry => ({ key: item.key, kind: 'item', item })),
            ...(g.rows.length < g.total ? [{ key: allMusicKey(g.type), kind: 'all-music', type: g.type } as const] : []),
          ]),
        ]),
    ...visibleCommands.map((row): Entry => ({ key: commandKey(row), kind: 'command', row })),
    ...(commandsCut ? [{ key: ALL_COMMANDS_KEY, kind: 'all-commands' } as const] : []),
  ]
  const cursor = Math.max(
    0,
    entries.findIndex((entry) => entry.key === cursorKey),
  )
  const selectedEntry = entries[cursor] ?? null
  const selected = selectedEntry?.kind === 'item' ? selectedEntry.item : null
  const isCursor = (key: string) => selectedEntry?.key === key

  const years = useReleaseYears(musicRows.filter((item) => item.kind === 'release').map((item) => item.id))

  // A new query starts the cursor back at the first row, with every group
  // cut to its limit again.
  const [cursorFor, setCursorFor] = useState(query)
  if (cursorFor !== query) {
    setCursorFor(query)
    setCursorKey(null)
    setAllCommands(false)
    setExpanded(NO_KINDS)
    setPickingFor(null)
  }

  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [cursor, cursorKey])

  const subtitle = (item: Item): string => {
    const node = graph.byId.get(item.id)
    switch (item.kind) {
      case 'artist':
        return [
          'artist',
          plural(relations.releasesOf.get(item.id)?.length ?? 0, 'album'),
          plural(people.artistTracks(item.id), 'track'),
        ].join(' · ')
      case 'credit': {
        // Legato v4 (#641): who they mostly worked with, after what they did.
        const facts = people.person(item.id)
        return [facts.roles, facts.mostlyWith ? `mostly with ${facts.mostlyWith}` : null].filter(Boolean).join(' · ')
      }
      case 'label': {
        // #679: what it put out, as an artist's row says what they made.
        return ['label', labelTotalsLine(people.label(item.id))].join(' · ')
      }
      case 'release': {
        const parts = [
          'album',
          years.get(item.id),
          relations.trackCount.has(item.id) ? plural(relations.trackCount.get(item.id)!, 'track') : null,
        ]
        return parts.filter(Boolean).join(' · ')
      }
      case 'recording': {
        // A track's row says its artist at its right, as DeskSearch draws it;
        // the top result says its album too.
        const release = relations.releaseOf.get(item.id)
        return [node?.subtitle, release != null ? graph.byId.get(release)?.title : null].filter(Boolean).join(' · ')
      }
      case 'playlist': {
        const playlist = playlists.find((p) => p.id === item.id)
        return playlist ? `playlist · ${plural(playlist.track_count, 'track')}` : 'playlist'
      }
    }
  }

  const open = (item: Item) => {
    addRecentSearch(item)
    if (item.kind === 'playlist') onOpenPlaylist(item.id)
    else onOpen(item.id)
  }

  const run = (row: CommandRow) => {
    setCursorKey(commandKey(row))
    if (runCommand(row.command, commandCtx) === 'closes') onClose()
  }

  const expandCommands = () => {
    setAllCommands(true)
    // The cursor goes on to the first command it showed.
    const next = commandRows[SUGGESTED_LIMIT]
    if (next) setCursorKey(commandKey(next))
  }

  const expandGroup = (type: Item['kind']) => {
    setExpanded((current) => new Set([...current, type]))
    // The cursor goes on to the first row it showed.
    const first = paletteGroups(items, top, new Set([type])).find((g) => g.type === type)?.rows[GROUP_LIMIT[type]]
    if (first) setCursorKey(first.key)
  }

  const pickingChange = (item: Item, next: boolean) => {
    setPickingFor(next ? item.key : null)
    // Back to the field once it closes, after the picker hands the focus to
    // its button.
    if (!next) requestAnimationFrame(() => inputRef.current?.focus())
  }

  const play = (item: Item) => {
    addRecentSearch(item)
    playItem(item, playback, graph, relations)
    onClose()
  }

  const openMenu = (item: Item, anchor: HTMLElement | { x: number; y: number }, focus: 'first' | 'menu') => {
    setMenuFor(item)
    menu.openAt(anchor, { focus, returnTo: inputRef.current })
  }
  const menuTarget = menuFor && menu.open ? musicTarget(menuFor) : null

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      onClose()
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      const next = entries[Math.min(entries.length - 1, cursor + 1)]
      if (next) setCursorKey(next.key)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      const previous = entries[Math.max(0, cursor - 1)]
      if (previous) setCursorKey(previous.key)
    } else if (isMenuKey(e) && selected && musicTarget(selected)) {
      e.preventDefault()
      const row = document.getElementById(`search-${selected.key}`)
      if (row) openMenu(selected, row, 'first')
    } else if (e.key === 'Enter' && selectedEntry?.kind === 'command') {
      e.preventDefault()
      run(selectedEntry.row)
    } else if (e.key === 'Enter' && selectedEntry?.kind === 'all-commands') {
      e.preventDefault()
      expandCommands()
    } else if (e.key === 'Enter' && selectedEntry?.kind === 'all-music') {
      e.preventDefault()
      expandGroup(selectedEntry.type)
    } else if (e.key === 'Enter' && selected) {
      e.preventDefault()
      if (e.metaKey || e.ctrlKey) {
        const target = musicTarget(selected)
        if (target) void queueAndSay(target, 'end', playback.queueTracks, toast)
      } else if (e.altKey) {
        if (selected.kind === 'recording') setPickingFor(selected.key)
      } else if (e.shiftKey) play(selected)
      else open(selected)
    }
  }

  const showList = entries.length > 0
  const noMatches = !showList && (commandsOnly || (hits != null && !pending))
  const playingId = playback.status.currentRecordingNodeId

  const resultRow = (item: Item) => (
    <ResultRow
      key={item.key}
      item={item}
      title={item.title}
      subtitle={subtitle(item)}
      artist={item.kind === 'recording' ? (graph.byId.get(item.id)?.subtitle ?? null) : null}
      trailing={
        item.kind === 'recording'
          ? formatDuration(graph.byId.get(item.id)?.canonical_duration_ms)
          : item.kind === 'credit'
            ? plural(people.person(item.id).tracks, 'track')
            : null
      }
      current={item.kind === 'recording' && item.id === playingId}
      playing={playback.status.playing}
      selected={isCursor(item.key)}
      onOpen={() => open(item)}
      onHover={() => setCursorKey(item.key)}
      picking={pickingFor === item.key}
      onPickingChange={(next) => pickingChange(item, next)}
      menu={menu}
      menuOpen={menuTarget != null && menuFor === item}
      onMenu={(anchor, focus) => openMenu(item, anchor, focus)}
    />
  )

  const moreRow = (key: string, label: string, count: number, onPress: () => void) => (
    <button
      type="button"
      id={`search-${key}`}
      role="option"
      aria-selected={isCursor(key)}
      tabIndex={-1}
      onClick={onPress}
      onPointerMove={() => setCursorKey(key)}
      className={`-mx-[8px] flex h-[36px] shrink-0 items-center gap-[6px] rounded-[var(--radius-control)] px-[8px] text-left text-small text-[var(--color-ink-2)] transition-colors duration-[var(--motion-fast)] ${
        isCursor(key) ? 'bg-[var(--color-wash-2)] text-[var(--color-ink)]' : ''
      }`}
    >
      {label}
      <span className="mono text-[var(--color-ink-3)]">{count}</span>
    </button>
  )

  const activeId = selectedEntry
    ? selectedEntry.kind === 'command'
      ? commandOptionId(selectedEntry.row)
      : `search-${selectedEntry.kind === 'item' ? selectedEntry.item.key : selectedEntry.key}`
    : undefined
  const enterSays =
    selectedEntry?.kind === 'command'
      ? 'run'
      : selectedEntry?.kind === 'all-music' || selectedEntry?.kind === 'all-commands'
        ? 'show all'
        : 'open'

  return (
    <div className="absolute inset-0 z-40" onKeyDown={onKeyDown}>
      <div
        aria-hidden="true"
        onPointerDown={onClose}
        className="absolute inset-0 bg-[color-mix(in_srgb,var(--color-canvas)_50%,transparent)] backdrop-blur-[4px]"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Search"
        className="absolute top-[var(--inset)] flex max-h-[calc(100%-24px)] -translate-x-1/2 flex-col overflow-hidden rounded-[var(--radius-panel)] border border-[var(--color-line)] bg-[var(--color-solid)] shadow-[var(--shadow-panel)]"
        style={{ left: layout.paletteCx, width: layout.paletteWidth }}
      >
        <div className="flex h-[52px] shrink-0 items-center gap-[12px] border-b border-[var(--color-line)] px-[16px]">
          <Icon name="search" size={18} className="shrink-0 text-[var(--color-ink)]" />
          <input
            ref={inputRef}
            autoFocus
            role="combobox"
            aria-expanded={showList}
            aria-controls="search-results"
            aria-activedescendant={activeId}
            aria-label="Search, or run a command"
            placeholder="Search, or run a command"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="min-w-0 flex-1 bg-transparent text-[16px] leading-[22px] text-[var(--color-ink)] caret-[var(--color-accent)] outline-none placeholder:text-[var(--color-ink-3)]"
          />
          <Kbd>esc</Kbd>
        </div>

        {showList && (
          <div
            ref={listRef}
            id="search-results"
            role="listbox"
            aria-label={empty ? 'Recent and commands' : music ? 'Results' : 'Commands'}
            className="flex min-h-0 flex-col overflow-y-auto px-[16px] pt-[8px] pb-[10px]"
          >
            {music && top && (
              <TopResult
                item={top}
                subtitle={subtitle(top)}
                selected={isCursor(top.key)}
                onPlay={() => play(top)}
                onOpen={() => open(top)}
                onHover={() => setCursorKey(top.key)}
                picking={pickingFor === top.key}
                onPickingChange={(next) => pickingChange(top, next)}
                menu={menu}
                menuOpen={menuTarget != null && menuFor === top}
                onMenu={(anchor, focus) => openMenu(top, anchor, focus)}
              />
            )}
            {shownGroups.map((group) => (
              <div key={group.type} className="flex flex-col">
                <GroupLabel>{GROUP_LABEL[group.type]}</GroupLabel>
                {group.rows.map(resultRow)}
                {group.rows.length < group.total &&
                  moreRow(allMusicKey(group.type), `all ${GROUP_LABEL[group.type]}`, group.total, () => expandGroup(group.type))}
              </div>
            ))}
            {empty && recents.length > 0 && (
              <div className="flex flex-col">
                <GroupLabel>recent</GroupLabel>
                {recents.map(resultRow)}
              </div>
            )}
            {visibleCommands.length > 0 && (
              <div className="flex flex-col">
                <GroupLabel>commands</GroupLabel>
                {visibleCommands.map((row) => (
                  <DeskCommandRow
                    key={row.command.id}
                    row={row}
                    selected={isCursor(commandKey(row))}
                    onRun={() => run(row)}
                    onHover={() => setCursorKey(commandKey(row))}
                  />
                ))}
                {commandsCut && moreRow(ALL_COMMANDS_KEY, 'all commands', commandRows.length, expandCommands)}
              </div>
            )}
          </div>
        )}

        {noMatches && (
          <div className="flex flex-col items-center gap-[8px] px-[24px] pt-[48px] pb-[52px] text-center">
            <Icon name="search" size={28} className="text-[var(--color-ink-3)]" />
            <span className="text-heading text-[var(--color-ink)]">
              {commandsOnly ? `No commands match “${text}”` : `No matches for “${query.trim()}”`}
            </span>
            <span className="text-[length:var(--text-secondary)] leading-[18px] text-[var(--color-ink-2)]">
              {commandsOnly ? 'Try fewer words, or nothing after the >.' : 'Try fewer words, or part of an artist or album name.'}
            </span>
          </div>
        )}

        {/* ⌘↵ adds to the queue and ⌥↵ opens the playlist picker, as they
         * have since #447 and #588; the footer names the three keys the
         * handoff draws, with ↵ saying what it does on the cursor's row. */}
        <div className="flex h-[36px] shrink-0 items-center gap-[14px] border-t border-[var(--color-line)] px-[16px] text-small text-[var(--color-ink-2)]">
          <Hint keys={['↵']}>{enterSays}</Hint>
          {musicRows.length > 0 && <Hint keys={['⇧↵']}>play</Hint>}
          <span className={commandsOnly ? 'text-[var(--color-ink)]' : undefined}>
            <Hint keys={['>']}>commands only</Hint>
          </span>
        </div>
      </div>
      {menuTarget && <MusicMenu menu={menu} target={menuTarget} queueTracks={playback.queueTracks} />}
    </div>
  )
}

/* A group's label, 10px under the row before it and 4px over its first. */
function GroupLabel({ children }: { children: ReactNode }) {
  return <SectionLabel className="pt-[10px] pb-[4px]">{children}</SectionLabel>
}

/* A result's "more" (#588), for a track or an album: on the cursor's row,
 * and on whichever row's menu is open. The open one is the menu's own
 * trigger, so a second click on it closes it. */
function ResultMore({
  menu,
  open,
  onMenu,
  size,
}: {
  menu: MenuHandle
  open: boolean
  onMenu: (anchor: HTMLElement, focus: 'first') => void
  size?: number
}) {
  return (
    <IconButton
      icon="more"
      label="More"
      size={size}
      active={open}
      ref={open ? menu.triggerProps.ref : undefined}
      aria-haspopup="menu"
      aria-expanded={open}
      onClick={(e) => {
        e.stopPropagation()
        if (open) menu.close()
        else onMenu(e.currentTarget, 'first')
      }}
    />
  )
}

/* A right-click on a track's or an album's row opens its menu at the
 * pointer; anything else keeps the browser's own. */
function contextMenuFor(item: Item, onMenu: (anchor: { x: number; y: number }, focus: 'menu') => void) {
  if (musicTarget(item) == null) return undefined
  return (e: MouseEvent) => {
    e.preventDefault()
    onMenu({ x: e.clientX, y: e.clientY }, 'menu')
  }
}

function Hint({ keys, children }: { keys: string[]; children: ReactNode }) {
  return (
    <span className="flex items-center gap-[6px]">
      {keys.map((k) => (
        <Kbd key={k}>{k}</Kbd>
      ))}
      {children}
    </span>
  )
}

function Artwork({ item, size }: { item: Item; size: number }) {
  // A record label has no picture, and no slot is kept for one (#679).
  if (item.kind === 'label') return null
  if (item.kind === 'playlist') {
    return (
      <span
        className="grid shrink-0 place-items-center rounded-[5px] bg-[var(--color-wash-2)] text-[var(--color-ink-2)]"
        style={{ width: size, height: size }}
      >
        <Icon name="list" size={Math.round(size * 0.45)} />
      </span>
    )
  }
  const round = item.kind === 'artist' || item.kind === 'credit'
  return (
    <CoverArt
      nodeId={item.id}
      size="thumb"
      radius={round ? 'round' : size <= 32 ? 'sm' : 'art'}
      // Legato v4 (#633): a person without a picture gets no circle.
      absent={item.kind === 'credit' ? 'none' : 'wash'}
      className="shrink-0"
      style={{ width: size, height: size }}
    />
  )
}

/* The row's add to playlist (a track) and "more" (a track or an album), on
 * the cursor's row and on whichever row's picker or menu is open, beside
 * the option rather than inside it (#447, #588). */
function RowMenus({
  item,
  shown,
  picking,
  onPickingChange,
  menu,
  menuOpen,
  onMenu,
}: {
  item: Item
  shown: boolean
  picking: boolean
  onPickingChange: (open: boolean) => void
  menu: MenuHandle
  menuOpen: boolean
  onMenu: (anchor: HTMLElement | { x: number; y: number }, focus: 'first' | 'menu') => void
}) {
  if (musicTarget(item) == null || !(shown || picking || menuOpen)) return null
  return (
    <span className="-ml-[2px] flex shrink-0 pr-[8px]">
      {item.kind === 'recording' && <AddToPlaylistButton nodeId={item.id} size={26} open={picking} onOpenChange={onPickingChange} />}
      <ResultMore menu={menu} open={menuOpen} onMenu={onMenu} size={26} />
    </span>
  )
}

/* The top result, as DeskSearch draws it: a 64px row with a 44px cover,
 * the title over what it is, "top result", and a 30px play circle. A
 * person and a record label have nothing to play, so no circle. A label has
 * no cover either. */
function TopResult({
  item,
  subtitle,
  selected,
  onPlay,
  onOpen,
  onHover,
  picking,
  onPickingChange,
  menu,
  menuOpen,
  onMenu,
}: {
  item: Item
  subtitle: string
  selected: boolean
  onPlay: () => void
  onOpen: () => void
  onHover: () => void
  /** A track's playlist picker is open (#447). */
  picking: boolean
  onPickingChange: (open: boolean) => void
  menu: MenuHandle
  /** Its menu is open (#588). */
  menuOpen: boolean
  onMenu: (anchor: HTMLElement | { x: number; y: number }, focus: 'first' | 'menu') => void
}) {
  return (
    <div
      onPointerMove={onHover}
      onContextMenu={contextMenuFor(item, onMenu)}
      className={`-mx-[8px] flex min-h-[64px] shrink-0 items-center rounded-[var(--radius-control)] transition-colors duration-[var(--motion-fast)] ${
        selected ? 'bg-[var(--color-wash-2)]' : ''
      }`}
    >
      <button
        type="button"
        id={`search-${item.key}`}
        role="option"
        aria-selected={selected}
        tabIndex={-1}
        onClick={onOpen}
        className="flex min-h-[64px] min-w-0 flex-1 items-center gap-[12px] px-[8px] text-left"
      >
        <Artwork item={item} size={44} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span title={item.title} className="truncate text-[length:var(--text-body)] leading-[20px] font-medium text-[var(--color-ink)]">
            {item.title}
          </span>
          <span className="truncate text-[length:var(--text-secondary)] leading-[18px] text-[var(--color-ink-2)]">{subtitle}</span>
        </span>
        <span className="text-label shrink-0 text-[var(--color-ink-2)]">top result</span>
      </button>
      <RowMenus
        item={item}
        shown={selected}
        picking={picking}
        onPickingChange={onPickingChange}
        menu={menu}
        menuOpen={menuOpen}
        onMenu={onMenu}
      />
      {item.kind !== 'credit' && item.kind !== 'label' && (
        <PlayCircle size={30} label={`Play ${item.title}`} onClick={onPlay} className="mr-[8px]" />
      )}
    </div>
  )
}

/* A result: 44px. A track is one line, its title then its artist at the
 * right and its duration, or the equaliser while it's what's playing, as
 * DeskSearch draws them; anything else is its title over what it is. A
 * person's name leads the row (#633), with their track count and, when
 * there is one, their 28px picture at its end. A record label's name leads
 * its row too, with no picture (#679). The cursor's row says ↵ at
 * its end, and has add to playlist and "more" beside it (#447, #588). */
function ResultRow({
  item,
  title,
  subtitle,
  artist,
  trailing,
  current,
  playing,
  selected,
  onOpen,
  onHover,
  picking,
  onPickingChange,
  menu,
  menuOpen,
  onMenu,
}: {
  item: Item
  title: string
  subtitle: string
  /** A track's artist, said at its right. */
  artist: string | null
  /** In mono at the end: a track's duration, a person's track count. */
  trailing: string | null
  /** This track is the one loaded in the player. */
  current: boolean
  playing: boolean
  selected: boolean
  onOpen: () => void
  onHover: () => void
  picking: boolean
  onPickingChange: (open: boolean) => void
  menu: MenuHandle
  menuOpen: boolean
  onMenu: (anchor: HTMLElement | { x: number; y: number }, focus: 'first' | 'menu') => void
}) {
  const track = item.kind === 'recording'
  // Legato v4 (#633): a person's name leads the row, so the people's names
  // line up whether or not they have a picture, and a picture, when there
  // is one, is 28px at the row's end.
  const person = item.kind === 'credit'
  const nameLeads = person || item.kind === 'label'
  const end = selected ? (
    <Kbd>↵</Kbd>
  ) : current ? (
    <Equaliser playing={playing} />
  ) : trailing ? (
    <span className="mono text-[length:var(--text-mono)] text-[var(--color-ink-2)]">{trailing}</span>
  ) : null
  return (
    <div
      onPointerMove={onHover}
      onContextMenu={contextMenuFor(item, onMenu)}
      className={`-mx-[8px] flex shrink-0 items-center rounded-[var(--radius-control)] transition-colors duration-[var(--motion-fast)] ${
        selected ? 'bg-[var(--color-wash-2)]' : ''
      }`}
    >
      <button
        type="button"
        id={`search-${item.key}`}
        role="option"
        aria-selected={selected}
        tabIndex={-1}
        onClick={onOpen}
        className="flex h-[44px] min-w-0 flex-1 items-center gap-[10px] px-[8px] text-left"
      >
        {!nameLeads && <Artwork item={item} size={32} />}
        {track ? (
          <>
            <span
              title={title}
              className={`min-w-0 flex-1 truncate text-[length:var(--text-body)] leading-[20px] ${
                current ? 'font-medium text-[var(--color-accent)]' : 'text-[var(--color-ink)]'
              }`}
            >
              {title}
            </span>
            {artist && (
              <span
                title={artist}
                className="max-w-[40%] min-w-0 truncate text-[length:var(--text-secondary)] leading-[18px] text-[var(--color-ink-2)]"
              >
                {artist}
              </span>
            )}
          </>
        ) : (
          <span className="flex min-w-0 flex-1 flex-col">
            <span title={title} className="truncate text-[length:var(--text-body)] leading-[20px] text-[var(--color-ink)]">
              {title}
            </span>
            <span className="truncate text-small text-[var(--color-ink-2)]">{subtitle}</span>
          </span>
        )}
        {end && <span className="flex shrink-0 items-center">{end}</span>}
        {person && <CoverArt nodeId={item.id} size="thumb" radius="round" absent="none" className="size-[28px] shrink-0" />}
      </button>
      <RowMenus
        item={item}
        shown={selected}
        picking={picking}
        onPickingChange={onPickingChange}
        menu={menu}
        menuOpen={menuOpen}
        onMenu={onMenu}
      />
    </div>
  )
}
