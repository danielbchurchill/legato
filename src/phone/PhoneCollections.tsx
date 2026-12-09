import { useState, type ReactNode } from 'react'
import { Button } from '../ui/Button'
import { CoverArt } from '../ui/CoverArt'
import { Icon } from '../ui/Icon'
import { Mosaic } from '../ui/Mosaic'
import { Popover } from '../ui/Popover'
import { TextField } from '../ui/TextField'
import { plural } from '../ui/format'
import { TouchLayoutContext } from '../ui/touchLayout'
import { EmptyCollections } from '../panels/CollectionsPanel'
import { createPlaylist, useFavourites, usePlaylists, type Favourite, type PlaylistSummary } from '../panels/collectionsData'
import { pushPhoneEntry } from './navigation'
import { PageScroller, TabHeader } from './PhonePage'

/* The phone's collections tab (Legato v4, #643): the header with a "new"
 * button that offers the desktop's new playlist or import, then
 * "playlists", a label with the count over a two-column grid. Favourites
 * come first when there are any, a tile with the heart on wash-2; each
 * playlist is its 2×2 cover mosaic, the four albums the server picked and
 * kept (#462). The handoff's "recently played" row waits for History
 * (#642).
 *
 * Favourites, a playlist and the import form push as pages on this tab
 * (PhonePages.tsx), so back, Android's gesture included, leaves them. A
 * playlist and the import form are the desktop's own pages: the handoff
 * draws neither.
 *
 * The tab is a touch layout (touchLayout.ts), as the pushed pages are, so
 * every Button and Chip in it takes taps across 44px. */

type PhoneCollectionsProps = {
  onOpenYou: () => void
}

export function PhoneCollections({ onOpenYou }: PhoneCollectionsProps) {
  const { playlists } = usePlaylists()
  const favourites = useFavourites()
  const [naming, setNaming] = useState(false)
  const [newName, setNewName] = useState('')

  const startNew = () => {
    setNewName('')
    setNaming(true)
  }
  const create = async () => {
    const name = newName.trim()
    if (!name) return
    const playlist = await createPlaylist(name)
    setNaming(false)
    pushPhoneEntry({ kind: 'playlist', playlistId: playlist.id })
  }
  const startImport = () => pushPhoneEntry({ kind: 'import' })

  // Nothing until both have answered, so the count doesn't step.
  const loaded = playlists != null && favourites != null
  const count = loaded ? playlists.length + (favourites.length > 0 ? 1 : 0) : 0

  return (
    <TouchLayoutContext.Provider value={true}>
      <TabHeader title="Collections" onOpenYou={onOpenYou}>
        <NewMenu onNew={startNew} onImport={startImport} />
      </TabHeader>
      {naming && (
        <form
          className="flex shrink-0 items-center gap-[8px] px-[16px] pt-[8px]"
          onSubmit={(e) => {
            e.preventDefault()
            void create()
          }}
        >
          <TextField
            prose
            size="lg"
            autoFocus
            value={newName}
            onChange={setNewName}
            label="New playlist name"
            placeholder="Playlist name"
            onEscape={() => setNaming(false)}
            className="flex-1"
          />
          <Button variant="primary" size="lg" type="submit" disabled={!newName.trim()}>
            Create
          </Button>
        </form>
      )}
      <PageScroller className="px-[16px]">
        {loaded &&
          (count === 0 && !naming ? (
            <EmptyCollections large onNew={startNew} onImport={startImport} />
          ) : (
            <>
              <div className="mt-[4px] flex min-h-[44px] items-center justify-between">
                <span className="text-label text-[var(--color-ink-2)]">playlists</span>
                <span className="mono text-mono text-[var(--color-ink-2)]">{count}</span>
              </div>
              <ul aria-label="Collections" className="grid grid-cols-2 gap-x-[14px] gap-y-[16px]">
                {favourites.length > 0 && <FavouritesTile count={favourites.length} />}
                {playlists.map((playlist) => (
                  <PlaylistTile key={playlist.id} playlist={playlist} />
                ))}
              </ul>
            </>
          ))}
      </PageScroller>
    </TouchLayoutContext.Provider>
  )
}

/* "new", the handoff's secondary pill: 36px on --color-wash-2, inside a
 * 44px target (the touch-target utility). It opens the desktop's add
 * menu. */
