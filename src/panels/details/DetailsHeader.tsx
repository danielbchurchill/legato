import { Button } from '../../ui/Button'
import { CoverArt } from '../../ui/CoverArt'
import { Equaliser } from '../../ui/Equaliser'
import { IconButton } from '../../ui/IconButton'
import { Menu, MoreButton } from '../../ui/Menu'
import { PlayCircle } from '../../ui/PlayCircle'
import { Tabs } from '../../ui/Tabs'
import { useMenu, type MenuAction } from '../../ui/useMenu'
import { useToast } from '../../ui/toastContext'
import { releasePlacement, useIsPlaced } from '../../canvas/placed'
import type { DetailsTabV4 } from '../../shell/panels'
import type { usePlayback } from '../../playback/usePlayback'
import { AddToPlaylistButton } from '../AddToPlaylistButton'
import { MusicMenu } from '../MusicMenu'
import { queueAndSay } from '../musicActions'
import type { NodeDetailsData, TracklistEntry } from '../nodeDetailsData'
import { TAB_LABEL } from './detailsTabs'
import { FavouriteButton } from './FavouriteButton'
import { useFadeIn } from './useFadeIn'

/* The details panel's header under its breadcrumb (Legato v4, #635), the
 * same for every node with art, to the pixel:
 *
 *   - the hero, 8px down: a 96px cover (120 in the wide panel), and beside
 *     it, centred on it, a 24px kind line ("album · 1965", "track 9 of 9 ·
 *     1965", or the equaliser and "playing · track 2 of 9"), the title in
 *     text-title on up to two lines, and the byline, each name a link. A
 *     track's kind line ends in a stepper to the previous and next track on
 *     its album;
 *   - the actions, 12px down, 32px: play (or, on the playing track, a 32px
 *     accent circle that pauses), play next for a track or shuffle for an
 *     album or an artist, then favourite, add to playlist and more, and
 *     "Show on the map" at the far right;
 *   - the tabs, 12px down, underlined.
 *
 * A track's cover is its album's, asked for by the album's node, so going
 * between an album and its tracks keeps the very same image element where
 * it was (TrackAlbum). The words fade into place instead.
 *
 * A person has no image slot (DESIGN.md, "People"); their header is W04's. */

type Playback = ReturnType<typeof usePlayback>

export type DetailsHeaderProps = {
  data: NodeDetailsData
  /** A track's album, in order, for its position and the stepper. */
  albumTracks: TracklistEntry[] | null
  /** The node shown is the playing track. */
  playing: boolean
  playback: Playback
  wide: boolean
  tabs: readonly DetailsTabV4[]
  tab: DetailsTabV4
  onTabChange: (tab: DetailsTabV4) => void
  /** A link: a visit. */
  onOpenNode: (id: number) => void
  /** The stepper: a visit that keeps the tab. */
  onStep: (id: number) => void
  onShowOnMap: (id: number) => void
  onEditTags: () => void
  onChangeCover: () => void
}

function yearOf(data: NodeDetailsData): string | null {
  const { summary } = data
  return summary && (summary.kind === 'release' || summary.kind === 'recording') ? (summary.releaseDate?.slice(0, 4) ?? null) : null
}

/** "track 9 of 9 · 1965" for a track on an album, "playing · track 2 of 9"
 * for the playing one, and the node's own kind line for anything else. */
function kindLine(data: NodeDetailsData, albumTracks: TracklistEntry[] | null, playing: boolean): string {
  if (data.node.type !== 'recording') return data.kindLine
  const at = albumTracks?.findIndex((t) => t.id === data.node.id) ?? -1
  const position = at >= 0 && albumTracks ? `track ${at + 1} of ${albumTracks.length}` : 'track'
  if (playing) return `playing · ${position}`
  return [position, yearOf(data)].filter(Boolean).join(' · ')
}

