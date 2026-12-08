import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { Button } from '../ui/Button'
import { Chip } from '../ui/Chip'
import { CoverArt } from '../ui/CoverArt'
import { Icon } from '../ui/Icon'
import { IconButton } from '../ui/IconButton'
import { Kbd } from '../ui/Kbd'
import { isMenuKey, useMenu, type MenuHandle } from '../ui/useMenu'
import { useToast } from '../ui/toastContext'
import { SectionLabel } from '../ui/SectionLabel'
import { formatDuration, plural } from '../ui/format'
import { ALT_KEY_LABEL, MOD_KEY_LABEL } from '../shell/keys'
import { useShellLayout } from '../shell/layout'
import { useGraph } from '../canvas/graphContext'
import { CREDIT_ROLE_NOUNS } from '../library/types'
import type { usePlayback } from '../playback/usePlayback'
import { AddToPlaylistButton } from '../panels/AddToPlaylistButton'
import { MusicMenu } from '../panels/MusicMenu'
import { queueAndSay } from '../panels/musicActions'
import {
  groupResults,
  musicTarget,
  playItem,
  useReleaseYears,
  useSearchRelations,
  useSearchResults,
  type Filter,
  type Item,
} from './searchData'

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
 * Keys: ↑↓ move through every row in display order, ↵ opens, ⇧↵ plays,
 * ⌘↵ adds to the queue, ⌥↵ opens a track's playlist picker, esc closes.
 * A track's or an album's menu (#588: play next, add to queue, add to
 * playlist) opens from a right-click on its row, from "more" on the
 * cursor's row, or with Shift+F10 or the Menu key in the field, for the
 * cursor's row; the field takes the focus back when it closes. */

const FILTERS: { id: Filter; label: string }[] = [
  { id: 'all', label: 'all' },
  { id: 'artist', label: 'artists' },
  { id: 'release', label: 'albums' },
  { id: 'recording', label: 'tracks' },
  { id: 'credit', label: 'people' },
  { id: 'playlist', label: 'playlists' },
]

/* What each person did, from the lines the graph already holds, in the
 * Words table's nouns and the people tab's order: "producer · mixer"
 * (#603). It said "producer" for everyone the people chip found. */
function rolesByPerson(edges: readonly { to_node: number; type: string }[]): Map<number, string> {
  const held = new Map<number, Set<string>>()
  for (const edge of edges) {
    if (!Object.hasOwn(CREDIT_ROLE_NOUNS, edge.type)) continue
    let types = held.get(edge.to_node)
    if (!types) held.set(edge.to_node, (types = new Set()))
    types.add(edge.type)
  }
  const order = Object.keys(CREDIT_ROLE_NOUNS)
  return new Map([...held].map(([id, types]) => [id, order.filter((type) => types.has(type)).map((type) => CREDIT_ROLE_NOUNS[type]).join(' · ')]))
}

type SearchPaletteProps = {
  onClose: () => void
  onOpen: (id: number) => void
  onOpenPlaylist: (id: number) => void
  playback: ReturnType<typeof usePlayback>
}

