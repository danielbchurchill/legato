import { useCallback, useEffect, useRef, useState } from 'react'
import { open as openFolderDialog } from '@tauri-apps/plugin-dialog'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { Button } from '../../ui/Button'
import { Checkbox } from '../../ui/Checkbox'
import { Dialog } from '../../ui/Dialog'
import { Progress } from '../../ui/Progress'
import { ScrollArea } from '../../ui/ScrollArea'
import { Select } from '../../ui/Select'
import { Spinner } from '../../ui/Spinner'
import { StatusDot } from '../../ui/StatusDot'
import { TextField } from '../../ui/TextField'
import { API_BASE } from '../../config/serverHost'
import { useWsEvent } from '../../hooks/useWs'
import { OPEN_IMPORT_MUSIC_EVENT } from './openImportMusic'
import { TimeLeft } from './timeLeft'
import {
  abandonSession,
  cancelUpload,
  finishSession,
  foldersOnly,
  formatBytes,
  ImportError,
  keepingOldNames,
  openSession,
  overrideKey,
  planImport,
  PROGRESS_EVENT,
  READING_EVENT,
  readFolders,
  upload,
  type ChosenFolder,
  type Finished,
  type Override,
  type Plan,
  type PlannedAlbum,
  type Progress as UploadProgress,
  type Session,
  type UploadResult,
  type Untagged,
} from './importMusicApi'

/* Adding music from the desktop app (#530): choose or drop folders, see
 * where each album will go, rename or skip any, copy them to the server.
 * Mounted once, in the desktop app, for the owner; Settings' library group
 * and a drop of folders on the window open it (openImportMusic.ts). A design
 * pass is owed: this follows DESIGN.md's rules with src/ui's controls. */

type Root = { id: number; path: string; enabled: number }

type Step =
  | { kind: 'choose' }
  | { kind: 'reading'; done: number; total: number }
  | { kind: 'review' }
  | { kind: 'copying'; session: Session; progress: UploadProgress | null; timeLeft: string | null }
  | { kind: 'done'; result: UploadResult; finished: Finished | null; scanned: boolean }

const MONO = 'font-[family-name:var(--font-mono)]'

