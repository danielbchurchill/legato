import { useMemo, type ReactNode, type RefObject } from 'react'
import { CoverArt } from '../ui/CoverArt'
import { Icon } from '../ui/Icon'
import { PlayCircle } from '../ui/PlayCircle'
import { SectionLabel } from '../ui/SectionLabel'
import { formatDuration, plural } from '../ui/format'
import { useGraph, type GraphData } from '../canvas/graphContext'
import { addRecentSearch, useRecentSearches } from '../search/recents'
import { playItem, useReleaseYears, useSearchRelations, type Group, type Item, type SearchRelations } from '../search/searchData'
import type { usePlayback } from '../playback/usePlayback'
import { holdAlbumProps, holdRowProps, useTrackHoldMenu } from './useTrackHoldMenu'
import { PageScroller, TabHeader } from './PhonePage'
import type { PhoneSearchState } from './searchState'

/* The phone's search tab (#389; Legato v4, #643). A full-height page: the
 * header, "Search" with the avatar opposite, a 44px field across the width
 * with its text at 16px, and the results under it. It's the palette's
 * search (searchData.ts): the same matches, ranked the same way, with the
 * same top result. Under the top result, the palette's groups in the
 * palette's order (#463): artists, albums, tracks, producers (the producers
 * and engineers credited on tracks), then playlists.
 *
 * The field takes the focus in the tap that selects the tab (PhoneShell),
 * so iOS raises the keyboard. A result pushes its details on this tab, so
 * back comes back to the results with the query still there. Enter opens
 * the top result.
 *
 * An empty query lists the recent searches (#641, search/recents.ts, the
 * store the palette keeps), as their result rows would be. The handoff's
 * "commands" section follows with the command registry. */

type Playback = ReturnType<typeof usePlayback>

const GROUP_LABEL: Record<Group['type'], string> = {
  artist: 'artists',
  release: 'albums',
  recording: 'tracks',
  credit: 'producers',
  playlist: 'playlists',
}

type SearchTabProps = {
  search: PhoneSearchState
  playback: Playback
  onOpenYou: () => void
  /** The field, which the shell focuses as the tab opens. */
  inputRef: RefObject<HTMLInputElement | null>
  onOpenNode: (id: number) => void
  onOpenPlaylist: (id: number) => void
}

/** The search tab's root. */
export function SearchTab({ search, playback, onOpenYou, inputRef, onOpenNode, onOpenPlaylist }: SearchTabProps) {
  const { top } = search
  const open = (item: Item) => {
    addRecentSearch(item)
    if (item.kind === 'playlist') onOpenPlaylist(item.id)
    else onOpenNode(item.id)
  }
  const submit = () => {
    if (top) open(top)
  }
  return (
    <>
      <TabHeader title="Search" onOpenYou={onOpenYou} />
      <div className="shrink-0 px-[16px] pt-[8px] pb-[4px]">
        <SearchField search={search} inputRef={inputRef} onSubmit={submit} />
      </div>
      <PageScroller>
        <SearchResultsList search={search} playback={playback} onOpenNode={onOpenNode} onOpenPlaylist={onOpenPlaylist} />
      </PageScroller>
    </>
  )
}

type SearchFieldProps = {
  search: PhoneSearchState
  /** Enter: open the top result. */
  onSubmit: () => void
  inputRef: RefObject<HTMLInputElement | null>
}

/* The phone's text field (TextField's lg well): 44px, sunk into the page,
 * its text at 16px, the smallest iOS focuses without zooming the page. The
 * well is the field's label, so a tap on its border lands in the field too.
 * A clear button shows while there's something to clear. Escape clears it,
 * then lets the field go. */