export function DetailsHeader({
  data,
  albumTracks,
  playing,
  playback,
  wide,
  tabs,
  tab,
  onTabChange,
  onOpenNode,
  onStep,
  onShowOnMap,
  onEditTags,
  onChangeCover,
}: DetailsHeaderProps) {
  const { node } = data
  const person = node.type === 'credit'
  const track = node.type === 'recording'
  // A track's art is its album's: the same URL, so the same image element.
  const coverId = track && data.albumId != null ? data.albumId : node.id
  const words = useFadeIn<HTMLDivElement>(node.id)
  const at = track && albumTracks ? albumTracks.findIndex((t) => t.id === node.id) : -1
  const previous = at > 0 && albumTracks ? albumTracks[at - 1] : null
  const next = at >= 0 && albumTracks && at < albumTracks.length - 1 ? albumTracks[at + 1] : null

  return (
    <>
      <div className="mt-[8px] flex shrink-0 items-stretch gap-[12px]">
        {!person && (
          <CoverArt
            nodeId={coverId}
            size="thumb"
            radius={node.type === 'artist' ? 'round' : 'art'}
            alt={`Cover art for ${node.title}`}
            className={`self-start ${wide ? 'size-[120px]' : 'size-[96px]'}`}
          />
        )}
        <div ref={words} data-hero-words className="flex min-w-0 flex-1 flex-col justify-center gap-[2px]">
          <div className="flex min-h-[24px] items-center gap-[6px] text-small text-[var(--color-ink-2)]">
            {playing && <Equaliser playing={playback.status.playing} />}
            <span className="min-w-0 truncate">{kindLine(data, albumTracks, playing)}</span>
            {track && albumTracks && albumTracks.length > 1 && (
              <span className="ml-auto flex shrink-0">
                <IconButton
                  icon="chevron-left"
                  label="Previous track on this album"
                  size={24}
                  iconSize={14}
                  disabled={previous == null}
                  onClick={() => previous && onStep(previous.id)}
                />
                <IconButton
                  icon="chevron-right"
                  label="Next track on this album"
                  size={24}
                  iconSize={14}
                  disabled={next == null}
                  onClick={() => next && onStep(next.id)}
                />
              </span>
            )}
          </div>
          <h2 className="line-clamp-2 text-title [overflow-wrap:anywhere] text-[var(--color-ink)]">{node.title}</h2>
          <HeroByline data={data} onOpenNode={onOpenNode} />
        </div>
      </div>

      <Actions
        data={data}
        playing={playing}
        playback={playback}
        onShowOnMap={onShowOnMap}
        onEditTags={onEditTags}
        onChangeCover={onChangeCover}
      />

      <Tabs
        label="Details"
        variant="underline"
        options={tabs.map((value) => ({ value, label: TAB_LABEL[value] }))}
        value={tab}
        onChange={onTabChange}
        className="mt-[12px] w-full border-b border-[var(--color-line)]"
      />
    </>
  )
}

/* Who it's by, and for a track the album it's on: text-secondary in ink-2,
 * each name a link. The album gives way first, as NodeByline's does. */
