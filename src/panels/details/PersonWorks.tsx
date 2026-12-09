import { CoverArt } from '../../ui/CoverArt'
import { NO_VALUE, plural } from '../../ui/format'
import { withLine, type PersonWorksData } from './personWorksData'

/* A person's "works with" tab (Legato v4, #637; DESIGN.md, "People"): the
 * artists and people on the most of their tracks, most first, twelve at
 * most. 48px rows 8px in: the name over how they're connected ("artist · on
 * Full Moon Fever", "player · alongside"), the shared tracks in mono ink-3,
 * and a 28px picture at the end only when there is one. The server says
 * which have one (`hasImage`), so a row without never asks for one, and the
 * names line up either way (People without images). A row opens that node.
 *
 * `sheet` draws it at the phone's touch sizes: 52px rows, 16px names. */

export function PersonWorks({
  works,
  onFocusNode,
  sheet = false,
}: {
  works: PersonWorksData
  onFocusNode: (id: number) => void
  sheet?: boolean
}) {
  if (works.with.length === 0) {
    return (
      <p className={`mt-[16px] text-[length:var(--text-secondary)] text-[var(--color-ink-2)] ${sheet ? '' : 'px-[8px]'}`}>
        Nobody else is credited on their tracks.
      </p>
    )
  }
  return (
    <ul className={`flex flex-col ${sheet ? '-mx-[8px] pt-[4px]' : 'pt-[6px]'}`}>
      {works.with.map((person) => (
        <li key={person.id}>
          <button
            type="button"
            onClick={() => onFocusNode(person.id)}
            className={`flex w-full items-center gap-[10px] rounded-[var(--radius-control)] px-[8px] text-left transition-colors duration-[var(--motion-fast)] hover:bg-[var(--color-wash)] ${
              sheet ? 'min-h-[52px] gap-[12px]' : 'min-h-[48px]'
            }`}
          >
            <span className="flex min-w-0 flex-1 flex-col">
              <span
                className={`truncate text-[var(--color-ink)] ${sheet ? 'text-[16px] leading-[22px]' : 'text-[length:var(--text-body)] leading-[20px]'}`}
              >
                {person.title || NO_VALUE}
              </span>
              <span
                className={`truncate text-[var(--color-ink-2)] ${sheet ? 'text-[length:var(--text-secondary)] leading-[18px]' : 'text-small'}`}
              >
                {withLine(person)}
              </span>
            </span>
            <span className="mono shrink-0 text-[length:var(--text-mono)] text-[var(--color-ink-3)]">{plural(person.count, 'track')}</span>
            {person.hasImage && <CoverArt nodeId={person.id} size="thumb" radius="round" absent="none" alt="" className="size-[28px]" />}
          </button>
        </li>
      ))}
    </ul>
  )
}
