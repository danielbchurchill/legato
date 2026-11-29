/* Any surface can open "add music" (#530): Settings' library group, and a
 * drop of folders on the window. ImportMusic.tsx listens; folders dropped on
 * the window come along as the event's detail. */

export const OPEN_IMPORT_MUSIC_EVENT = 'legato:import-music'

export function openImportMusic(paths?: string[]): void {
  window.dispatchEvent(new CustomEvent<string[] | undefined>(OPEN_IMPORT_MUSIC_EVENT, { detail: paths }))
}
