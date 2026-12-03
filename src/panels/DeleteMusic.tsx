import { useEffect, useRef, useState } from 'react'
import { useAccount } from '../auth/accountContext'
import { Button } from '../ui/Button'
import { Dialog } from '../ui/Dialog'
import { useToast } from '../ui/toastContext'
import {
  closeDeleteRequest,
  deletedToastWords,
  deleteSentence,
  deleteToTrash,
  fetchDeletePreview,
  formatBytes,
  otherFilesWords,
  restoreFromTrash,
  usePendingDelete,
  type DeletePreview,
  type DeleteTarget,
  type Deleted,
  type Refusal,
} from './trashApi'

/* The confirmation a delete asks first (#593), and what follows it: the toast
 * with undo. One per layout, mounted by the shell for the owner (App.tsx,
 * PhoneShell.tsx); the row menus, the details' delete button and the
 * phone's menus only name what to delete (trashApi.ts's requestDelete).
 *
 * The confirmation names what goes before anyone says yes: how many files
 * and how much space, an album's folder, and each file of a track the
 * library shows once but holds more than one of. A library folder that
 * can't be written says so here, with the reason, and offers no delete. */

type DeleteMusicHostProps = {
  /** What left the library, so the shell can close details showing it. */
  onDeleted?: (deleted: Deleted['deleted']) => void
}

export function DeleteMusicHost({ onDeleted }: DeleteMusicHostProps) {
  const account = useAccount()
  const target = usePendingDelete()
  if (account?.role !== 'owner') return null
  return <DeleteConfirmation target={target} onDeleted={onDeleted} />
}

type Loaded = { target: DeleteTarget; preview: DeletePreview | null; refusal: Refusal | null }

function DeleteConfirmation({ target, onDeleted }: { target: DeleteTarget | null; onDeleted?: DeleteMusicHostProps['onDeleted'] }) {
  const toast = useToast()
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [busy, setBusy] = useState(false)
  const cancelRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!target) return
    let cancelled = false
    void fetchDeletePreview(target.id).then((result) => {
      if (cancelled) return
      setLoaded(result.ok ? { target, preview: result.value, refusal: result.value.refusal } : { target, preview: null, refusal: result.refusal })
    })
    return () => {
      cancelled = true
    }
  }, [target])

  const current = loaded && target && loaded.target.id === target.id ? loaded : null
  const close = () => {
    if (busy) return
    setLoaded(null)
    closeDeleteRequest()
  }

  const confirm = async () => {
    if (!current?.preview || busy) return
    setBusy(true)
    const result = await deleteToTrash(current.preview.nodeId)
    setBusy(false)
    if (!result.ok) {
      setLoaded({ ...current, refusal: result.refusal })
      return
    }
    setLoaded(null)
    closeDeleteRequest()
    onDeleted?.(result.value.deleted)
    const item = result.value.item
    toast.show({
      ...deletedToastWords(item),
      duration: 10_000,
      action: {
        label: 'undo',
        onClick: () =>
          void restoreFromTrash(item.id).then((restored) =>
            toast.show(
              restored.ok
                ? { title: 'put back', description: item.title }
                : { title: "couldn't put back", description: restored.refusal.error },
            ),
          ),
      },
    })
  }

  const preview = current?.preview ?? null
  const refusal = current?.refusal ?? null
  const title = target ? (refusal ? `Can't delete ${target.title}` : `Delete ${target.title}?`) : ''

  return (
    <Dialog
      open={target != null}
      onClose={close}
      dismissible={false}
      title={title}
      initialFocus={cancelRef}
      className="w-[min(440px,calc(100vw-32px))]"
      description={
        current == null ? (
          <p>Working out what goes…</p>
        ) : preview && !refusal ? (
          <p className="[text-wrap:pretty]">{deleteSentence(preview)}</p>
        ) : null
      }
      footer={
        <>
          <Button ref={cancelRef} variant="secondary" onClick={close}>
            {refusal ? 'close' : 'cancel'}
          </Button>
          {preview && !refusal && (
            <Button variant="primary" onClick={() => void confirm()} disabled={busy}>
              {busy ? 'deleting…' : 'delete'}
            </Button>
          )}
        </>
      }
    >
      {current && (
        <div className="flex flex-col gap-[var(--spacing-sm)]">
          {refusal && (
            <p role="alert" className="wrap-anywhere text-small text-[var(--color-bad)]">
              {refusal.error}
            </p>
          )}
          {preview && <WhatGoes preview={preview} />}
        </div>
      )}
    </Dialog>
  )
}

/* The files, in mono, each with its size: an album's folder by name, a
 * track's file, and every file of a track that has more than one. */
function WhatGoes({ preview }: { preview: DeletePreview }) {
  const others = otherFilesWords(preview.otherFiles)
  const listed = preview.folders.length > 0 ? [] : preview.files
  return (
    <div className="flex flex-col gap-[6px]">
      {preview.folders.map((folder) => (
        <p key={folder} className="mono wrap-anywhere text-[var(--color-ink)]">
          {folder}/
        </p>
      ))}
      {listed.length > 0 && (
        <ul className="flex flex-col gap-[4px]" aria-label="Files">
          {listed.map((file) => (
            <li key={file.path} className="flex items-baseline justify-between gap-[12px]">
              <span className="mono wrap-anywhere text-[var(--color-ink)]">{file.path}</span>
              <span className="mono shrink-0 text-[var(--color-ink-2)]">{file.present ? formatBytes(file.bytes) : 'already gone'}</span>
            </li>
          ))}
        </ul>
      )}
      {preview.folders.length > 0 && (
        <p className="text-small text-[var(--color-ink-2)]">{others ?? 'The folder goes whole.'}</p>
      )}
    </div>
  )
}