function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`
}

function uniqueExtensions(paths: string[]): string {
  return [...new Set(paths.map((p) => p.slice(p.lastIndexOf('.') + 1).toUpperCase()))].join(', ')
}

export function ImportMusic() {
  const [open, setOpen] = useState(false)
  const [step, setStep] = useState<Step>({ kind: 'choose' })
  const [roots, setRoots] = useState<Root[]>([])
  const [rootId, setRootId] = useState<number | null>(null)
  const [folders, setFolders] = useState<ChosenFolder[]>([])
  const [overrides, setOverrides] = useState<Map<string, Override>>(new Map())
  const [plan, setPlan] = useState<Plan | null>(null)
  const [planning, setPlanning] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  // Renamed albums, by override key, whose tracks that can't take the new
  // names the person chose to copy anyway (#602).
  const [copyAnyway, setCopyAnyway] = useState<Set<string>>(new Set())
  const busy = step.kind === 'reading' || step.kind === 'copying'
  const busyRef = useRef(busy)
  busyRef.current = busy
  const planSeq = useRef(0)
  // One per copy: its rate starts afresh with each.
  const timeLeft = useRef(new TimeLeft())

  const loadRoots = useCallback(async () => {
    const res = await fetch(`${API_BASE}/library-roots`).catch(() => null)
    const list = ((await res?.json().catch(() => [])) ?? []) as Root[]
    const enabled = list.filter((r) => r.enabled)
    setRoots(enabled)
    setRootId((current) => (current != null && enabled.some((r) => r.id === current) ? current : (enabled[0]?.id ?? null)))
    return enabled
  }, [])

  const replan = useCallback(async (root: number, chosen: ChosenFolder[], next: Map<string, Override>) => {
    const seq = ++planSeq.current
    setPlanning(true)
    try {
      const result = await planImport(root, chosen, [...next.values()])
      if (seq === planSeq.current) {
        setPlan(result)
        setError(null)
      }
    } catch (err) {
      if (seq === planSeq.current) setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (seq === planSeq.current) setPlanning(false)
    }
  }, [])

  const start = useCallback(
    async (paths: string[]) => {
      if (paths.length === 0) return
      const available = await loadRoots()
      const root = rootId ?? available[0]?.id ?? null
      setError(null)
      setPlan(null)
      setOverrides(new Map())
      setCopyAnyway(new Set())
      setStep({ kind: 'reading', done: 0, total: 0 })
      try {
        const chosen = await readFolders(paths)
        setFolders(chosen)
        setStep({ kind: 'review' })
        if (root == null) return
        await replan(root, chosen, new Map())
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
        setStep({ kind: 'choose' })
      }
    },
    [loadRoots, replan, rootId],
  )

  const reset = () => {
    setStep({ kind: 'choose' })
    setFolders([])
    setPlan(null)
    setOverrides(new Map())
    setCopyAnyway(new Set())
    setError(null)
    setEditing(null)
  }

  // Settings' button and the window's drop both open the panel; a drop
  // brings its folders along.
  useEffect(() => {
    const onOpen = (event: Event) => {
      if (busyRef.current) return setOpen(true)
      const paths = (event as CustomEvent<string[] | undefined>).detail
      reset()
      setOpen(true)
      void loadRoots()
      if (paths?.length) void start(paths)
    }
    window.addEventListener(OPEN_IMPORT_MUSIC_EVENT, onOpen)
    return () => window.removeEventListener(OPEN_IMPORT_MUSIC_EVENT, onOpen)
  }, [loadRoots, start])

  useEffect(() => {
    let unlisten: (() => void) | undefined
    let cancelled = false
    void getCurrentWebview()
      .onDragDropEvent(async (event) => {
        if (event.payload.type !== 'drop' || busyRef.current) return
        const paths = await foldersOnly(event.payload.paths)
        if (paths.length > 0) window.dispatchEvent(new CustomEvent(OPEN_IMPORT_MUSIC_EVENT, { detail: paths }))
      })
      .then((fn) => (cancelled ? fn() : (unlisten = fn)))
      .catch(() => undefined)
    return () => {
      cancelled = true
      unlisten?.()
    }
  }, [])

  useEffect(() => {
    const unlistens: Promise<() => void>[] = [
      listen<{ done: number; total: number }>(READING_EVENT, (e) =>
        setStep((s) => (s.kind === 'reading' ? { kind: 'reading', ...e.payload } : s)),
      ),
      listen<UploadProgress>(PROGRESS_EVENT, (e) => {
        const left = timeLeft.current.sample(e.payload.doneBytes, e.payload.totalBytes, Date.now())
        setStep((s) => (s.kind === 'copying' ? { ...s, progress: e.payload, timeLeft: left } : s))
      }),
    ]
    return () => unlistens.forEach((p) => void p.then((fn) => fn()).catch(() => undefined))
  }, [])

  // The scan the server started after the copy: done is when the new
  // albums are in the library.
  useWsEvent(['scan:done'], (payload) => {
    const jobId = (payload as { jobId?: number } | undefined)?.jobId
    setStep((s) => (s.kind === 'done' && s.finished?.scanJobId != null && s.finished.scanJobId === jobId ? { ...s, scanned: true } : s))
  })

  const choose = async () => {
    const picked = await openFolderDialog({ directory: true, multiple: true, title: 'Choose folders of music to add' }).catch(() => null)
    const paths = Array.isArray(picked) ? picked : picked ? [picked] : []
    void start(paths)
  }

  const setOverride = (album: PlannedAlbum, change: Partial<Override>) => {
    const key = overrideKey(album.folder, album.source)
    const next = new Map(overrides)
    next.set(key, { ...(next.get(key) ?? { folder: album.folder, source: album.source }), ...change })
    setOverrides(next)
    if (rootId != null) void replan(rootId, folders, next)
  }

  // A new rename is a new question: copy anyway answered the last one.
  const rename = (album: PlannedAlbum, artist: string, title: string) => {
    forgetCopyAnyway(album)
    setOverride(album, { artist, album: title })
  }

  // Dropping a rename plans the album under the names its tags carry, so it
  // arrives in one piece (#602). A skip stays as it was.
  const keepOldNames = (album: PlannedAlbum) => {
    const key = overrideKey(album.folder, album.source)
    const next = new Map(overrides)
    const { artist: _artist, album: _album, ...rest } = next.get(key) ?? { folder: album.folder, source: album.source }
    next.set(key, rest)
    forgetCopyAnyway(album)
    setOverrides(next)
    if (rootId != null) void replan(rootId, folders, next)
  }

  const forgetCopyAnyway = (album: PlannedAlbum) =>
    setCopyAnyway((current) => {
      const next = new Set(current)
      next.delete(overrideKey(album.folder, album.source))
      return next
    })

  const copy = async () => {
    if (rootId == null) return
    setError(null)
    let session: Session
    try {
      session = await openSession(rootId, folders, [...overrides.values()])
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      if (err instanceof ImportError && err.reason === 'collisions') void replan(rootId, folders, overrides)
      return
    }
    timeLeft.current = new TimeLeft()
    setStep({ kind: 'copying', session, progress: null, timeLeft: null })
    let result: UploadResult
    try {
      result = await upload(folders, session)
    } catch (err) {
      result = { copied: 0, alreadyThere: 0, failed: [], cancelled: false, stopped: err instanceof Error ? err.message : String(err) }
    }
    let finished: Finished | null = null
    if (result.cancelled) void abandonSession(session.sessionId)
    else finished = await finishSession(session.sessionId).catch(() => null)
    setStep({ kind: 'done', result, finished, scanned: false })
  }

  const stop = () => void cancelUpload()

  const close = () => {
    if (busy) return
    setOpen(false)
  }

  const included = plan?.albums.filter((a) => !a.skip) ?? []
  const bytes = included.reduce((sum, a) => sum + a.bytesToCopy, 0)
  const filesToSend = included.reduce((sum, a) => sum + a.files.filter((f) => !f.onServer).length, 0)
  const archives = folders.flatMap((f) => f.archives)
  const unsupported = folders.flatMap((f) => f.unsupported)
  // Renamed albums the copy would split, not yet answered (#602).
  const unanswered = included.filter((a) => keepingOldNames(a) && !copyAnyway.has(overrideKey(a.folder, a.source)))
  const canCopy =
    step.kind === 'review' &&
    plan != null &&
    !planning &&
    plan.root.writable &&
    plan.collisions.length === 0 &&
    unanswered.length === 0 &&
    filesToSend > 0 &&
    error == null

  const footer =
    step.kind === 'review' ? (
      <>
        <Button onClick={reset}>start over</Button>
        <Button variant="primary" onClick={() => void copy()} disabled={!canCopy}>
          {filesToSend === 0 ? 'nothing to copy' : `copy ${count(included.length, 'album')}`}
        </Button>
      </>
    ) : step.kind === 'copying' ? (
      <Button onClick={stop}>stop</Button>
    ) : step.kind === 'done' ? (
      <>
        <Button onClick={reset}>add more</Button>
        <Button variant="primary" onClick={close}>
          close
        </Button>
      </>
    ) : (
      <Button onClick={close}>cancel</Button>
    )

  return (
    <Dialog
      open={open}
      onClose={close}
      dismissible={!busy}
      title="add music"
      className="w-[640px] max-w-[calc(100vw-var(--spacing-lg)*2)]"
      description={
        step.kind === 'choose' ? (
          <p>
            Choose folders of music on this computer, or drop them on Legato's window. Each album goes into its own folder under its artist
            on the server, and nothing already there is ever replaced.
          </p>
        ) : undefined
      }
      footer={footer}
    >
      <div className="flex flex-col gap-[var(--spacing-sm)]">
        {roots.length > 1 && (step.kind === 'choose' || step.kind === 'review') && (
          <div className="flex items-center gap-[var(--spacing-sm)] text-[length:var(--text-sm)] text-[var(--color-ink-2)]">
            add to
            <Select
              label="Library folder to add to"
              monospace
              value={String(rootId ?? '')}
              options={roots.map((r) => ({ value: String(r.id), label: r.path }))}
              onChange={(value) => {
                const id = Number(value)
                setRootId(id)
                if (folders.length) void replan(id, folders, overrides)
              }}
            />
          </div>
        )}

        {step.kind === 'choose' && (
          <div className="flex flex-col items-start gap-[var(--spacing-sm)]">
            {roots.length === 0 ? (
              <p className="text-[var(--color-ink-2)]">Add a library folder in Settings first: that's where the music goes.</p>
            ) : (
              <Button variant="primary" onClick={() => void choose()}>
                choose folders…
              </Button>
            )}
          </div>
        )}

        {step.kind === 'reading' && (
          <div className="flex flex-col gap-[var(--spacing-xs)]">
            {/* Progress takes 0 to 100, not a fraction (#586). */}
            <Progress value={step.total ? (step.done / step.total) * 100 : undefined} label="Reading the folders" />
            <p className="text-[length:var(--text-sm)] text-[var(--color-ink-2)]">
              {step.total ? `reading tags · ${step.done} of ${step.total} tracks` : 'looking through the folders…'}
            </p>
          </div>
        )}

        {step.kind === 'review' && (
          <>
            {roots.length === 0 && (
              <p className="text-[var(--color-bad)]">Add a library folder in Settings first: that's where the music goes.</p>
            )}
            {plan && (
              <p className="text-[var(--color-ink)]">
                {plan.albums.length === 0
                  ? 'No albums in those folders: no FLAC, MP3, M4A, Ogg, WAV or APE files.'
                  : `${count(included.length, 'album')}, ${count(filesToSend, 'file')} to copy · ${formatBytes(bytes)}`}
                {planning && <Spinner size={14} className="ml-[8px] inline-block align-middle" />}
              </p>
            )}
            {!plan && planning && <Spinner size={16} />}
            {plan && !plan.root.writable && (
              <p className="text-[var(--color-bad)]">
                The library folder <span className={MONO}>{plan.root.path}</span> can't be written to, so music can't be added there.
              </p>
            )}
            {plan?.collisions.map((c) => (
              <p key={c.destination} className="text-[var(--color-bad)]">
                {count(c.albums.length, 'album')} would go into <span className={MONO}>{c.destination}</span>. Rename or skip all but one.
              </p>
            ))}
            {unanswered.length > 0 && (
              <p className="flex items-start gap-[8px] text-[var(--color-ink)]">
                <StatusDot status="warn" className="mt-[6px]" />
                <span>
                  {unanswered.length === 1
                    ? "A renamed album holds tracks that can't take its new names. Choose below: copy it anyway, or keep the old names."
                    : `${unanswered.length} renamed albums hold tracks that can't take their new names. Choose for each below: copy it anyway, or keep the old names.`}
                </span>
              </p>
            )}
            {archives.length > 0 && (
              <p className="text-[var(--color-ink-2)]">
                {count(archives.length, 'archive')} ({uniqueExtensions(archives)}) weren't opened. Unzip them first (double-click one in
                Finder or Explorer), then add the folder again.
              </p>
            )}
            {unsupported.length > 0 && (
              <p className="text-[var(--color-ink-2)]">
                {count(unsupported.length, 'file')} in formats Legato doesn't play yet ({uniqueExtensions(unsupported)}) won't count as
                tracks.
              </p>
            )}
            {plan && plan.albums.length > 0 && (
              <ScrollArea className="max-h-[50vh]">
                <ul className="flex flex-col divide-y divide-[var(--color-hairline)]">
                  {plan.albums.map((album) => (
                    <AlbumRow
                      key={`${overrideKey(album.folder, album.source)}\u0000${album.artist}\u0000${album.album}`}
                      album={album}
                      editing={editing === overrideKey(album.folder, album.source)}
                      onEdit={(on) => setEditing(on ? overrideKey(album.folder, album.source) : null)}
                      onRename={(artist, title) => rename(album, artist, title)}
                      onSkip={(skip) => setOverride(album, { skip })}
                      copyingAnyway={copyAnyway.has(overrideKey(album.folder, album.source))}
                      onCopyAnyway={() => setCopyAnyway((current) => new Set(current).add(overrideKey(album.folder, album.source)))}
                      onKeepOldNames={() => keepOldNames(album)}
                    />
                  ))}
                </ul>
              </ScrollArea>
            )}
          </>
        )}

        {step.kind === 'copying' && <Copying session={step.session} progress={step.progress} timeLeft={step.timeLeft} />}

        {step.kind === 'done' && <Done step={step} />}

        {error && <p className="text-[var(--color-bad)]">{error}</p>}
      </div>
    </Dialog>
  )
}