function HeroByline({ data, onOpenNode }: { data: NodeDetailsData; onOpenNode: (id: number) => void }) {
  const names = [
    data.artistName ? { name: data.artistName, id: data.artistId } : null,
    data.node.type === 'recording' && data.albumName ? { name: data.albumName, id: data.albumId } : null,
  ].filter((n): n is { name: string; id: number | null } => n != null)
  if (names.length === 0) return null
  return (
    <p className="flex min-w-0 text-[length:var(--text-secondary)] leading-[18px] text-[var(--color-ink-2)]">
      {names.map((n, i) => (
        <span key={i} className={`flex min-w-0 ${i === 0 && names.length > 1 ? 'max-w-[70%] shrink-0' : ''}`}>
          {i > 0 && (
            <span aria-hidden="true" className="shrink-0 whitespace-pre">
              {' · '}
            </span>
          )}
          {n.id != null ? (
            <button
              type="button"
              title={n.name}
              onClick={() => onOpenNode(n.id!)}
              className="min-w-0 truncate text-left hover:text-[var(--color-ink)] hover:underline"
            >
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

function Actions({
  data,
  playing,
  playback,
  onShowOnMap,
  onEditTags,
  onChangeCover,
}: {
  data: NodeDetailsData
  playing: boolean
  playback: Playback
  onShowOnMap: (id: number) => void
  onEditTags: () => void
  onChangeCover: () => void
}) {
  const { node } = data
  const toast = useToast()
  const busy = playback.queueBusy
  return (
    <div className="mt-[12px] flex h-[32px] shrink-0 items-center gap-[4px]">
      {playing ? (
        <>
          <PlayCircle
            size={32}
            playing={playback.status.playing}
            label={playback.status.playing ? 'Pause' : 'Play'}
            onClick={playback.status.playing ? playback.pause : playback.resume}
          />
          <span aria-hidden="true" className="w-[4px]" />
        </>
      ) : (
        data.canPlay && (
          <Button variant="primary" icon="play" onClick={data.play} disabled={busy}>
            play
          </Button>
        )
      )}
      {!playing && node.type === 'recording' && (
        <Button
          variant="secondary"
          disabled={busy}
          onClick={() => void queueAndSay({ kind: 'track', id: node.id, title: node.title }, 'next', playback.queueTracks, toast)}
        >
          play next
        </Button>
      )}
      {node.type !== 'recording' && data.canShuffle && (
        <Button variant="secondary" icon="arrow-swap" onClick={data.shuffle} disabled={busy}>
          shuffle
        </Button>
      )}
      <FavouriteButton node={node} />
      {node.type === 'recording' && <AddToPlaylistButton nodeId={node.id} />}
      {node.type === 'release' && <AddToPlaylistButton albumId={node.id} />}
      <More data={data} playback={playback} onEditTags={onEditTags} onChangeCover={onChangeCover} />
      <span className="flex-1" />
      <IconButton icon="target" label="Show on the map" onClick={() => onShowOnMap(node.id)} />
    </div>
  )
}

/* "more" is the shared row menu (#588, musicActions.tsx), so whatever it
 * offers anywhere, it offers here, then edit tags and change cover. An
 * artist has no row menu; theirs is edit tags alone, which renames them.
 * A node someone dragged into place on the map (#638) adds "release
 * placement", which gives it back to the layout; a person has a "more" only
 * then. */
function More({
  data,
  playback,
  onEditTags,
  onChangeCover,
}: {
  data: NodeDetailsData
  playback: Playback
  onEditTags: () => void
  onChangeCover: () => void
}) {
  const menu = useMenu()
  const toast = useToast()
  const { node } = data
  const placed = useIsPlaced(node.id)
  const release: MenuAction = {
    label: 'release placement',
    onSelect: () =>
      void releasePlacement(node.id).then((ok) => {
        if (!ok) toast.show({ title: "couldn't release it", description: "couldn't reach Legato's server." })
      }),
  }
  const extra: MenuAction[] = [
    ...(node.type === 'credit' ? [] : [{ label: 'edit tags', onSelect: onEditTags }]),
    ...(node.type === 'release' || node.type === 'recording' ? [{ label: 'change cover', onSelect: onChangeCover }] : []),
    ...(placed ? [release] : []),
  ]
  if (node.type === 'release' || node.type === 'recording') {
    return (
      <>
        <MoreButton menu={menu} size={32} label="More" />
        <MusicMenu
          menu={menu}
          target={{ kind: node.type === 'release' ? 'album' : 'track', id: node.id, title: node.title }}
          queueTracks={playback.queueTracks}
          extra={extra}
        />
      </>
    )
  }
  if (node.type !== 'artist' && !(node.type === 'credit' && placed)) return null
  return (
    <>
      <MoreButton menu={menu} size={32} label="More" />
      {menu.open && <Menu menu={menu} label={node.type === 'artist' ? 'Artist' : 'Person'} items={extra} />}
    </>
  )
}