export function SearchPalette({ onClose, onOpen, onOpenPlaylist, playback }: SearchPaletteProps) {
  const layout = useShellLayout()
  const graph = useGraph()
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [cursor, setCursor] = useState(0)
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
  const roles = useMemo(() => rolesByPerson(graph.edges), [graph.edges])

  const counts = useMemo(() => {
    const c: Record<Exclude<Filter, 'all'>, number> = { artist: 0, release: 0, recording: 0, credit: 0, playlist: 0 }
    for (const item of items) c[item.kind]++
    return c
  }, [items])

  const { top, groups } = groupResults(items, filter)
  const order = [...(top ? [top] : []), ...groups.flatMap((g) => g.rows)]
  const selected = order[Math.min(cursor, order.length - 1)] ?? null

  const years = useReleaseYears(order.filter((item) => item.kind === 'release').map((item) => item.id))

  // A new query or filter starts the cursor back at the top result.
  const [cursorFor, setCursorFor] = useState({ query, filter })
  if (cursorFor.query !== query || cursorFor.filter !== filter) {
    setCursorFor({ query, filter })
    setCursor(0)
    setPickingFor(null)
  }

  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [cursor])

  const subtitle = (item: Item): string => {
    const node = graph.byId.get(item.id)
    switch (item.kind) {
      case 'artist':
        return `artist · ${plural(relations.releasesOf.get(item.id)?.length ?? 0, 'album')}`
      case 'credit':
        return roles.get(item.id) ?? 'person'
      case 'release': {
        const parts = [
          'album',
          years.get(item.id),
          relations.trackCount.has(item.id) ? plural(relations.trackCount.get(item.id)!, 'track') : null,
        ]
        return parts.filter(Boolean).join(' · ')
      }
      case 'recording': {
        const release = relations.releaseOf.get(item.id)
        return (release != null ? graph.byId.get(release)?.title : null) ?? node?.subtitle ?? ''
      }
      case 'playlist': {
        const playlist = playlists.find((p) => p.id === item.id)
        return playlist ? `playlist · ${plural(playlist.track_count, 'track')}` : 'playlist'
      }
    }
  }

  const open = (item: Item) => {
    if (item.kind === 'playlist') onOpenPlaylist(item.id)
    else onOpen(item.id)
  }

  const pickingChange = (item: Item, next: boolean) => {
    setPickingFor(next ? item.key : null)
    // Back to the field once it closes, after the picker hands the focus to
    // its button.
    if (!next) requestAnimationFrame(() => inputRef.current?.focus())
  }

  const play = (item: Item) => {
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
      setCursor((c) => Math.min(order.length - 1, c + 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setCursor((c) => Math.max(0, c - 1))
    } else if (isMenuKey(e) && selected && musicTarget(selected)) {
      e.preventDefault()
      const row = document.getElementById(`search-${selected.key}`)
      if (row) openMenu(selected, row, 'first')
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

  const trackTotal = graph.nodes.reduce((n, node) => n + (node.type === 'recording' ? 1 : 0), 0)
  const showResults = hits != null && items.length > 0
  const noMatches = hits != null && !pending && items.length === 0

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
        <div className="flex h-[58px] shrink-0 items-center gap-[12px] border-b border-[var(--color-line)] px-[18px]">
          <Icon name="search" size={20} className="text-[var(--color-ink)]" />
          <input
            ref={inputRef}
            autoFocus
            role="combobox"
            aria-expanded={showResults}
            aria-controls="search-results"
            aria-activedescendant={selected ? `search-${selected.key}` : undefined}
            aria-label="Search artists, albums, tracks"
            placeholder="Search artists, albums, tracks"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="min-w-0 flex-1 bg-transparent text-[18px] text-[var(--color-ink)] caret-[var(--color-accent)] outline-none placeholder:text-[var(--color-ink-3)]"
          />
          <Kbd>esc</Kbd>
        </div>

        {showResults && (
          <>
            <div className="flex shrink-0 flex-wrap gap-[6px] px-[16px] pt-[12px]">
              {FILTERS.map((f) => (
                <Chip key={f.id} active={filter === f.id} count={f.id === 'all' ? undefined : counts[f.id]} onClick={() => setFilter(f.id)}>
                  {f.label}
                </Chip>
              ))}
            </div>
            <div
              ref={listRef}
              id="search-results"
              role="listbox"
              aria-label="Results"
              className="grid min-h-0 grid-cols-[240px_minmax(0,1fr)] gap-[20px] overflow-y-auto p-[16px]"
            >
              {top ? (
                <TopResult
                  item={top}
                  subtitle={subtitle(top)}
                  selected={selected === top}
                  onPlay={() => play(top)}
                  onOpen={() => open(top)}
                  onHover={() => setCursor(0)}
                  picking={pickingFor === top.key}
                  onPickingChange={(next) => pickingChange(top, next)}
                  menu={menu}
                  menuOpen={menuTarget != null && menuFor === top}
                  onMenu={(anchor, focus) => openMenu(top, anchor, focus)}
                />
              ) : (
                <div />
              )}
              <div className="flex min-w-0 flex-col gap-[6px]">
                {groups
                  .filter((g) => g.rows.length > 0)
                  .map((group, gi) => (
                    <div key={group.type} className={`flex flex-col ${gi > 0 ? 'mt-[6px]' : ''}`}>
                      <SectionLabel className="h-[24px]">{FILTERS.find((f) => f.id === group.type)!.label}</SectionLabel>
                      {group.rows.map((item) => (
                        <ResultRow
                          key={item.key}
                          item={item}
                          subtitle={subtitle(item)}
                          duration={item.kind === 'recording' ? formatDuration(graph.byId.get(item.id)?.canonical_duration_ms) : null}
                          selected={selected === item}
                          onOpen={() => open(item)}
                          onHover={() => setCursor(order.indexOf(item))}
                          picking={pickingFor === item.key}
                          onPickingChange={(next) => pickingChange(item, next)}
                          menu={menu}
                          menuOpen={menuTarget != null && menuFor === item}
                          onMenu={(anchor, focus) => openMenu(item, anchor, focus)}
                        />
                      ))}
                    </div>
                  ))}
              </div>
            </div>
          </>
        )}

        {noMatches && (
          <div className="flex flex-col items-center gap-[8px] px-[24px] pt-[48px] pb-[52px] text-center">
            <Icon name="search" size={28} className="text-[var(--color-ink-3)]" />
            <span className="text-heading text-[var(--color-ink)]">No matches for “{query.trim()}”</span>
            <span className="text-[length:var(--text-secondary)] leading-[18px] text-[var(--color-ink-2)]">
              Try fewer words, or part of an artist or album name.
            </span>
          </div>
        )}

        <div className="flex h-[42px] shrink-0 items-center gap-[16px] border-t border-[var(--color-line)] px-[16px] text-small text-[var(--color-ink-2)]">
          <Hint keys={['↑', '↓']}>move</Hint>
          <Hint keys={['↵']}>open</Hint>
          <Hint keys={['⇧↵']}>play</Hint>
          <Hint keys={[`${MOD_KEY_LABEL}↵`]}>add to queue</Hint>
          <Hint keys={[`${ALT_KEY_LABEL}↵`]}>add to playlist</Hint>
          <span className="mono ml-auto text-[var(--color-ink-3)]">{plural(trackTotal, 'track')}</span>
        </div>
      </div>
      {menuTarget && <MusicMenu menu={menu} target={menuTarget} queueTracks={playback.queueTracks} />}
    </div>
  )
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
      id={`search-${item.key}`}
      role="option"
      aria-selected={selected}
      onPointerEnter={onHover}
      onContextMenu={contextMenuFor(item, onMenu)}
      className={`flex flex-col gap-[10px] self-start rounded-[16px] p-[16px] transition-colors duration-[var(--motion-fast)] ${
        selected ? 'bg-[var(--color-wash-2)]' : 'bg-[var(--color-wash)]'
      }`}
    >
      <SectionLabel>top result</SectionLabel>
      <Artwork item={item} size={112} />
      <div className="flex min-w-0 flex-col gap-[2px]">
        <span title={item.title} className="line-clamp-2 text-title text-[var(--color-ink)]">
          {item.title}
        </span>
        <span className="truncate text-small text-[var(--color-ink-2)]">{subtitle}</span>
      </div>
      <div className="flex gap-[6px]">
        {item.kind !== 'credit' && (
          <Button variant="primary" icon="play" onClick={onPlay}>
            play
          </Button>
        )}
        <Button variant="secondary" onClick={onOpen}>
          open
        </Button>
        {item.kind === 'recording' && <AddToPlaylistButton nodeId={item.id} open={picking} onOpenChange={onPickingChange} />}
        {musicTarget(item) && <ResultMore menu={menu} open={menuOpen} onMenu={onMenu} />}
      </div>
    </div>
  )
}