function AlbumRow({
  album,
  editing,
  onEdit,
  onRename,
  onSkip,
  copyingAnyway,
  onCopyAnyway,
  onKeepOldNames,
}: {
  album: PlannedAlbum
  editing: boolean
  onEdit: (on: boolean) => void
  onRename: (artist: string, album: string) => void
  onSkip: (skip: boolean) => void
  copyingAnyway: boolean
  onCopyAnyway: () => void
  onKeepOldNames: () => void
}) {
  // The row is keyed on its names too (ImportMusic above), so a rename
  // that comes back from the server starts these afresh.
  const [artist, setArtist] = useState(album.artist)
  const [title, setTitle] = useState(album.album)
  const save = () => {
    onEdit(false)
    if (artist.trim() !== album.artist || title.trim() !== album.album) onRename(artist.trim(), title.trim())
  }
  const allThere = album.files.length > 0 && album.alreadyOnServer === album.files.length
  const kept = album.skip ? null : keepingOldNames(album)
  return (
    <li className={`flex items-start gap-[var(--spacing-sm)] py-[var(--spacing-sm)] ${album.skip ? 'opacity-60' : ''}`}>
      <Checkbox
        checked={!album.skip}
        onChange={(checked) => onSkip(!checked)}
        accessibilityLabel={`Add ${album.artist} – ${album.album}`}
        className="mt-[3px]"
      />
      <div className="flex min-w-0 flex-1 flex-col gap-[2px]">
        {editing ? (
          <div className="flex flex-col gap-[var(--spacing-xs)]">
            <TextField label="Artist" value={artist} onChange={setArtist} onEnter={save} onEscape={() => onEdit(false)} autoFocus />
            <TextField label="Album" value={title} onChange={setTitle} onEnter={save} onEscape={() => onEdit(false)} />
            <p className="text-[length:var(--text-sm)] text-[var(--color-ink-3)]">
              The copies take these names in their tags, not only in their folder names. The files on this computer stay as they are.
            </p>
            <div className="flex gap-[var(--spacing-sm)]">
              <Button size="sm" onClick={save}>
                save
              </Button>
              <Button size="sm" variant="link" onClick={() => onEdit(false)}>
                cancel
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex items-baseline justify-between gap-[var(--spacing-sm)]">
            <p className={`${MONO} min-w-0 truncate text-[var(--color-ink)]`} title={album.destination}>
              {album.artist} <span className="text-[var(--color-ink-2)]">–</span> {album.album}
            </p>
            <Button size="sm" variant="link" onClick={() => onEdit(true)}>
              rename
            </Button>
          </div>
        )}
        <p className="text-[length:var(--text-sm)] text-[var(--color-ink-2)]">
          {count(album.tracks, 'track')}
          {album.otherFiles > 0 && ` and ${count(album.otherFiles, 'other file')}`} · {formatBytes(album.bytesToCopy)} ·{' '}
          {album.artistExists
            ? `into your ${album.artistExists && album.albumExists ? 'existing album' : 'existing artist'}`
            : 'a new artist'}
        </p>
        {allThere ? (
          <p className="text-[length:var(--text-sm)] text-[var(--color-ink-3)]">already in your library</p>
        ) : (
          album.alreadyOnServer > 0 && (
            <p className="text-[length:var(--text-sm)] text-[var(--color-ink-3)]">
              {album.alreadyOnServer} of {album.files.length} files already there, left as they are
            </p>
          )
        )}
        {kept ? (
          <KeepsOldNames kept={kept} copyingAnyway={copyingAnyway} onCopyAnyway={onCopyAnyway} onKeepOldNames={onKeepOldNames} />
        ) : (
          album.retag && (
            <p className="text-[length:var(--text-sm)] text-[var(--color-ink-3)]">renamed: the copies' tags will carry these names</p>
          )
        )}
        {album.notes.map((note) => (
          <p key={note} className="text-[length:var(--text-sm)] text-[var(--color-ink-3)]">
            {note}: check the name
          </p>
        ))}
      </div>
    </li>
  )
}

