import { useEffect, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { IS_TAURI } from '../config/runtime'

/* The first close (#552). Closing the desktop app's window only hides it
 * (#130), so phones and other computers can go on playing from it, and
 * nothing said so. The first time a close is asked for on an install, the
 * shell (src-tauri/src/close_notice.rs) keeps the window and asks this page
 * to say what closing does and where Legato's icon is, with a way to quit
 * instead. Either answer is remembered in the shell's own settings file, so
 * every close after hides without a word.
 *
 * The page acknowledges the ask before it shows anything. The shell hides
 * the window anyway if no acknowledgement comes within a second, and a late
 * one is told no, so the notice never opens in a hidden window. */

/** tray.rs's IconPlace: where this platform keeps the icon. */
export type IconPlace = 'menu-bar' | 'notification-area' | 'tray' | 'tray-unconfirmed'

// close_notice.rs's ASK_EVENT (payload Ask) and DISMISS_EVENT.
const ASK_EVENT = 'close-notice://ask'
const DISMISS_EVENT = 'close-notice://dismiss'
type Ask = { id: number; place: IconPlace }

export const CLOSE_NOTICE_TITLE = 'Legato is still running'
export const KEEP_RUNNING = 'keep running'
export const QUIT = 'quit Legato'

// Settings' serving paragraph (ServingGroup.tsx) says the same, shorter.
const WHAT_CLOSING_DOES = 'Closing the window keeps your library playing on your phone and other devices.'
const WHAT_THE_ICON_DOES = 'Click it to open the window again or to quit, or quit right here.'

/** What the notice says, for where this platform keeps the icon. Written
 * for someone who has never heard of a tray. */
export function closeNoticeBody(place: IconPlace): string[] {
  switch (place) {
    case 'menu-bar':
      return [WHAT_CLOSING_DOES, `Legato's icon is in the menu bar at the top of your screen. ${WHAT_THE_ICON_DOES}`]
    case 'notification-area':
      // Windows 11 tucks a new app's icon under the ^ arrow until it's
      // pinned.
      return [
        WHAT_CLOSING_DOES,
        `Legato's icon is in the notification area, by the clock on the taskbar. If you can't see it, click the ^ arrow there. ${WHAT_THE_ICON_DOES}`,
      ]
    case 'tray':
      return [WHAT_CLOSING_DOES, `Legato's icon is in your desktop's tray, with the small icons on its panel. ${WHAT_THE_ICON_DOES}`]
    case 'tray-unconfirmed':
      // The shell couldn't tell whether anything shows the icon (stock
      // GNOME doesn't), so this has to be true either way.
      return [
        WHAT_CLOSING_DOES,
        `Legato's icon is in your desktop's tray, with the small icons on its panel. ${WHAT_THE_ICON_DOES}`,
        'If your desktop has no tray, open Legato again to get the window back.',
      ]
  }
}

export type CloseNoticeView = {
  open: boolean
  place: IconPlace
  onKeepRunning: () => void
  onQuit: () => void
}

/** The notice, while the shell is asking for it. Null outside the desktop
 * app, and until the first ask. */
export function useCloseNotice(): CloseNoticeView | null {
  const [place, setPlace] = useState<IconPlace | null>(null)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (!IS_TAURI) return
    let live = true
    const stopAsk = listen<Ask>(ASK_EVENT, ({ payload }) => {
      invoke<boolean>('close_notice_shown', { id: payload.id })
        .then((wanted) => {
          if (!live || !wanted) return
          setPlace(payload.place)
          setOpen(true)
        })
        .catch(() => undefined)
    })
    // A second close answered it, as keep running, and hid the window.
    const stopDismiss = listen(DISMISS_EVENT, () => setOpen(false))
    return () => {
      live = false
      void stopAsk.then((stop) => stop())
      void stopDismiss.then((stop) => stop())
    }
  }, [])

  if (place === null) return null
  return {
    open,
    place,
    // The shell hides the window. If it can't be told, the window stays,
    // and the next close finds the notice answered.
    onKeepRunning: () => {
      setOpen(false)
      invoke('close_notice_answer', { quit: false }).catch(() => undefined)
    },
    // The notice stays up while the app exits.
    onQuit: () => {
      invoke('close_notice_answer', { quit: true }).catch(() => undefined)
    },
  }
}