/* A result. A track's row, while it's under the cursor (the pointer or
 * the arrow keys) or its picker is open, has add to playlist at its end
 * (#447), beside the option rather than inside it, and a track's or an
 * album's has "more" there too (#588). */
function ResultRow({
  item,
  subtitle,
  duration,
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
  subtitle: string
  duration: string | null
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
  const menuable = musicTarget(item) != null
  const end = selected ? (
    <Kbd>↵</Kbd>
  ) : duration ? (
    <span className="mono text-[length:var(--text-mono)] text-[var(--color-ink-2)]">{duration}</span>
  ) : null
  return (
    <div
      onPointerMove={onHover}
      onContextMenu={contextMenuFor(item, onMenu)}
      className={`-mx-[8px] flex items-center rounded-[var(--radius-control)] transition-colors duration-[var(--motion-fast)] ${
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
        className={`grid min-w-0 flex-1 items-center gap-[10px] px-[8px] text-left ${
          track
            ? 'h-[44px] grid-cols-[32px_minmax(0,1fr)_auto]'
            : person
              ? 'h-[48px] grid-cols-[minmax(0,1fr)_auto]'
              : 'h-[48px] grid-cols-[40px_minmax(0,1fr)_auto]'
        }`}
      >
        {!person && <Artwork item={item} size={track ? 32 : 40} />}
        <span className="flex min-w-0 flex-col">
          <span title={item.title} className="truncate text-[length:var(--text-body)] leading-[20px] font-medium text-[var(--color-ink)]">
            {item.title}
          </span>
          <span className="truncate text-small text-[var(--color-ink-2)]">{subtitle}</span>
        </span>
        {person ? (
          <span className="flex items-center gap-[10px]">
            {end}
            <CoverArt nodeId={item.id} size="thumb" radius="round" absent="none" className="size-[28px]" />
          </span>
        ) : (
          (end ?? <span />)
        )}
      </button>
      {menuable && (selected || picking || menuOpen) && (
        <span className="-ml-[2px] flex pr-[8px]">
          {track && <AddToPlaylistButton nodeId={item.id} size={26} open={picking} onOpenChange={onPickingChange} />}
          <ResultMore menu={menu} open={menuOpen} onMenu={onMenu} size={26} />
        </span>
      )}
    </div>
  )
}
