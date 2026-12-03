import { useCallback, useEffect, useState } from 'react'
import { useWsEvent } from '../hooks/useWs'
import { AlertDialog } from '../ui/Dialog'
import { plural } from '../ui/format'
import { useToast } from '../ui/toastContext'
import { emptySentence, emptyTrash, fetchTrash, filesAndSpace, restoreFromTrash, type Refusal, type TrashItem, type TrashList } from './trashApi'

/* What's in the trash (#593), for Settings on the desktop and the phone:
 * fetched once, and again whenever the server says the trash changed (a
 * delete, a restore, an emptying, from this device or another). A server
 * from before the trash answers 404, and the trash isn't shown at all. */
export function useTrash(): { list: TrashList | null; refusal: Refusal | null; reload: () => void } {
  const [list, setList] = useState<TrashList | null>(null)
  const [refusal, setRefusal] = useState<Refusal | null>(null)

  const reload = useCallback(() => {
    void fetchTrash().then((result) => {
      if (result.ok && isTrashList(result.value)) {
        setList(result.value)
        setRefusal(null)
      } else if (!result.ok && result.refusal.reason !== 'failed') setRefusal(result.refusal)
    })
  }, [])

  useEffect(reload, [reload])
  useWsEvent(['trash:changed'], reload)
  return { list, refusal, reload }
}

function isTrashList(value: unknown): value is TrashList {
  const list = value as Partial<TrashList> | null
  return list != null && Array.isArray(list.items) && typeof list.bytes === 'number' && typeof list.fileCount === 'number'
}

/* Restore and empty, for both lists: what's being put back (so its button
 * can say so), and the emptying's question, asked in an AlertDialog. Each
 * says how it went in a toast. */
export function useTrashActions(list: TrashList | null) {
  const toast = useToast()
  const [restoring, setRestoring] = useState<ReadonlySet<number>>(new Set())
  const [asking, setAsking] = useState(false)
  const [emptying, setEmptying] = useState(false)

  const restore = useCallback(
    (item: TrashItem) => {
      setRestoring((ids) => new Set(ids).add(item.id))
      void restoreFromTrash(item.id).then((result) => {
        setRestoring((ids) => {
          const next = new Set(ids)
          next.delete(item.id)
          return next
        })
        toast.show(
          result.ok ? { title: 'put back', description: item.title } : { title: "couldn't put back", description: result.refusal.error },
        )
      })
    },
    [toast],
  )

  const empty = useCallback(() => {
    setEmptying(true)
    void emptyTrash().then((result) => {
      setEmptying(false)
      setAsking(false)
      if (!result.ok) {
        toast.show({ title: "couldn't empty the trash", description: result.refusal.error })
        return
      }
      const { items, fileCount, bytes, waiting } = result.value
      toast.show({
        title: 'trash emptied',
        description:
          `${filesAndSpace(fileCount, bytes)} removed for good.` +
          (waiting > 0 ? ` ${plural(waiting, 'item')} on a drive that isn't connected ${waiting === 1 ? 'waits' : 'wait'} for it.` : '') +
          (items === 0 && waiting === 0 ? ' The trash was already empty.' : ''),
      })
    })
  }, [toast])

  const dialog = (
    <AlertDialog
      open={asking && list != null}
      onCancel={() => setAsking(false)}
      onConfirm={empty}
      title="Empty the trash?"
      description={list ? emptySentence(list) : ''}
      confirmLabel={emptying ? 'emptying…' : 'empty trash'}
      destructive
      busy={emptying}
      className="w-[min(420px,calc(100vw-32px))]"
    />
  )

  return { restoring, restore, askToEmpty: () => setAsking(true), dialog }
}
