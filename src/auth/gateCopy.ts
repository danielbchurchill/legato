import { IS_TAURI } from '../config/runtime'
import { SERVER_HOST } from '../config/serverHost'
import { isLoopbackHost } from '../connect/address'

/* What the two screens say, by who's reading them.
 *
 * In the desktop app on the server it carries, that's someone who downloaded
 * a music player. They've never heard of a server or its owner, and "Create
 * the owner for this server" is the first thing the app said to them. So
 * there the screen asks for a password in those words, and says what the
 * password is for.
 *
 * Everywhere else, a browser on /setup or the app pointed at a NAS, the
 * server and its owner are what's being set up. The install guides name the
 * "create owner" button, and the claim's wording leans on "owner" to keep it
 * apart from the legato.fm account, so those screens keep their words.
 *
 * Loopback is the test for "the server it carries", as it is for the folder
 * picker (library/folderPicker.ts). */
export type GateCopy = {
  createTitle: string
  createBody: string
  createButton: string
  signIn: string
}

export function gateCopy(ownApp: boolean): GateCopy {
  if (ownApp) {
    return {
      createTitle: 'Choose a password for Legato.',
      createBody:
        "Your phone and your other devices sign in to this computer's music with it. It stays on this computer and works without an internet connection. Nothing in your library or settings changes.",
      createButton: 'continue',
      signIn: 'Enter your Legato password, the one you chose when you set Legato up on this computer.',
    }
  }
  return {
    createTitle: 'Create the owner for this server.',
    createBody:
      "This server needs an owner account before it can be used. Your library and settings aren't touched. The password stays on this server and works without an internet connection.",
    createButton: 'create owner',
    signIn: "Sign in with this server's owner password.",
  }
}

/* Account says who's signed in and to what. In the desktop app on the
 * server it carries, "this server's owner, on 127.0.0.1:8899" is three
 * things its reader never asked about, for the same reason the first
 * screen's "create the owner" was. */
export function accountWords(ownApp: boolean, host: string): { role: string; where: string } {
  return ownApp ? { role: 'owner', where: 'on this computer' } : { role: "this server's owner", where: `on ${host}` }
}

/** The desktop app, on the server it carries. */
export const OWN_APP = IS_TAURI && isLoopbackHost(SERVER_HOST)