function joinFormats(formats: string[]): string {
  return formats.length < 2 ? (formats[0] ?? '') : `${formats.slice(0, -1).join(', ')} and ${formats.at(-1)}`
}

/* #602: a renamed album whose copies include tracks Legato can't write tags
 * to. The library files tracks by their tags, so those would arrive under
 * the old names, apart from the rest, or the whole album would if they're all
 * it has. Said before anything is copied, with the two ways on: copy it
 * anyway, or drop the rename so it arrives in one piece. The copy waits for
 * one of them. */
function KeepsOldNames({
  kept,
  copyingAnyway,
  onCopyAnyway,
  onKeepOldNames,
}: {
  kept: { tracks: number; of: number; formats: string[] }
  copyingAnyway: boolean
  onCopyAnyway: () => void
  onKeepOldNames: () => void
}) {
  const one = kept.tracks === 1
  const formats = joinFormats(kept.formats)
  const all = kept.tracks === kept.of
  const what = one ? `${/^[AEIOU]/.test(formats) ? 'an' : 'a'} ${formats} file` : `${formats} files`
  const sentence = all
    ? `${one ? 'Its one track is' : `Its ${kept.tracks} tracks are`} ${what}, and Legato can't write new names into ${one ? 'that' : 'those'} yet, so the library would file ${one ? 'it' : 'them'} under the old names. Only the folders would be renamed.`
    : `${kept.tracks} of its ${kept.of} tracks ${one ? 'is' : 'are'} ${what}, and Legato can't write new names into ${one ? 'that' : 'those'} yet, so the library would file ${one ? 'it' : 'them'} under the old names, apart from the rest.`
  return (
    <div className="flex flex-col gap-[var(--spacing-xs)]">
      <p className="flex items-start gap-[8px] text-[length:var(--text-sm)] text-[var(--color-ink)]">
        <StatusDot status="warn" size={6} className="mt-[7px]" />
        <span>{sentence}</span>
      </p>
      <div className="flex items-center gap-[var(--spacing-sm)] pl-[14px]">
        {copyingAnyway ? (
          <span className="text-[length:var(--text-sm)] text-[var(--color-ink-3)]">copying it anyway</span>
        ) : (
          <Button size="sm" variant="secondary" onClick={onCopyAnyway}>
            copy anyway
          </Button>
        )}
        <Button size="sm" variant="link" onClick={onKeepOldNames}>
          keep the old names
        </Button>
      </div>
    </div>
  )
}

