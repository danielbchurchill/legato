import { useSyncExternalStore } from 'react'
import { API_BASE as API } from '../config/serverHost'
import { formatBytes } from '../library/importMusic/importMusicApi'
import { plural } from '../ui/format'

/* Deleting a track or an album, and the trash it waits in (#593). The server
 * moves the files into `.legato-trash/` at the top of their library folder
 * and takes them out of the library (server/src/trash/); this is the
 * client's side of it: the calls, the words, and which track or album the
 * confirmation is asking about. */

export type DeleteTarget = { kind: 'track' | 'album'; id: number; title: string }

export type Refusal = { reason: string; error: string }

/** GET /trash/plan/:nodeId: what a delete would move, before anyone says yes. */
export type DeletePreview = {
  kind: 'track' | 'album'
  nodeId: number
  title: string
  artist: string | null
  /** The library's files that go, relative to their library folder. A track
   * the library shows once can be more than one file. */
  files: { path: string; bytes: number; present: boolean }[]
  /** Folders that go whole: an album's, with its cover and booklet. */
  folders: string[]
  otherFiles: number
  fileCount: number
  bytes: number
  refusal: Refusal | null
}

export type TrashItem = {
  id: number
  kind: 'track' | 'album'
  title: string
  artist: string | null
  deletedAt: string
  expiresAt: string
  fileCount: number
  bytes: number
  from: string[]
  /** Why emptying leaves it on the disk, in the server's words, and the
   * place on the disk that's about (#615): its row names a place that isn't
   * safely inside the trash. Absent from a server older than #615. */
  refused?: ItemRefusal | null
}

export type ItemRefusal = Refusal & { path: string }

export type TrashList = { items: TrashItem[]; fileCount: number; bytes: number }

/** DELETE /trash: what went, what waits for a drive, and what the server
 * refused (absent from a server older than #615). */
export type Emptied = { items: number; fileCount: number; bytes: number; waiting: number; refused?: number }

export type Deleted = { item: TrashItem; deleted: { recordings: number[]; releases: number[]; files: number[] } }

type Result<T> = { ok: true; value: T } | { ok: false; refusal: Refusal }

const UNREACHABLE: Refusal = { reason: 'unreachable', error: "Couldn't reach Legato's server." }

async function call<T>(path: string, init?: RequestInit): Promise<Result<T>> {
  let response: Response
  try {
    response = await fetch(`${API}${path}`, init)
  } catch {
    return { ok: false, refusal: UNREACHABLE }
  }
  let body: unknown = null
  try {
    body = await response.json()
  } catch {}
  if (response.ok) return { ok: true, value: body as T }
  const refusal = body as Partial<Refusal> | null
  return {
    ok: false,
    refusal: { reason: refusal?.reason ?? 'failed', error: refusal?.error ?? `Legato's server answered ${response.status}.` },
  }
}

const json = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
})

export const fetchDeletePreview = (nodeId: number) => call<DeletePreview>(`/trash/plan/${nodeId}`)
export const deleteToTrash = (nodeId: number) => call<Deleted>('/trash', json({ nodeId }))
export const fetchTrash = () => call<TrashList>('/trash')
export const restoreFromTrash = (id: number) => call<unknown>(`/trash/${id}/restore`, { method: 'POST' })
export const emptyTrash = () => call<Emptied>('/trash', { method: 'DELETE' })
/** Takes an item emptying refuses out of the list; nothing on the disk changes (#615). */
export const forgetTrashItem = (id: number) => call<unknown>(`/trash/${id}/forget`, { method: 'POST' })

/* Which track or album the confirmation is open for. The row menu that
 * asks closes as it asks, so the question lives here, and one host per
 * layout (DeleteMusicHost) draws it. */

let pending: DeleteTarget | null = null
const listeners = new Set<() => void>()

function notify() {
  for (const listener of listeners) listener()
}

export function requestDelete(target: DeleteTarget): void {
  pending = target
  notify()
}

export function closeDeleteRequest(): void {
  pending = null
  notify()
}

export function usePendingDelete(): DeleteTarget | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => pending,
    () => null,
  )
}

/* The words. "How many files and how much space" is what a delete and an
 * emptying both have to say before they're asked. */

export { formatBytes }

/** "12 files · 340 MB" */
export function filesAndSpace(fileCount: number, bytes: number): string {
  return `${plural(fileCount, 'file')} · ${formatBytes(bytes)}`
}