function NewMenu({ onNew, onImport }: { onNew: () => void; onImport: () => void }) {
  return (
    <Popover
      label="New collection"
      placement="bottom"
      align="end"
      className="w-[200px] p-[6px]"
      trigger={({ open, ...props }) => (
        <button
          type="button"
          {...props}
          className={`touch-target inline-flex h-[36px] shrink-0 items-center gap-[6px] rounded-full pr-[14px] pl-[10px] text-[length:var(--text-secondary)] leading-none font-medium text-[var(--color-ink)] transition-colors duration-[var(--motion-fast)] ${
            open ? 'bg-[var(--color-line-strong)]' : 'bg-[var(--color-wash-2)]'
          }`}
        >
          <Icon name="add" size={16} />
          new
        </button>
      )}
    >
      {(close) => (
        <div className="flex flex-col">
          <MenuItem
            onClick={() => {
              close()
              onNew()
            }}
          >
            New playlist
          </MenuItem>
          <MenuItem
            onClick={() => {
              close()
              onImport()
            }}
          >
            Import
          </MenuItem>
        </div>
      )}
    </Popover>
  )
}

function MenuItem({ onClick, children }: { onClick: () => void; children: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex h-[44px] w-full items-center rounded-[8px] px-[10px] text-left text-[length:var(--text-body)] text-[var(--color-ink)]"
    >
      {children}
    </button>
  )
}

/* A collection's tile, as the handoff draws one: the square art, 6px, the
 * name (15/500) and a line in mono. */
function Tile({ name, line, art, onOpen }: { name: string; line: string; art: ReactNode; onOpen: () => void }) {
  return (
    <li className="min-w-0">
      <button type="button" onClick={onOpen} className="flex w-full min-w-0 flex-col gap-[2px] text-left">
        <span className="mb-[6px] block">{art}</span>
        <span className="truncate text-[15px] leading-[20px] font-medium text-[var(--color-ink)]">{name}</span>
        <span className="mono truncate text-mono text-[var(--color-ink-2)]">{line}</span>
      </button>
    </li>
  )
}

/* Favourites: the heart, filled, in the accent, on wash-2. */
function FavouritesTile({ count }: { count: number }) {
  return (
    <Tile
      name="Favourites"
      line={plural(count, 'favourite')}
      onOpen={() => pushPhoneEntry({ kind: 'favourites' })}
      art={
        <span className="grid aspect-square w-full place-items-center rounded-[var(--radius-art)] bg-[var(--color-wash-2)] text-[var(--color-accent)] shadow-[var(--shadow-art-edge)]">
          <Icon name="heart" size={56} filled />
        </span>
      }
    />
  )
}

/* A playlist's mosaic comes with it (#462), the same four the desktop
 * shows, 2px between the covers. */
function PlaylistTile({ playlist }: { playlist: PlaylistSummary }) {
  return (
    <Tile
      name={playlist.name}
      line={plural(playlist.track_count, 'track')}
      onOpen={() => pushPhoneEntry({ kind: 'playlist', playlistId: playlist.id })}
      art={<Mosaic nodeIds={playlist.cover_ids} radius={6} gap={2} className="aspect-square w-full" />}
    />
  )
}

/* ---- Favourites --------------------------------------------------------- */

/* What each favourite is, in the words the library uses. */
const KIND: Record<string, string> = { artist: 'artist', release: 'album', recording: 'track', credit: 'producer' }

/** Favourites' page, under its back row (PhonePages.tsx). */
export function FavouritesView({ onOpenNode }: { onOpenNode: (id: number) => void }) {
  const favourites = useFavourites()
  return (
    <>
      <h1 className="text-display text-[var(--color-ink)]">Favourites</h1>
      <span className="text-small text-[var(--color-ink-2)]">{favourites ? plural(favourites.length, 'favourite') : ' '}</span>
      {favourites != null &&
        (favourites.length === 0 ? (
          <p className="mt-[16px] text-[length:var(--text-secondary)] leading-[18px] text-[var(--color-ink-2)]">
            Anything you favourite with ♡ collects here.
          </p>
        ) : (
          <ul aria-label="Favourites" className="mt-[16px] grid grid-cols-2 gap-x-[14px] gap-y-[16px]">
            {favourites.map((item) => (
              <FavouriteTile key={item.id} item={item} onOpen={() => onOpenNode(item.id)} />
            ))}
          </ul>
        ))}
    </>
  )
}

/* The library grid's cell: an artist's photo round, anything else square. */
function FavouriteTile({ item, onOpen }: { item: Favourite; onOpen: () => void }) {
  const round = item.type === 'artist'
  return (
    <li className="min-w-0">
      <button
        type="button"
        onClick={onOpen}
        className={`flex w-full min-w-0 flex-col gap-[8px] ${round ? 'items-center text-center' : 'text-left'}`}
      >
        <CoverArt
          nodeId={item.id}
          size="thumb"
          radius={round ? 'round' : 'none'}
          className={`aspect-square w-full ${round ? '' : 'rounded-[8px]'}`}
        />
        <span className="flex w-full min-w-0 flex-col">
          <span className="truncate text-[length:var(--text-body)] leading-[19px] font-medium text-[var(--color-ink)]">{item.title}</span>
          <span className="truncate text-small text-[var(--color-ink-2)]">{KIND[item.type] ?? item.type}</span>
        </span>
      </button>
    </li>
  )
}
