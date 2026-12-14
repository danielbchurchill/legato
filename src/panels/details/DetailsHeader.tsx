import type { Ref } from 'react'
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
import type { DetailsTab } from '../../shell/panels'
import type { QueuePlace, TrackToPlay, usePlayback } from '../../playback/usePlayback'
import { AddToPlaylistButton } from '../AddToPlaylistButton'
import { MusicMenu } from '../MusicMenu'
import { queueAndSay, queuedWords } from '../musicActions'
import { shuffle, type NodeDetailsData, type TracklistEntry } from '../nodeDetailsData'
import { TAB_LABEL } from './detailsTabs'
import { FavouriteButton } from './FavouriteButton'
import { everything, personKindLine, totalsLine, type PersonWorksData } from './personWorksData'
import { useFadeIn } from './useFadeIn'
import { labelTotals, labelTotalsLine } from './labelTotals'
import { useGraph } from '../../canvas/graphContext'
import { canPlayOutward, startOutward } from '../../canvas/outward'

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
 * The playing track's cover (#674) starts at the panel's full content width
 * with the words under it, and collapses into this header as the tab
 * scrolls (heroCollapse.ts lays it out). It's the same small image element,
 * with the full-size image over it once that has loaded, so leaving for the
 * album keeps the image that was there.
 *
 * A person (#637; DESIGN.md, "People") has no image slot: the 24px kind
 * line ("producer · player", their roles, most tracks first, #668), the
 * name in text-display and a mono line of totals 4px under it. A person
 * with a picture of their own has this header, a round photo and the totals
 * where the byline goes. Their actions are play and shuffle (everything
 * they worked on, album by album), the heart, more (play next and add to
 * queue, for all of it), and "Show on the map". */

type Playback = ReturnType<typeof usePlayback>

export type DetailsHeaderProps = {
  data: NodeDetailsData
  /** A track's album, in order, for its position and the stepper. */
  albumTracks: TracklistEntry[] | null
  /** A person's works (GET /nodes/:id/works), or an artist's. */
  works: PersonWorksData | null
  /** The node shown is the playing track. */
  playing: boolean
  /** The cover opens to the full width and collapses as the tab scrolls:
   * the playing track, or the one before it while the next one loads. */
  hero: boolean
  /** The header under the breadcrumb, for the collapse. */
  headerRef: Ref<HTMLDivElement>
  playback: Playback
  wide: boolean
  tabs: readonly DetailsTab[]
  tab: DetailsTab
  onTabChange: (tab: DetailsTab) => void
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
  works,
  playing,
  hero,
  headerRef,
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
  const label = node.type === 'label'
  const { edges } = useGraph()
  // Only a person with a picture of their own asks for one (#633). A record
  // label never has art, so it has no image slot either (#679).
  const photo = node.type !== 'label' && (!person || works?.hasImage === true)
  const track = node.type === 'recording'
  // A track's art is its album's: the same URL, so the same image element.
  const coverId = track && data.albumId != null ? data.albumId : node.id
  const words = useFadeIn<HTMLDivElement>(node.id)
  const at = track && albumTracks ? albumTracks.findIndex((t) => t.id === node.id) : -1
  const previous = at > 0 && albumTracks ? albumTracks[at - 1] : null
  const next = at >= 0 && albumTracks && at < albumTracks.length - 1 ? albumTracks[at + 1] : null

  return (
    // Over the top of the tab while the hero is open, which it lies on.
    <div ref={headerRef} className={`flex shrink-0 flex-col ${hero ? 'relative z-[1]' : ''}`}>
      <div data-hero className="mt-[8px] flex shrink-0 items-stretch gap-[12px]">
        {photo && (
          <div data-hero-cover className={`relative shrink-0 self-start ${wide ? 'size-[120px]' : 'size-[96px]'}`}>
            <CoverArt
              nodeId={coverId}
              size="thumb"
              radius={node.type === 'artist' || person ? 'round' : 'art'}
              alt={`Cover art for ${node.title}`}
              className="size-full"
            />
            {hero && <CoverArt nodeId={coverId} size="full" absent="none" style={{ position: 'absolute', inset: 0 }} />}
          </div>
        )}
        <div ref={words} data-hero-words className={`flex min-w-0 flex-1 flex-col justify-center gap-[2px] ${photo ? '' : 'px-[4px]'}`}>
          <div className="flex min-h-[24px] items-center gap-[6px] text-small text-[var(--color-ink-2)]">
            {playing && <Equaliser playing={playback.status.playing} />}
            <span className="min-w-0 truncate">{person ? personKindLine(works, data.kindLine) : kindLine(data, albumTracks, playing)}</span>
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
          <h2 className={`line-clamp-2 ${photo ? 'text-title' : 'text-display'} [overflow-wrap:anywhere] text-[var(--color-ink)]`}>
            {node.title}
          </h2>
          {person ? (
            works && (
              <p className={`mono text-[length:var(--text-mono)] text-[var(--color-ink-2)] ${photo ? '' : 'mt-[4px]'}`}>
                {totalsLine(works.totals)}
              </p>
            )
          ) : label ? (
            // #679: what it put out, as a person's totals say what they did.
            <p className="mono mt-[4px] text-[length:var(--text-mono)] text-[var(--color-ink-2)]">{labelTotalsLine(labelTotals(edges, node.id))}</p>
          ) : (
            <HeroByline data={data} onOpenNode={onOpenNode} />
          )}
        </div>
      </div>

      <Actions
        data={data}
        works={works}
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
    </div>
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
  works,
  playing,
  playback,
  onShowOnMap,
  onEditTags,
  onChangeCover,
}: {
  data: NodeDetailsData
  works: PersonWorksData | null
  playing: boolean
  playback: Playback
  onShowOnMap: (id: number) => void
  onEditTags: () => void
  onChangeCover: () => void
}) {
  const { node } = data
  const toast = useToast()
  const busy = playback.queueBusy
  // A person plays everything they worked on, album by album (#637).
  const personTracks = node.type === 'credit' && works ? everything(works) : null
  const canPlay = personTracks ? personTracks.length > 0 : data.canPlay
  const canShuffle = personTracks ? personTracks.length > 1 : data.canShuffle
  const play = personTracks ? () => void playback.playTracks(personTracks, 0, null) : data.play
  const shuffleAll = personTracks ? () => void playback.playTracks(shuffle(personTracks), 0, null) : data.shuffle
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
        canPlay && (
          <Button variant="primary" icon="play" onClick={play} disabled={busy}>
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
      {node.type !== 'recording' && canShuffle && (
        <Button variant="secondary" icon="arrow-swap" onClick={shuffleAll} disabled={busy}>
          shuffle
        </Button>
      )}
      <FavouriteButton node={node} />
      {node.type === 'recording' && <AddToPlaylistButton nodeId={node.id} />}
      {node.type === 'release' && <AddToPlaylistButton albumId={node.id} />}
      <More data={data} playback={playback} personTracks={personTracks} onEditTags={onEditTags} onChangeCover={onChangeCover} />
      <span className="flex-1" />
      <IconButton icon="target" label="Show on the map" onClick={() => onShowOnMap(node.id)} />
    </div>
  )
}

/* "more" is the shared row menu (#588, musicActions.tsx), so whatever it
 * offers anywhere, it offers here, then edit tags and change cover. An
 * artist has no row menu; theirs is edit tags alone, which renames them, as
 * a record label's does (#679).
 * A person's leads with play next and add to queue, for everything they
 * worked on, in the order play takes it (#637): the row menu's first two
 * items, worded the same and saying what they did the same way, since
 * MusicMenu takes one track or one album. Each has "play outward from
 * here" after its queueing (#640). A node someone dragged into place
 * on the map (#638) adds "release placement", which gives it back to the
 * layout. */
function More({
  data,
  playback,
  personTracks,
  onEditTags,
  onChangeCover,
}: {
  data: NodeDetailsData
  playback: Playback
  /** A person's: everything they worked on, album by album. */
  personTracks: TrackToPlay[] | null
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
  const queueAll = async (where: QueuePlace) => {
    const outcome = await playback.queueTracks(personTracks ?? [], where).catch(() => null)
    toast.show(queuedWords({ kind: 'album', id: node.id, title: node.title }, outcome))
  }
  const extra: MenuAction[] = [
    ...(personTracks && personTracks.length > 0
      ? [
          { label: 'play next', onSelect: () => void queueAll('next') },
          { label: 'add to queue', onSelect: () => void queueAll('end') },
        ]
      : []),
    ...(canPlayOutward(node) ? [{ label: 'play outward from here', onSelect: () => void startOutward(node.id) }] : []),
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
  if (node.type !== 'artist' && node.type !== 'label' && !(node.type === 'credit' && extra.length > 0)) return null
  return (
    <>
      <MoreButton menu={menu} size={32} label="More" />
      {menu.open && (
        <Menu menu={menu} label={node.type === 'artist' ? 'Artist' : node.type === 'label' ? 'Label' : 'Person'} items={extra} />
      )}
    </>
  )
}