/** The sentence under the confirmation's title. */
export function deleteSentence(preview: DeletePreview): string {
  const what = preview.kind === 'album' ? 'This album' : 'This track'
  const goes =
    preview.fileCount === 0
      ? `${what} leaves the library. Its files are already gone from the disk, so nothing moves.`
      : `${what} leaves the library, and ${plural(preview.fileCount, 'file')} (${formatBytes(preview.bytes)}) move to the trash in its library folder.`
  return `${goes} The trash keeps them for 30 days, and Settings → library can put them back until then.`
}

/** What an album's folder takes along that isn't music: a cover, a booklet. */
export function otherFilesWords(otherFiles: number): string | null {
  if (otherFiles <= 0) return null
  return `The folder goes whole, with ${plural(otherFiles, 'file')} that ${otherFiles === 1 ? "isn't" : "aren't"} music.`
}

/** The toast after a delete. */
export function deletedToastWords(item: TrashItem): { title: string; description: string } {
  return { title: 'moved to the trash', description: `${item.title} · ${filesAndSpace(item.fileCount, item.bytes)}` }
}

const DAY_MS = 24 * 60 * 60 * 1000

function serverTime(value: string): number {
  // SQLite's datetime('now'): UTC, with a space for the T.
  return Date.parse(`${value.replace(' ', 'T')}Z`)
}

/** "deleted today", "deleted yesterday", "deleted 3 days ago". */
export function deletedWhen(item: Pick<TrashItem, 'deletedAt'>, now = Date.now()): string {
  const days = Math.max(0, Math.floor((now - serverTime(item.deletedAt)) / DAY_MS))
  if (days === 0) return 'deleted today'
  if (days === 1) return 'deleted yesterday'
  return `deleted ${days} days ago`
}

/** "goes for good in 27 days", "goes for good today". */
export function expiresWhen(item: Pick<TrashItem, 'expiresAt'>, now = Date.now()): string {
  const days = Math.ceil((serverTime(item.expiresAt) - now) / DAY_MS)
  if (days <= 0) return 'goes for good today'
  if (days === 1) return 'goes for good tomorrow'
  return `goes for good in ${days} days`
}

/** The trash's total, for the row that leads to it and the list's foot. */
export function trashTotal(list: TrashList): string {
  if (list.items.length === 0) return 'empty'
  return `${plural(list.items.length, 'item')} · ${formatBytes(list.bytes)}`
}

/** Items emptying will remove: every one but those the server refuses (#615). */
export function removable(list: TrashList): TrashItem[] {
  return list.items.filter((item) => !item.refused)
}

/** The question "empty trash now" asks. An item the server refuses isn't
 * counted: it stays, and the sentence says so. */
export function emptySentence(list: TrashList): string {
  const going = removable(list)
  const fileCount = going.reduce((n, item) => n + item.fileCount, 0)
  const bytes = going.reduce((n, item) => n + item.bytes, 0)
  const staying = list.items.length - going.length
  const stays =
    staying === 0 ? '' : staying === 1 ? ' The item marked in the list stays where it is.' : ` The ${staying} items marked in the list stay where they are.`
  return `${filesAndSpace(fileCount, bytes)} will be removed from the disk for good. This can't be undone.${stays}`
}

/** The toast after "empty trash now": what went, what waits for a drive
 * that isn't connected, and what the server left on the disk because it
 * isn't safely inside the trash (#615), which the list marks. */
export function emptiedWords({ items, fileCount, bytes, waiting, refused = 0 }: Emptied): { title: string; description: string } {
  const said: string[] = []
  if (items > 0) said.push(`${filesAndSpace(fileCount, bytes)} removed for good.`)
  if (waiting > 0) said.push(`${plural(waiting, 'item')} on a drive that isn't connected ${waiting === 1 ? 'waits' : 'wait'} for it.`)
  if (refused > 0) {
    said.push(
      refused === 1
        ? "1 item was left on the disk: it isn't safely inside the trash, so Legato won't remove it. It's marked in the list."
        : `${refused} items were left on the disk: they aren't safely inside the trash, so Legato won't remove them. They're marked in the list.`,
    )
  }
  if (said.length === 0) return { title: 'trash emptied', description: 'The trash was already empty.' }
  return { title: items > 0 ? 'trash emptied' : 'nothing removed', description: said.join(' ') }
}

/** The question "take out of list" asks (#615). */
export function forgetSentence(): string {
  return 'Its files stay where they are: nothing on the disk is removed or moved. Legato forgets it, with the plays and favourites it was keeping for a restore.'
}
