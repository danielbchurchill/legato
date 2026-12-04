import { useAccount } from '../auth/accountContext'
import { deletedWhen, expiresWhen, filesAndSpace, removable, trashTotal, type TrashItem } from '../panels/trashApi'
import { useTrash, useTrashActions } from '../panels/useTrash'
import { Button } from '../ui/Button'
import { Shimmer } from '../ui/Skeleton'
import { StatusDot } from '../ui/StatusDot'
import { PageGroup, PageNote, PageRow, RowValue } from './PageGroup'
import { pushPhonePage } from './navigation'

/* The phone's trash (#593): Settings → library's row says what's in it and
 * pushes this page, which is the desktop's list (TrashSettings.tsx) as
 * phone cards: each item with when, how many files and how much space, and
 * restore in a 44px target; then "empty trash now", which asks first. The
 * owner's alone, as deleting is. An item the server won't empty (#615) is
 * marked with why, and offers "take out of list" in place of restore, as on
 * the desktop. */

/** Settings → library's row: the trash's total, and the page behind it. */
export function TrashSettingsRow() {
  const owner = useAccount()?.role === 'owner'
  if (!owner) return null
  return <TrashRowFor />
}

function TrashRowFor() {
  const { list } = useTrash()
  return (
    <PageRow
      label="Trash"
      onClick={() => pushPhonePage('trash')}
      chevron
      trailing={list && <RowValue mono>{trashTotal(list)}</RowValue>}
    />
  )
}

export function TrashPage() {
  const { list, refusal } = useTrash()
  const { restoring, restore, askToEmpty, askToForget, dialog } = useTrashActions(list)
  const note = (
    <>
      Deleted tracks and albums wait in a <span className="mono whitespace-nowrap">.legato-trash</span> folder at the top of their library
      folder. Legato removes each for good 30 days after it was deleted.
    </>
  )

  if (refusal) return <PageNote>{refusal.error}</PageNote>
  if (list == null) {
    return (
      <PageGroup label="in the trash">
        <PageRow label={<Shimmer>Loading…</Shimmer>} />
      </PageGroup>
    )
  }
  if (list.items.length === 0) {
    return (
      <PageGroup label="in the trash" note={note}>
        <PageRow label="Nothing in the trash" />
      </PageGroup>
    )
  }
  return (
    <div className="flex flex-col">
      <PageGroup label={`in the trash · ${filesAndSpace(list.fileCount, list.bytes)}`}>
        {list.items.map((item) => (
          <TrashItemRow
            key={item.id}
            item={item}
            restoring={restoring.has(item.id)}
            onRestore={() => restore(item)}
            onForget={() => askToForget(item)}
          />
        ))}
      </PageGroup>
      {removable(list).length > 0 ? (
        <PageGroup label="empty" note={note}>
          <PageRow label="Empty trash now" onClick={askToEmpty} aria-label="Empty trash now, for good" />
        </PageGroup>
      ) : (
        <PageNote>{note}</PageNote>
      )}
      {dialog}
    </div>
  )
}

/* An item as a row of the card: its title, then who it's by and when, then
 * how many files and how much space and when it goes for good, each on a
 * line of its own rather than cut short, beside restore in a 44px target.
 * An item the server won't empty (#615) has neither the date nor restore:
 * under it, at the card's width, a warn dot and why, the place on the disk in
 * mono, and "take out of list". */
function TrashItemRow({
  item,
  restoring,
  onRestore,
  onForget,
}: {
  item: TrashItem
  restoring: boolean
  onRestore: () => void
  onForget: () => void
}) {
  return (
    <div className="flex w-full flex-col gap-[6px] py-[10px]">
      <div className="flex min-h-[32px] w-full items-center gap-[10px]">
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="text-[16px] leading-[21px] text-[var(--color-ink)] [overflow-wrap:anywhere]">{item.title}</span>
          <span className="text-[13px] leading-[18px] text-[var(--color-ink-2)]">
            {item.artist ? `${item.artist} · ` : ''}
            {deletedWhen(item)}
          </span>
          <span className="mono text-[13px] leading-[18px] text-[var(--color-ink-2)]">{filesAndSpace(item.fileCount, item.bytes)}</span>
          {!item.refused && <span className="text-[13px] leading-[18px] text-[var(--color-ink-3)]">{expiresWhen(item)}</span>}
        </span>
        {!item.refused && (
          <Button variant="secondary" size="sheet" onClick={onRestore} disabled={restoring} aria-label={`Restore ${item.title}`}>
            {restoring ? 'restoring…' : 'restore'}
          </Button>
        )}
      </div>
      {item.refused && (
        <div className="flex flex-col items-start gap-[6px]" data-refused>
          <span className="flex items-start gap-[8px] text-[13px] leading-[18px] text-[var(--color-ink)] [text-wrap:pretty]">
            <StatusDot status="warn" size={6} className="mt-[6px]" />
            <span>{item.refused.error}</span>
          </span>
          {item.refused.path && (
            <span className="mono pl-[14px] text-[13px] leading-[18px] text-[var(--color-ink-3)] [overflow-wrap:anywhere]">
              {item.refused.path}
            </span>
          )}
          <Button variant="secondary" size="sheet" className="ml-[14px]" onClick={onForget} aria-label={`Take ${item.title} out of the list`}>
            take out of list
          </Button>
        </div>
      )}
    </div>
  )
}
