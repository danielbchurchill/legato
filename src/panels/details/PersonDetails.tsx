import { formatCount } from '../../ui/format'
import { Rows, type Row } from './DetailsTab'
import { creditedSpan, matchedLine, type PersonWorksData } from './personWorksData'
import { Stat } from './Section'

/* A person's details tab (Legato v4, #637; DESIGN.md, "People"): three stat
 * tiles, tracks, albums and artists, then rows: their roles, the years
 * they're credited across, and how they were matched. There's no "edit
 * tags": the server renames an artist on every file that credits them
 * (tagwrite/nodeEdit.ts), but nothing renames a credited person yet. An
 * artist who is also credited keeps the artist's details tab, with its
 * rename.
 *
 * `sheet` draws it for the phone's person page, flush with the page's
 * edges. */

export function PersonDetails({ works, sheet = false }: { works: PersonWorksData; sheet?: boolean }) {
  const { totals } = works
  const stats: [string, string][] = [
    [formatCount(totals.tracks), totals.tracks === 1 ? 'track' : 'tracks'],
    [formatCount(totals.albums), totals.albums === 1 ? 'album' : 'albums'],
    [formatCount(totals.artists), totals.artists === 1 ? 'artist' : 'artists'],
  ]
  const span = creditedSpan(works.years)
  const matched = matchedLine(works.sources)
  const rows: Row[] = [
    ...(works.roles.length > 0 ? [{ label: 'roles', value: works.roles.map((r) => r.role).join(' · ') }] : []),
    ...(span ? [{ label: 'credited', value: span }] : []),
    ...(matched ? [{ label: 'matched', value: matched }] : []),
  ]
  return (
    <div className={sheet ? '-mx-[8px]' : ''}>
      <dl className="grid grid-cols-3 gap-[8px] px-[8px] pt-[14px] pb-[6px]">
        {stats.map(([value, label]) => (
          <Stat key={label} value={value} label={label} />
        ))}
      </dl>
      {rows.length > 0 && <Rows rows={rows} />}
    </div>
  )
}
