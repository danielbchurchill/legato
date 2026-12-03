import { useAccount } from '../auth/accountContext'
import { deletedWhen, expiresWhen, filesAndSpace, trashTotal, type TrashItem } from '../panels/trashApi'
import { useTrash, useTrashActions } from '../panels/useTrash'
import { Button } from '../ui/Button'
import { Shimmer } from '../ui/Skeleton'
import { PageGroup, PageNote, PageRow, RowValue } from './PageGroup'
import { pushPhonePage } from './navigation'

/* The phone's trash (#593): Settings → library's row says what's in it and
 * pushes this page, which is the desktop's list (TrashSettings.tsx) as
 * phone cards: each item with when, how many files and how much space, and
 * restore in a 44px target; then "empty trash now", which asks first. The
 * owner's alone, as deleting is. */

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
  const { restoring, restore, askToEmpty, dialog } = useTrashActions(list)
  const note =
    'Deleted tracks and albums wait in a .legato-trash folder at the top of their library folder. Legato removes each for good 30 days after it was deleted.'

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
          <TrashItemRow key={item.id} item={item} restoring={restoring.has(item.id)} onRestore={() => restore(item)} />
        ))}
      </PageGroup>
      <PageGroup label="empty" note={note}>
        <PageRow label="Empty trash now" onClick={askToEmpty} aria-label="Empty trash now, for good" />
      </PageGroup>
      {dialog}
    </div>
  )
}

function TrashItemRow({ item, restoring, onRestore }: { item: TrashItem; restoring: boolean; onRestore: () => void }) {
  return (
    <PageRow
      label={item.title}
      detail={
        <>
          {item.artist ? `${item.artist} · ` : ''}
          {deletedWhen(item)} · {filesAndSpace(item.fileCount, item.bytes)} · {expiresWhen(item)}
        </>
      }
      trailing={
        <Button variant="secondary" size="sheet" onClick={onRestore} disabled={restoring} aria-label={`Restore ${item.title}`}>
          {restoring ? 'restoring…' : 'restore'}
        </Button>
      }
    />
  )
}