export function SearchField({ search, onSubmit, inputRef }: SearchFieldProps) {
  return (
    <label className="focus-ring-well flex h-[44px] min-w-0 items-center gap-[6px] rounded-[var(--radius-control)] border border-[var(--color-line)] bg-[var(--color-sunken)] pr-[6px] pl-[12px] transition-[border-color] duration-[var(--motion-fast)]">
      <input
        ref={inputRef}
        type="text"
        aria-label="Search music and people"
        placeholder="Music or people"
        enterKeyHint="search"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        value={search.query}
        onChange={(e) => search.setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            onSubmit()
          } else if (e.key === 'Escape') {
            e.preventDefault()
            if (search.query !== '') search.setQuery('')
            else e.currentTarget.blur()
          }
        }}
        className="h-full min-w-0 flex-1 bg-transparent text-[16px] leading-[20px] text-[var(--color-ink)] outline-none placeholder:text-[var(--color-ink-3)]"
      />
      {search.query !== '' && (
        // 28px, in a 44px target.
        <button
          type="button"
          aria-label="Clear search"
          onClick={() => {
            search.setQuery('')
            inputRef.current?.focus()
          }}
          className="touch-target grid size-[28px] shrink-0 place-items-center rounded-full bg-[var(--color-wash-2)] text-[var(--color-ink-2)]"
        >
          <Icon name="cancel" size={14} />
        </button>
      )}
    </label>
  )
}

type SearchResultsProps = {
  search: PhoneSearchState
  playback: Playback
  onOpenNode: (id: number) => void
  onOpenPlaylist: (id: number) => void
}

/* What's under the field: the recent searches for an empty query, and
 * otherwise the results. */
export function SearchResultsList({ search, playback, onOpenNode, onOpenPlaylist }: SearchResultsProps) {
  const graph = useGraph()
  const relations = useSearchRelations()
  const { query, results, top, groups } = search
  const people = usePeopleFacts(graph, relations)
  const empty = !query.trim()
  // The last results opened from search, on an empty query, while the
  // library still has them, as the palette lists them.
  const allRecents = useRecentSearches()
  const recents = empty
    ? allRecents.filter((item) =>
        item.kind === 'playlist'
          ? results.playlists.length === 0 || results.playlists.some((p) => p.id === item.id)
          : graph.byId.has(item.id),
      )
    : []
  const shown = empty ? recents : [...(top ? [top] : []), ...groups.flatMap((g) => g.rows)]
  const years = useReleaseYears(shown.filter((item) => item.kind === 'release').map((item) => item.id))
  // A held track or album opens its menu (TrackHoldMenu.tsx, #588); a tap
  // still opens it.
  const { holdRef, menu } = useTrackHoldMenu({ playback, onOpenNode })
  const holdProps = (item: Item) =>
    item.kind === 'recording'
      ? holdRowProps(item.id, relations.releaseOf.get(item.id), item.title)
      : item.kind === 'release'
        ? holdAlbumProps(item.id, item.title)
        : {}

  const open = (item: Item) => {
    addRecentSearch(item)
    if (item.kind === 'playlist') onOpenPlaylist(item.id)
    else onOpenNode(item.id)
  }

  const subtitle = (item: Item): string => {
    const node = graph.byId.get(item.id)
    switch (item.kind) {
      case 'artist':
        return ['artist', plural(relations.releasesOf.get(item.id)?.length ?? 0, 'album'), plural(people.tracksOf(item.id), 'track')].join(
          ' · ',
        )
      case 'credit': {
        const facts = people.credit(item.id)
        return [facts.role, facts.with ? `worked with ${facts.with}` : null].filter(Boolean).join(' · ')
      }
      case 'release':
        return [node?.subtitle, years.get(item.id)].filter(Boolean).join(' · ') || 'album'
      case 'recording':
        return node?.subtitle ?? ''
      case 'playlist': {
        const playlist = results.playlists.find((p) => p.id === item.id)
        return playlist ? `playlist · ${plural(playlist.track_count, 'track')}` : 'playlist'
      }
    }
  }

  const row = (item: Item) => (
    <ResultRow
      key={item.key}
      item={item}
      subtitle={subtitle(item)}
      trailing={
        item.kind === 'recording'
          ? formatDuration(graph.byId.get(item.id)?.canonical_duration_ms)
          : item.kind === 'credit'
            ? plural(people.credit(item.id).tracks, 'track')
            : null
      }
      holdProps={holdProps(item)}
      onOpen={() => open(item)}
    />
  )

  if (empty) {
    if (recents.length === 0) {
      return <p className="px-[20px] pt-[12px] text-secondary text-[var(--color-ink-3)]">Artists, albums, tracks and people</p>
    }
    return (
      <div ref={holdRef} className="flex flex-col px-[16px] pb-[20px] [-webkit-touch-callout:none]">
        <section aria-label="recent" className="flex flex-col">
          <GroupLabel first>recent</GroupLabel>
          {recents.map(row)}
        </section>
        {menu}
      </div>
    )
  }

  if (results.hits != null && !results.pending && results.items.length === 0) {
    return <Nothing title={`No matches for “${query.trim()}”`} body="Try fewer words, or part of an artist or album name." />
  }

  return (
    <div ref={holdRef} className="flex flex-col px-[16px] pb-[20px] [-webkit-touch-callout:none]">
      {top && (
        <>
          <GroupLabel first>top result</GroupLabel>
          <div
            {...holdProps(top)}
            className="flex items-center rounded-[16px] bg-[var(--color-wash)] pr-[12px] transition-colors duration-[var(--motion-fast)] data-[held]:bg-[var(--color-wash-2)]"
          >
            <button type="button" onClick={() => open(top)} className="flex min-w-0 flex-1 items-center gap-[14px] p-[12px] text-left">
              <Artwork item={top} size={56} />
              <span className="flex min-w-0 flex-col">
                <span className="truncate text-[17px] leading-[22px] font-medium text-[var(--color-ink)]">{top.title}</span>
                <span className="truncate text-secondary text-[var(--color-ink-2)]">{subtitle(top)}</span>
              </span>
            </button>
            {/* A producer has no one thing to play. */}
            {top.kind !== 'credit' && (
              <PlayCircle
                size={44}
                label={`Play ${top.title}`}
                disabled={playback.queueBusy}
                onClick={() => {
                  addRecentSearch(top)
                  playItem(top, playback, graph, relations)
                }}
              />
            )}
          </div>
        </>
      )}
      {groups
        .filter((group) => group.rows.length > 0)
        .map((group) => (
          <section key={group.type} aria-label={GROUP_LABEL[group.type]} className="flex flex-col">
            <GroupLabel>{GROUP_LABEL[group.type]}</GroupLabel>
            {group.rows.map(row)}
          </section>
        ))}
      {menu}
    </div>
  )
}

