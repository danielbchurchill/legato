import { useEffect, useState } from 'react'
import { open as openNativeDialog } from '@tauri-apps/plugin-dialog'
import { API_BASE as API } from '../config/serverHost'
import { useReconnectEpoch } from '../connect/reconnect'
import { useWsEvent } from '../hooks/useWs'
import { FOLDER_PICKER } from '../library/folderPicker'
import { ServerFolderPicker } from '../library/ServerFolderPicker'
import type { WorklistKind } from '../shell/panels'
import { Button } from '../ui/Button'
import { AlertDialog } from '../ui/Dialog'
import { IconButton } from '../ui/IconButton'
import { Skeleton } from '../ui/Skeleton'
import { TouchLayoutContext } from '../ui/touchLayout'
import { formatCount } from '../ui/format'
import { pendingFixes, writtenTagWrites } from './libraryHealth'
import { useTagWriteCounts } from '../panels/healthData'
import { PageGroup, PageRow, RowValue } from './PageGroup'
import { PageScroller } from './PhonePage'

/* Folders and tags on the phone (Legato v4, #644), from You: the library's
 * folders, which the desktop keeps in Settings, and the tag lists that were
 * the tag manager's before Library health took it in (#469).
 *
 *   - folders: each library folder by its label or path, in mono, with
 *     rescan and remove; remove asks first, as the desktop does. "add
 *     folder" opens the server's own folder listing (ServerFolderPicker),
 *     the routes desktop Settings uses (GET, POST and DELETE
 *     /library-roots), or the system's dialog where the server is on this
 *     computer (folderPicker.ts). A folder being scanned says which stage
 *     it's at.
 *   - tags: the tag writes waiting for review (and the written ones, which
 *     can be reverted) and the metadata gaps, each pushing Library health's
 *     own list.
 *
 * It's the touch layout Library health's pages use (PageGroup.tsx): 52px
 * rows in grouped cards, every control taking taps across 44px. */

type LibraryRoot = {
  id: number
  path: string
  label: string | null
  watch_status: 'watching' | 'fallback'
}

type ScanStage = 'discover' | 'read_tags' | 'match' | 'collapse' | 'layout' | 'enrich_queued'
type ScanProgress = { jobId: number; libraryRootId: number; stage: ScanStage; stageDone: number; stageTotal: number | null }

// As the desktop's Settings names them (LegatoSettings.tsx).
const STAGE_WORDS: Record<ScanStage, string> = {
  discover: 'finding files',
  read_tags: 'reading tags',
  match: 'matching tracks',
  collapse: 'joining duplicates',
  layout: 'laying out the map',
  enrich_queued: 'queueing lookups',
}

type FoldersPageProps = {
  onOpenWorklist: (list: Extract<WorklistKind, 'tag-writes' | 'gaps'>) => void
}

export function FoldersPage({ onOpenWorklist }: FoldersPageProps) {
  return (
    <TouchLayoutContext.Provider value={true}>
      <PageScroller className="px-[16px]">
        <h1 className="text-display text-[var(--color-ink)]">Folders and tags</h1>
        <Folders />
        <Tags onOpenWorklist={onOpenWorklist} />
      </PageScroller>
    </TouchLayoutContext.Provider>
  )
}

