import { useAccount } from '../auth/accountContext'
import { Button } from '../ui/Button'
import { Skeleton } from '../ui/Skeleton'
import { deletedWhen, expiresWhen, filesAndSpace, trashTotal, type TrashItem } from './trashApi'
import { useTrash, useTrashActions } from './useTrash'

/* Settings → library's trash (#593): what's been deleted, newest first, each
 * with when, how many files and how much space, and restore; the trash's
 * total; and "empty trash now", which asks first and can't be undone. The
 * owner's alone, as deleting is. */

export function TrashSettings() {
  const owner = useAccount()?.role === 'owner'
  if (!owner) return null
  return <TrashSection />
}

function TrashSection() {
  const { list, refusal } = useTrash()
  const { restoring, restore, askToEmpty, dialog } = useTrashActions(list)

  return (
    <div className="flex flex-col gap-[var(--spacing-sm)] border-t border-[var(--color-line)] pt-[10px]" aria-label="Trash">
      <div className="flex min-h-[32px] items-center justify-between gap-[12px]">
        <span className="text-[length:var(--text-body)] leading-[20px] text-[var(--color-ink)]">Trash</span>
        {list && <span className="mono text-[var(--color-ink-2)]">{trashTotal(list)}</span>}
      </div>
      {list == null && !refusal && <Skeleton className="h-[12px] w-[180px] rounded-full" />}
      {refusal && <p className="text-small text-[var(--color-ink-2)]">{refusal.error}</p>}
      {list && list.items.length > 0 && (
        <ul className="flex flex-col gap-[var(--spacing-sm)]">
          {list.items.map((item) => (
            <TrashRow key={item.id} item={item} restoring={restoring.has(item.id)} onRestore={() => restore(item)} />
          ))}
        </ul>
      )}
      <p className="text-small [text-wrap:pretty] text-[var(--color-ink-3)]">
        Deleted tracks and albums wait in a <span className="mono whitespace-nowrap">.legato-trash</span> folder at the top
        of their library folder. Legato removes each for good 30 days after it was deleted.
      </p>
      {list && list.items.length > 0 && (
        <Button variant="secondary" size="sm" className="self-start" onClick={askToEmpty}>
          empty trash now
        </Button>
      )}
      {dialog}
    </div>
  )
}

function TrashRow({ item, restoring, onRestore }: { item: TrashItem; restoring: boolean; onRestore: () => void }) {
  const by = item.artist ? `${item.kind === 'album' ? 'album' : 'track'} by ${item.artist}` : item.kind
  return (
    <li className="flex items-start justify-between gap-[var(--spacing-sm)]">
      <div className="min-w-0 flex-1">
        <p className="truncate text-[length:var(--text-body)] text-[var(--color-ink)]" title={item.from.join('\n')}>
          {item.title}
        </p>
        <p className="text-small text-[var(--color-ink-2)]">
          {by} · {deletedWhen(item)}
        </p>
        <p className="mono text-[var(--color-ink-2)]">{filesAndSpace(item.fileCount, item.bytes)}</p>
        <p className="text-small text-[var(--color-ink-3)]">{expiresWhen(item)}</p>
      </div>
      <Button variant="secondary" size="sm" onClick={onRestore} disabled={restoring} aria-label={`Restore ${item.title}`}>
        {restoring ? 'restoring…' : 'restore'}
      </Button>
    </li>
  )
}