/* Nothing found, said in the middle of the page. */
function Nothing({ title, body }: { title: string; body: string }) {
  return (
    <div className="flex flex-col items-center gap-[8px] px-[24px] pt-[40px] pb-[40px] text-center">
      <Icon name="search" size={28} className="text-[var(--color-ink-3)]" />
      <span className="text-heading text-[var(--color-ink)]">{title}</span>
      <span className="text-secondary text-[var(--color-ink-2)]">{body}</span>
    </div>
  )
}

/* The handoff's group labels: 12/500 ink-2, 16px above each group but the
 * first, which sits 4px under the field. */
function GroupLabel({ children, first = false }: { children: ReactNode; first?: boolean }) {
  return <SectionLabel className={`px-[4px] ${first ? 'pt-[4px] pb-[6px]' : 'pt-[16px] pb-[4px]'}`}>{children}</SectionLabel>
}

/* A row: an artist or an album at 60px with a 48px cover or photo, a track
 * at 52px with a 40px cover and its duration, and a person at 60px, their
 * name first, then their track count and a 28px picture when they have
 * one. A track's title is regular weight; everything else's is 500. */
function ResultRow({
  item,
  subtitle,
  trailing,
  holdProps,
  onOpen,
}: {
  item: Item
  subtitle: string
  trailing: string | null
  /** A track's or an album's data-hold-* attributes, which let a hold
   * open its menu. */
  holdProps: Record<string, string>
  onOpen: () => void
}) {
  const track = item.kind === 'recording'
  const person = item.kind === 'credit'
  return (
    <button
      type="button"
      onClick={onOpen}
      {...holdProps}
      className={`flex w-full items-center gap-[12px] rounded-[var(--radius-control)] px-[4px] text-left transition-colors duration-[var(--motion-fast)] data-[held]:bg-[var(--color-wash-2)] ${track ? 'h-[52px]' : 'h-[60px]'}`}
    >
      {/* Legato v4 (#633): a person's name leads the row, so people's names
       * line up whether or not they have a picture. */}
      {!person && <Artwork item={item} size={track ? 40 : 48} />}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className={`truncate text-[15px] leading-[20px] text-[var(--color-ink)] ${track ? '' : 'font-medium'}`}>{item.title}</span>
        <span className="truncate text-secondary text-[var(--color-ink-2)]">{subtitle}</span>
      </span>
      {trailing && (
        <span
          className={`mono shrink-0 text-[length:var(--text-mono)] ${track ? 'text-[var(--color-ink-2)]' : 'text-[var(--color-ink-3)]'}`}
        >
          {trailing}
        </span>
      )}
      {person && <CoverArt nodeId={item.id} size="thumb" radius="round" absent="none" className="size-[28px]" />}
    </button>
  )
}

