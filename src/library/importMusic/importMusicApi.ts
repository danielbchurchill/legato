import { invoke } from '@tauri-apps/api/core'
import { API_BASE } from '../../config/serverHost'
import { readSession } from '../../auth/session'

/* Adding music from the desktop app (#530). The Rust side reads the chosen
 * folders (src-tauri/src/import.rs) and sends the files; the server plans
 * where each album goes and writes it (server/src/routes/import.ts). This
 * file is the calls between them. */

export type FileTags = { artist?: string; albumArtist?: string; album?: string }
export type ChosenFile = { path: string; size: number; mtimeMs?: number; tags?: FileTags }
export type ChosenFolder = { name: string; root: string; files: ChosenFile[]; archives: string[]; unsupported: string[] }

export type Override = { folder: number; source: string; artist?: string; album?: string; skip?: boolean }

export type PlannedFile = { path: string; target: string; size: number; onServer: boolean }
/** What a rename changes in the copies' tags (#587): the artist from the name
 * the plan read, the album to its new title. */
export type Retag = { artist?: { from: string; to: string }; album?: string }
export type PlannedAlbum = {
  folder: number
  source: string
  artist: string
  album: string
  destination: string
  artistExists: boolean
  albumExists: boolean
  skip: boolean
  tracks: number
  otherFiles: number
  alreadyOnServer: number
  filesInExistingFolder: number
  bytesToCopy: number
  notes: string[]
  retag?: Retag | null
  files: PlannedFile[]
}
export type Plan = {
  root: { id: number; path: string; writable: boolean }
  albums: PlannedAlbum[]
  collisions: { albums: number[]; destination: string }[]
}

export type SessionFile = { n: number; folder: number; path: string; target: string; size: number }
export type Session = { sessionId: string; bytes: number; files: SessionFile[] }

export type Progress = { n: number; fileBytes: number; fileSize: number; doneBytes: number; totalBytes: number; status?: string }
export type UploadResult = {
  copied: number
  alreadyThere: number
  failed: { n: number; reason: string; message: string }[]
  cancelled: boolean
  stopped: string | null
}
/** A copy of a renamed album that kept its old names, and why (#587). */
export type Untagged = { target: string; reason: string }
export type Finished = {
  files: number
  copied: number
  alreadyThere: number
  notSent: number
  scanJobId: number | null
  /** Absent from a server older than #587. */
  untagged?: Untagged[]
}

export const READING_EVENT = 'import://reading'
export const PROGRESS_EVENT = 'import://progress'

/** A refusal from the server, with its reason ("home_network_only",
 * "not_enough_space", …) so the panel can say what to do. */
export class ImportError extends Error {
  readonly reason: string | null
  constructor(message: string, reason: string | null) {
    super(message)
    this.reason = reason
  }
}

/** The plan request, without the local folder paths the server has no use for. */
function planBody(rootId: number, folders: ChosenFolder[], overrides: Override[]) {
  return {
    libraryRootId: rootId,
    folders: folders.map((folder) => ({ name: folder.name, files: folder.files.map(({ path, size, tags }) => ({ path, size, tags })) })),
    overrides,
  }
}

async function post<T>(path: string, body: unknown, method = 'POST'): Promise<T> {
  let res: Response
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method,
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } catch {
    throw new ImportError("Couldn't reach the server. Check it's still running, then try again.", null)
  }
  const json = (await res.json().catch(() => null)) as (T & { error?: string; reason?: string }) | null
  if (!res.ok) throw new ImportError(json?.error ?? `The server answered ${res.status}.`, json?.reason ?? null)
  return json as T
}

export function readFolders(paths: string[]): Promise<ChosenFolder[]> {
  return invoke<ChosenFolder[]>('import_read_folders', { paths })
}

export function foldersOnly(paths: string[]): Promise<string[]> {
  return invoke<string[]>('import_folders_only', { paths })
}

export function planImport(rootId: number, folders: ChosenFolder[], overrides: Override[]): Promise<Plan> {
  return post<Plan>('/import/plan', planBody(rootId, folders, overrides))
}

export function openSession(rootId: number, folders: ChosenFolder[], overrides: Override[]): Promise<Session> {
  return post<Session>('/import/sessions', planBody(rootId, folders, overrides))
}

export function finishSession(sessionId: string): Promise<Finished> {
  return post<Finished>(`/import/sessions/${sessionId}/finish`, undefined)
}

export function abandonSession(sessionId: string): Promise<unknown> {
  return post(`/import/sessions/${sessionId}`, undefined, 'DELETE').catch(() => undefined)
}

/** Joins a chosen folder's path on this computer and a file's path inside
 * it, whichever separator this system uses. */
export function localPath(root: string, relative: string): string {
  const separator = root.includes('\\') && !root.includes('/') ? '\\' : '/'
  const trimmed = root.endsWith(separator) ? root.slice(0, -1) : root
  return `${trimmed}${separator}${separator === '\\' ? relative.replaceAll('/', '\\') : relative}`
}

export function upload(folders: ChosenFolder[], session: Session): Promise<UploadResult> {
  const files = session.files.map((file) => {
    const folder = folders[file.folder]!
    const chosen = folder.files.find((f) => f.path === file.path)
    return { n: file.n, localPath: localPath(folder.root, file.path), size: file.size, mtimeMs: chosen?.mtimeMs ?? null }
  })
  const token = readSession()?.token ?? ''
  return invoke<UploadResult>('import_upload', { request: { apiBase: API_BASE, token, sessionId: session.sessionId, files } })
}

export function cancelUpload(): Promise<void> {
  return invoke('import_cancel')
}

/** "1.2 GB", "340 MB", "12 KB": decimal units, as Finder and Explorer show sizes. */
export function formatBytes(bytes: number): string {
  if (bytes < 1000) return `${bytes} bytes`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unit = -1
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000
    unit++
  }
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`
}

export function overrideKey(folder: number, source: string): string {
  return `${folder}\u0000${source}`
}

// The scanner's audio formats (server/src/scan/walk.ts), and the ones among
// them tag write-back can't write yet (server/src/tagwrite/fields.ts,
// unwritableReason), by the name a person knows them by. Opus arrives in an
// .ogg; an .opus file isn't a track at all yet.
const TRACK_EXTENSIONS = new Set(['flac', 'mp3', 'm4a', 'ogg', 'wav', 'ape'])
const NO_TAG_WRITES: Record<string, string> = { ogg: 'Ogg', wav: 'WAV', ape: 'APE' }

function extension(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1)
  const dot = name.lastIndexOf('.')
  return dot === -1 ? '' : name.slice(dot + 1).toLowerCase()
}

/** The tracks of a renamed album that would keep their old names (#602): its
 * copies in a format Legato can't write tags to, which the library would
 * file under the names they carry, apart from the rest. `of` is how many
 * tracks the copy sends; files already on the server aren't sent, so they
 * take no rename either way. Null when the album isn't renamed, or every
 * track it sends can take the new names. Worked out from the plan's own file
 * names, so it asks the server nothing. */
export function keepingOldNames(album: PlannedAlbum): { tracks: number; of: number; formats: string[] } | null {
  if (!album.retag) return null
  const sent = album.files.filter((file) => !file.onServer && TRACK_EXTENSIONS.has(extension(file.path)))
  const kept = sent.map((file) => NO_TAG_WRITES[extension(file.path)]).filter((format): format is string => format !== undefined)
  if (kept.length === 0) return null
  return { tracks: kept.length, of: sent.length, formats: [...new Set(kept)].sort() }
}