function Folders() {
  const [roots, setRoots] = useState<LibraryRoot[] | null>(null)
  const [scanning, setScanning] = useState<Record<number, ScanProgress>>({})
  const [removing, setRemoving] = useState<LibraryRoot | null>(null)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = () => {
    fetch(`${API}/library-roots`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((list: LibraryRoot[]) => setRoots(list))
      .catch(() => setRoots((was) => was ?? []))
  }
  // Again after an outage: a scan's events went to a socket that wasn't
  // there (#119).
  const reconnects = useReconnectEpoch()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(load, [reconnects])

  useWsEvent(['scan:progress'], (payload) => {
    const p = payload as ScanProgress
    setScanning((s) => ({ ...s, [p.libraryRootId]: p }))
  })
  useWsEvent(['scan:done', 'scan:error', 'scan:canceled'], (payload) => {
    const p = payload as { libraryRootId: number }
    setScanning((s) => {
      const next = { ...s }
      delete next[p.libraryRootId]
      return next
    })
    load()
  })
  useWsEvent(['watch:status'], load)

  const addRoot = async (path: string) => {
    setError(null)
    const res = await fetch(`${API}/library-roots`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path }),
    })
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string }
      setError(body.error ?? `server returned ${res.status}`)
      return
    }
    load()
  }
  const addFolder = async () => {
    setError(null)
    if (FOLDER_PICKER === 'server') {
      setPickerOpen(true)
      return
    }
    const chosen = await openNativeDialog({ directory: true, multiple: false })
    if (chosen && !Array.isArray(chosen)) await addRoot(chosen)
  }
  const remove = async (root: LibraryRoot) => {
    setRemoving(null)
    await fetch(`${API}/library-roots/${root.id}`, { method: 'DELETE' })
    load()
  }
  const rescan = (root: LibraryRoot) =>
    void fetch(`${API}/scan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ libraryRootId: root.id }),
    })

  return (
    <>
      <PageGroup
        label="folders"
        note={
          <>
            Removing a folder stops Legato watching it; what was scanned stays in your library.{' '}
            {error && <span className="text-[var(--color-bad)]">{error}</span>}
          </>
        }
      >
        {roots == null ? (
          <div aria-label="Loading library folders" className="flex flex-col gap-[10px] py-[18px]">
            <Skeleton className="h-[12px] w-[70%] rounded-full" />
            <Skeleton tone="faint" className="h-[12px] w-[50%] rounded-full" />
          </div>
        ) : roots.length === 0 ? (
          <PageRow label="No music folders yet" />
        ) : (
          roots.map((root) => {
            const name = root.label ?? root.path
            const scan = scanning[root.id]
            return (
              <div key={root.id} className="flex min-h-[52px] items-center gap-[4px]">
                <span className="flex min-w-0 flex-1 flex-col py-[8px]">
                  <span title={root.path} className="mono truncate text-[13px] leading-[18px] text-[var(--color-ink)]">
                    {name}
                  </span>
                  {scan ? (
                    <span className="truncate text-[13px] leading-[18px] text-[var(--color-ink-2)]">
                      {STAGE_WORDS[scan.stage]}
                      {scan.stageTotal != null ? ` · ${formatCount(scan.stageDone)} of ${formatCount(scan.stageTotal)}` : ''}
                    </span>
                  ) : (
                    root.watch_status === 'fallback' && (
                      <span className="truncate text-[13px] leading-[18px] text-[var(--color-ink-2)]">checked every 30 minutes</span>
                    )
                  )}
                </span>
                <Button onClick={() => rescan(root)} disabled={scan != null}>
                  rescan
                </Button>
                <IconButton
                  icon="cancel"
                  label={`Remove ${name}`}
                  size={44}
                  iconSize={20}
                  tone="ink-2"
                  tooltip={false}
                  onClick={() => setRemoving(root)}
                />
              </div>
            )
          })
        )}
      </PageGroup>
      <div className="pt-[12px]">
        <Button variant="secondary" size="sheet" icon="add" onClick={() => void addFolder()}>
          add folder
        </Button>
      </div>
      <ServerFolderPicker
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        onChoose={(path) => {
          setPickerOpen(false)
          void addRoot(path)
        }}
      />
      <AlertDialog
        open={removing != null}
        onCancel={() => setRemoving(null)}
        onConfirm={() => removing && void remove(removing)}
        title="remove folder"
        description={
          <p className="wrap-anywhere">
            Remove {removing?.label ?? removing?.path}? Legato stops watching it — already-scanned tracks stay in your library.
          </p>
        }
        confirmLabel="remove"
        destructive
      />
    </>
  )
}

function Tags({ onOpenWorklist }: FoldersPageProps) {
  const { data: tagWrites } = useTagWriteCounts()
  const waiting = tagWrites ? pendingFixes(tagWrites) : null
  const written = tagWrites ? writtenTagWrites(tagWrites) : null
  return (
    <PageGroup label="tags" note="Nothing is written to your files until you review it.">
      <PageRow
        label="Tag writes"
        detail={written ? `${formatCount(written)} written, which can be reverted` : 'Edits waiting to be written'}
        trailing={waiting != null && waiting > 0 && <RowValue mono>{formatCount(waiting)}</RowValue>}
        onClick={() => onOpenWorklist('tag-writes')}
        chevron
      />
      <PageRow
        label="Metadata gaps"
        detail="Missing tags by album, and where to find them"
        onClick={() => onOpenWorklist('gaps')}
        chevron
      />
    </PageGroup>
  )
}