function Copying({ session, progress, timeLeft }: { session: Session; progress: UploadProgress | null; timeLeft: string | null }) {
  const done = progress?.doneBytes ?? 0
  const total = progress?.totalBytes ?? session.bytes
  const current = progress ? session.files.find((f) => f.n === progress.n) : null
  const index = current ? session.files.indexOf(current) + 1 : 0
  return (
    <div className="flex flex-col gap-[var(--spacing-xs)]">
      <Progress value={total ? (done / total) * 100 : 0} label="Copying" />
      <p className="text-[length:var(--text-sm)] text-[var(--color-ink-2)]">
        {index} of {session.files.length} files · {formatBytes(done)} of {formatBytes(total)}
        {timeLeft && ` · ${timeLeft}`}
      </p>
      {current && <p className={`${MONO} truncate text-[length:var(--text-sm)] text-[var(--color-ink-2)]`}>{current.target}</p>}
      <p className="text-[length:var(--text-sm)] text-[var(--color-ink-3)]">
        Keep Legato open until it's done. If it stops, add the same folders again: what's already copied is skipped.
      </p>
    </div>
  )
}

function Done({ step }: { step: Extract<Step, { kind: 'done' }> }) {
  const { result, finished, scanned } = step
  const sent = result.copied + result.alreadyThere
  return (
    <div className="flex flex-col gap-[var(--spacing-xs)]">
      {result.cancelled ? (
        <p className="text-[var(--color-ink)]">
          Stopped. {count(result.copied, 'file')} copied; add the same folders again to send the rest.
        </p>
      ) : result.stopped ? (
        <p className="text-[var(--color-ink)]">
          Copying stopped after {count(sent, 'file')}: {result.stopped} Add the same folders again once it's back; nothing is copied twice.
        </p>
      ) : (
        <p className="text-[var(--color-ink)]">
          Copied {count(result.copied, 'file')}
          {result.alreadyThere > 0 && `, and ${result.alreadyThere} were already there`}.
        </p>
      )}
      {finished?.scanJobId != null && (
        <p className="text-[var(--color-ink-2)]">
          {scanned ? 'They’re in your library now.' : 'Legato is adding them to your library…'}
          {!scanned && <Spinner size={14} className="ml-[8px] inline-block align-middle" />}
        </p>
      )}
      {finished?.untagged && finished.untagged.length > 0 && <KeptOldNames files={finished.untagged} />}
      {result.failed.length > 0 && (
        <div className="flex flex-col gap-[2px]">
          <p className="text-[var(--color-bad)]">{count(result.failed.length, 'file')} weren't copied:</p>
          <ul className="flex flex-col gap-[2px]">
            {result.failed.slice(0, 20).map((f) => (
              <li key={f.n} className="text-[length:var(--text-sm)] text-[var(--color-ink-2)]">
                {f.message}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}

/* #587: copies of a renamed album whose tags couldn't take the new names (an
 * Ogg, Opus, WAV or APE file, or tags that couldn't be read) are still
 * copied, under the new folders, and read in the library as they were
 * tagged. Grouped by why, since an album's files mostly share one reason. */
function KeptOldNames({ files }: { files: Untagged[] }) {
  const byReason = new Map<string, string[]>()
  for (const file of files) byReason.set(file.reason, [...(byReason.get(file.reason) ?? []), file.target])
  // Twenty names at most, across the groups.
  let room = 20
  const groups = [...byReason].map(([reason, targets]) => {
    const listed = targets.slice(0, room)
    room -= listed.length
    return { reason: reason.replace(/\.$/, ''), targets, listed }
  })
  const one = files.length === 1
  return (
    <div className="flex flex-col gap-[2px]">
      <p className="text-[var(--color-ink)]">
        {count(files.length, 'file')} couldn't take the new names, so {one ? 'it reads' : 'they read'} in your library as{' '}
        {one ? 'it was' : 'they were'} tagged:
      </p>
      {groups.map(({ reason, targets, listed }) => (
        <div key={reason} className="flex flex-col gap-[2px]">
          <p className="text-[length:var(--text-sm)] text-[var(--color-ink-2)]">{reason}.</p>
          <ul className="flex flex-col gap-[2px]">
            {listed.map((target) => (
              <li key={target} className={`${MONO} truncate text-[length:var(--text-sm)] text-[var(--color-ink-2)]`}>
                {target}
              </li>
            ))}
            {listed.length < targets.length && (
              <li className="text-[length:var(--text-sm)] text-[var(--color-ink-3)]">and {targets.length - listed.length} more</li>
            )}
          </ul>
        </div>
      ))}
    </div>
  )
}