/* Covers are square with the art radius (5px on a track's 40px); an artist
 * is round. A person is round too, and only when they have a picture: no
 * circle stands in for one (Legato v4, #633). */
function Artwork({ item, size }: { item: Item; size: number }) {
  if (item.kind === 'playlist') {
    return (
      <span
        className="grid shrink-0 place-items-center rounded-[var(--radius-art)] bg-[var(--color-wash-2)] text-[var(--color-ink-2)]"
        style={{ width: size, height: size }}
      >
        <Icon name="list" size={Math.round(size * 0.45)} />
      </span>
    )
  }
  if (item.kind === 'credit') {
    return <CoverArt nodeId={item.id} size="thumb" radius="round" absent="none" style={{ width: size, height: size }} />
  }
  return (
    <CoverArt
      nodeId={item.id}
      size="thumb"
      radius={item.kind === 'artist' ? 'round' : size <= 40 ? 'none' : 'art'}
      className={item.kind === 'recording' && size <= 40 ? 'rounded-[5px]' : ''}
      style={{ width: size, height: size }}
    />
  )
}

type CreditFacts = { role: string; with: string | null; tracks: number }

/* What the graph says about the people in the results: how many tracks the
 * map files under an artist, and for a producer or engineer what they did,
 * how many tracks they're credited on, and the artist they worked with
 * most. */
function usePeopleFacts(graph: GraphData, relations: SearchRelations) {
  return useMemo(() => {
    const artistTracks = new Map<number, number>()
    for (const node of graph.nodes) {
      if (node.type !== 'recording') continue
      const artist = relations.clusterOf.get(node.id)
      if (artist != null) artistTracks.set(artist, (artistTracks.get(artist) ?? 0) + 1)
    }
    const credits = new Map<number, { produced: Set<number>; engineered: Set<number>; artists: Map<number, number> }>()
    for (const edge of graph.edges) {
      if (edge.type !== 'produced_by' && edge.type !== 'engineered_by') continue
      const entry = credits.get(edge.to_node) ?? { produced: new Set(), engineered: new Set(), artists: new Map() }
      ;(edge.type === 'produced_by' ? entry.produced : entry.engineered).add(edge.from_node)
      const artist = relations.clusterOf.get(edge.from_node)
      if (artist != null) entry.artists.set(artist, (entry.artists.get(artist) ?? 0) + 1)
      credits.set(edge.to_node, entry)
    }
    return {
      tracksOf: (artistId: number) => artistTracks.get(artistId) ?? 0,
      credit: (creditId: number): CreditFacts => {
        const entry = credits.get(creditId)
        if (!entry) return { role: 'producer', with: null, tracks: 0 }
        let best: number | null = null
        for (const [artist, count] of entry.artists) if (best == null || count > (entry.artists.get(best) ?? 0)) best = artist
        return {
          role: entry.produced.size >= entry.engineered.size ? 'producer' : 'engineer',
          with: best != null ? (graph.byId.get(best)?.title ?? null) : null,
          tracks: new Set([...entry.produced, ...entry.engineered]).size,
        }
      },
    }
  }, [graph, relations])
}
