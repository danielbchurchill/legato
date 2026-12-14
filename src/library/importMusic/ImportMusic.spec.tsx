// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Adding music from the desktop app (#530): the panel against a faked Rust
// side and server. invoke() stands in for src-tauri/src/import.rs, fetch for
// server/src/routes/import.ts.

const invoke = vi.fn()
const wsHandlers = new Map<string, (payload?: unknown) => void>()
// What the Rust side emits (import://reading, import://progress), by name.
const tauriEvents = new Map<string, (event: { payload: unknown }) => void>()
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true, invoke: (...args: unknown[]) => invoke(...args) }))
vi.mock('@tauri-apps/api/event', () => ({
  listen: (name: string, handler: (event: { payload: unknown }) => void) => {
    tauriEvents.set(name, handler)
    return Promise.resolve(() => tauriEvents.delete(name))
  },
}))
vi.mock('@tauri-apps/api/webview', () => ({ getCurrentWebview: () => ({ onDragDropEvent: () => Promise.resolve(() => {}) }) }))
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn() }))
vi.mock('../../config/serverHost', () => ({ API_BASE: 'http://192.0.2.1:8910/api/v1' }))
vi.mock('../../auth/session', () => ({ readSession: () => ({ token: 'owner-token' }) }))
vi.mock('../../hooks/useWs', () => ({
  useWsEvent: (names: string[], handler: (payload?: unknown) => void) => {
    for (const name of names) wsHandlers.set(name, handler)
  },
}))

const { ImportMusic } = await import('./ImportMusic')
const { openImportMusic } = await import('./openImportMusic')
const { localPath, formatBytes, keepingOldNames, PROGRESS_EVENT, READING_EVENT } = await import('./importMusicApi')

const FOLDERS = [
  {
    name: 'Downloads',
    root: '/Users/someone/Downloads',
    files: [
      { path: 'Days/01.flac', size: 100, mtimeMs: 1, tags: { artist: 'The Mountain Goats', album: 'Days' } },
      { path: 'Tidal/01.flac', size: 50, mtimeMs: 2, tags: { artist: 'Fiona Apple', album: 'Tidal' } },
    ],
    archives: ['Another.zip'],
    unsupported: [],
  },
]

function album(source: string, artist: string, title: string, size: number, extra: object = {}) {
  return {
    folder: 0,
    source,
    artist,
    album: title,
    destination: `${artist}/${title}`,
    artistExists: false,
    albumExists: false,
    skip: false,
    tracks: 1,
    otherFiles: 0,
    alreadyOnServer: 0,
    filesInExistingFolder: 0,
    bytesToCopy: size,
    notes: [],
    files: [{ path: `${source}/01.flac`, target: `${artist}/${title}/01.flac`, size, onServer: false }],
    ...extra,
  }
}

type Call = { url: string; body: Record<string, unknown> | null; method: string }
let calls: Call[]
let planFor: (body: Record<string, unknown>) => object
let finished: object
let root: Root | null = null
let container: HTMLDivElement

function serve() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null
      calls.push({ url, body, method: init?.method ?? 'GET' })
      if (url.endsWith('/library-roots')) return Response.json([{ id: 3, path: '/mnt/music/Library', enabled: 1 }])
      if (url.endsWith('/import/plan')) return Response.json(planFor(body!))
      if (url.endsWith('/import/sessions'))
        return Response.json({
          sessionId: 'sess',
          bytes: 150,
          files: [
            { n: 0, folder: 0, path: 'Days/01.flac', target: 'The Mountain Goats/Days/01.flac', size: 100 },
            { n: 1, folder: 0, path: 'Tidal/01.flac', target: 'Fiona Apple/Tidal/01.flac', size: 50 },
          ],
        })
      if (url.endsWith('/finish')) return Response.json(finished)
      return new Response('{}', { status: 404 })
    }),
  )
}

beforeEach(async () => {
  calls = []
  wsHandlers.clear()
  invoke.mockReset()
  invoke.mockImplementation(async (command: string) => {
    if (command === 'import_read_folders') return FOLDERS
    if (command === 'import_upload') return { copied: 2, alreadyThere: 0, failed: [], cancelled: false, stopped: null }
    return null
  })
  finished = { files: 2, copied: 2, alreadyThere: 0, notSent: 0, scanJobId: 9, untagged: [] }
  planFor = (body) => {
    const overrides = (body.overrides as { source: string; artist?: string; album?: string; skip?: boolean }[]) ?? []
    const skipped = new Set(overrides.filter((o) => o.skip).map((o) => o.source))
    return {
      root: { id: 3, path: '/mnt/music/Library', writable: true },
      albums: [album('Days', 'The Mountain Goats', 'Days', 100), album('Tidal', 'Fiona Apple', 'Tidal', 50)].map((a) => {
        // The server's plan (routes/import.ts): a rename names the album
        // and says what its copies' tags will take.
        const renamed = overrides.find((o) => o.source === a.source && (o.artist || o.album))
        return {
          ...a,
          ...(renamed
            ? {
                artist: renamed.artist ?? a.artist,
                album: renamed.album ?? a.album,
                retag: { ...(renamed.artist !== a.artist ? { artist: { from: a.artist, to: renamed.artist } } : {}), album: renamed.album },
              }
            : {}),
          skip: skipped.has(a.source),
        }
      }),
      collisions: [],
    }
  }
  serve()
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }))
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  container = document.createElement('div')
  document.body.appendChild(container)
  await act(async () => {
    root = createRoot(container)
    root.render(createElement(ImportMusic))
  })
})

afterEach(() => {
  act(() => root?.unmount())
  root = null
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function settle() {
  for (let i = 0; i < 5; i++) await act(async () => await new Promise((r) => setTimeout(r, 0)))
}

function text() {
  return document.body.textContent ?? ''
}

function type(label: string, value: string) {
  const input = document.querySelector(`input[aria-label="${label}"]`) as HTMLInputElement
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function button(label: string): HTMLButtonElement {
  const found = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)
  if (!found) throw new Error(`no button "${label}" in: ${text()}`)
  return found as HTMLButtonElement
}

async function openWith(paths: string[]) {
  await act(async () => openImportMusic(paths))
  await settle()
}

async function emit(name: string, payload: unknown) {
  const handler = tauriEvents.get(name)
  if (!handler) throw new Error(`nothing listens for ${name}`)
  await act(async () => handler({ payload }))
}

function bar(label: string): HTMLElement {
  const found = document.querySelector(`[role="progressbar"][aria-label="${label}"]`)
  if (!found) throw new Error(`no "${label}" bar in: ${text()}`)
  return found as HTMLElement
}

/** A promise the test settles itself, for a call that's still running. */
function pending<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

describe('ImportMusic', () => {
  it('reads dropped folders, plans them, and shows each album and what was left out', async () => {
    await openWith(['/Users/someone/Downloads'])
    expect(invoke).toHaveBeenCalledWith('import_read_folders', { paths: ['/Users/someone/Downloads'] })
    const plan = calls.find((c) => c.url.endsWith('/import/plan'))!
    expect(plan.body).toEqual({
      libraryRootId: 3,
      folders: [{ name: 'Downloads', files: FOLDERS[0]!.files.map(({ path, size, tags }) => ({ path, size, tags })) }],
      overrides: [],
    })
    expect(text()).toContain('2 albums, 2 files to copy · 150 bytes')
    expect(text()).toContain('The Mountain Goats – Days')
    expect(text()).toContain('1 archive (ZIP) weren')
    expect(button('copy 2 albums').disabled).toBe(false)
  })

  it('plans again without an album that was unticked', async () => {
    await openWith(['/Users/someone/Downloads'])
    const box = document.querySelector('[aria-label="Add Fiona Apple – Tidal"]') as HTMLElement
    await act(async () => box.click())
    await settle()
    const last = calls.filter((c) => c.url.endsWith('/import/plan')).at(-1)!
    expect(last.body!.overrides).toEqual([{ folder: 0, source: 'Tidal', skip: true }])
    expect(text()).toContain('1 album, 1 file to copy · 100 bytes')
  })

  it('copies through a session, then says when the library has them', async () => {
    await openWith(['/Users/someone/Downloads'])
    await act(async () => button('copy 2 albums').click())
    await settle()
    expect(invoke).toHaveBeenCalledWith('import_upload', {
      request: {
        apiBase: 'http://192.0.2.1:8910/api/v1',
        token: 'owner-token',
        sessionId: 'sess',
        files: [
          { n: 0, localPath: '/Users/someone/Downloads/Days/01.flac', size: 100, mtimeMs: 1 },
          { n: 1, localPath: '/Users/someone/Downloads/Tidal/01.flac', size: 50, mtimeMs: 2 },
        ],
      },
    })
    expect(calls.some((c) => c.url.endsWith('/import/sessions/sess/finish'))).toBe(true)
    expect(text()).toContain('Copied 2 files.')
    expect(text()).toContain('Legato is adding them to your library')
    await act(async () => wsHandlers.get('scan:done')?.({ jobId: 9 }))
    expect(text()).toContain('in your library now')
  })

  // #586: Progress takes 0 to 100, and a fraction left both bars at the start.
  it('fills the reading bar by tracks read', async () => {
    const reading = pending<typeof FOLDERS>()
    invoke.mockImplementation(async (command: string) => (command === 'import_read_folders' ? reading.promise : null))
    await openWith(['/Users/someone/Downloads'])
    await emit(READING_EVENT, { done: 3, total: 4 })
    expect(bar('Reading the folders').getAttribute('aria-valuenow')).toBe('75')
    expect(text()).toContain('reading tags · 3 of 4 tracks')
    await act(async () => reading.resolve(FOLDERS))
    await settle()
  })

  it('fills the copying bar by bytes sent, and says how long is left once it knows', async () => {
    const sending = pending<object>()
    invoke.mockImplementation(async (command: string) => {
      if (command === 'import_read_folders') return FOLDERS
      if (command === 'import_upload') return sending.promise
      return null
    })
    await openWith(['/Users/someone/Downloads'])
    await act(async () => button('copy 2 albums').click())
    await settle()
    expect(bar('Copying').getAttribute('aria-valuenow')).toBe('0')

    // One byte a second of 150: after the warm-up, 144 bytes are about 2 min.
    const clock = vi.spyOn(Date, 'now')
    const at = async (seconds: number, done: number) => {
      clock.mockReturnValue(1_000_000 + seconds * 1000)
      await emit(PROGRESS_EVENT, { n: 0, fileBytes: done, fileSize: 100, doneBytes: done, totalBytes: 150 })
    }
    await at(0, 0)
    await at(3, 3)
    expect(text()).not.toContain('left')
    await at(6, 6)
    expect(text()).toContain('6 bytes of 150 bytes · about 2 min left')
    await at(30, 30)
    expect(bar('Copying').getAttribute('aria-valuenow')).toBe('20')
    expect(text()).toContain('1 of 2 files · 30 bytes of 150 bytes · about 2 min left')

    await act(async () => sending.resolve({ copied: 2, alreadyThere: 0, failed: [], cancelled: false, stopped: null }))
    await settle()
    expect(text()).toContain('Copied 2 files.')
  })

  // #587: a rename reaches the copies' tags, and the panel says so.
  it('says a rename goes into the copies\' tags, and plans with it', async () => {
    await openWith(['/Users/someone/Downloads'])
    await act(async () => button('rename').click())
    expect(text()).toContain('The copies take these names in their tags, not only in their folder names.')
    expect(text()).toContain('The files on this computer stay as they are.')
    await act(async () => type('Album', 'All Hail West Texas'))
    await act(async () => button('save').click())
    await settle()
    const last = calls.filter((c) => c.url.endsWith('/import/plan')).at(-1)!
    expect(last.body!.overrides).toEqual([{ folder: 0, source: 'Days', artist: 'The Mountain Goats', album: 'All Hail West Texas' }])
    expect(text()).toContain('The Mountain Goats – All Hail West Texas')
    expect(text()).toContain("renamed: the copies' tags will carry these names")
  })

  it("names the copies that couldn't take a rename's new names", async () => {
    finished = {
      files: 3,
      copied: 3,
      alreadyThere: 0,
      notSent: 0,
      scanJobId: 9,
      untagged: [
        { target: 'Fiona Apple/Tidal/01.ogg', reason: "Legato can't write tags to Ogg files yet, only FLAC, MP3 and M4A" },
        { target: 'Fiona Apple/Tidal/02.ogg', reason: "Legato can't write tags to Ogg files yet, only FLAC, MP3 and M4A" },
        { target: 'Fiona Apple/Tidal/03.flac', reason: "Their tags couldn't be written: Unsupported format." },
      ],
    }
    await openWith(['/Users/someone/Downloads'])
    await act(async () => button('copy 2 albums').click())
    await settle()
    expect(text()).toContain("3 files couldn't take the new names, so they read in your library as they were tagged:")
    expect(text()).toContain("Legato can't write tags to Ogg files yet, only FLAC, MP3 and M4A.")
    expect(text()).toContain('Fiona Apple/Tidal/01.ogg')
    expect(text()).toContain('Fiona Apple/Tidal/02.ogg')
    expect(text()).toContain("Their tags couldn't be written: Unsupported format.")
    expect(text()).not.toContain('format..')
  })

  it("says nothing about names when every copy took them, or the server doesn't say", async () => {
    finished = { files: 2, copied: 2, alreadyThere: 0, notSent: 0, scanJobId: 9 }
    await openWith(['/Users/someone/Downloads'])
    await act(async () => button('copy 2 albums').click())
    await settle()
    expect(text()).toContain('Copied 2 files.')
    expect(text()).not.toContain('new names')
  })

  // #602: tracks Legato can't write tags to keep their old names, so a
  // renamed album holding some would arrive as two albums.
  describe('a renamed album with tracks that can’t take the new names', () => {
    /** The default plan, with Days's files swapped for these names. */
    function daysHolds(names: string[]) {
      const plain = planFor
      planFor = (body) => {
        const plan = plain(body) as { albums: ReturnType<typeof album>[] }
        const days = plan.albums[0]!
        days.files = names.map((name) => ({ path: `Days/${name}`, target: `${days.destination}/${name}`, size: 10, onServer: false }))
        days.tracks = names.length
        return plan
      }
    }

    async function renameDays(title: string) {
      await act(async () => button('rename').click())
      await act(async () => type('Album', title))
      await act(async () => button('save').click())
      await settle()
    }

    it('says how many before anything is copied, and copies anyway once asked to', async () => {
      daysHolds(['01.flac', '02.flac', '03.ape', 'cover.jpg'])
      await openWith(['/Users/someone/Downloads'])
      expect(text()).not.toContain('new names')
      await renameDays('All Hail West Texas')
      expect(text()).toContain(
        "1 of its 3 tracks is an APE file, and Legato can't write new names into that yet, so the library would file it under the old names, apart from the rest.",
      )
      expect(text()).toContain("A renamed album holds tracks that can't take its new names.")
      expect(text()).not.toContain("renamed: the copies' tags will carry these names")
      expect(button('copy 2 albums').disabled).toBe(true)

      await act(async () => button('copy anyway').click())
      expect(text()).toContain('copying it anyway')
      expect(text()).not.toContain("A renamed album holds tracks that can't take its new names.")
      expect(button('copy 2 albums').disabled).toBe(false)
      await act(async () => button('copy 2 albums').click())
      await settle()
      const session = calls.find((c) => c.url.endsWith('/import/sessions'))!
      expect(session.body!.overrides).toEqual([{ folder: 0, source: 'Days', artist: 'The Mountain Goats', album: 'All Hail West Texas' }])
      expect(text()).toContain('Copied 2 files.')
    })

    it('keeps an album of only such tracks in one piece when the rename is dropped', async () => {
      daysHolds(['01.ogg', '02.ogg'])
      await openWith(['/Users/someone/Downloads'])
      await renameDays('All Hail West Texas')
      expect(text()).toContain(
        "Its 2 tracks are Ogg files, and Legato can't write new names into those yet, so the library would file them under the old names. Only the folders would be renamed.",
      )
      expect(button('copy 2 albums').disabled).toBe(true)

      await act(async () => button('keep the old names').click())
      await settle()
      const last = calls.filter((c) => c.url.endsWith('/import/plan')).at(-1)!
      expect(last.body!.overrides).toEqual([{ folder: 0, source: 'Days' }])
      expect(text()).toContain('The Mountain Goats – Days')
      expect(text()).not.toContain('new names')
      expect(button('copy 2 albums').disabled).toBe(false)
    })

    it('asks again after a second rename, and not for an album that was unticked', async () => {
      daysHolds(['01.flac', '02.ogg'])
      await openWith(['/Users/someone/Downloads'])
      await renameDays('All Hail West Texas')
      await act(async () => button('copy anyway').click())
      await renameDays('Tallahassee')
      expect(text()).toContain('1 of its 2 tracks is an Ogg file')
      expect(button('copy 2 albums').disabled).toBe(true)

      const box = document.querySelector('[aria-label="Add The Mountain Goats – Tallahassee"]') as HTMLElement
      await act(async () => box.click())
      await settle()
      expect(text()).not.toContain('new names')
      expect(button('copy 1 album').disabled).toBe(false)
    })
  })

  it("won't copy while two albums would share a folder", async () => {
    planFor = () => ({
      root: { id: 3, path: '/mnt/music/Library', writable: true },
      albums: [album('Days', 'X', 'Y', 100), album('Tidal', 'X', 'Y', 50)],
      collisions: [{ albums: [0, 1], destination: 'X/Y' }],
    })
    await openWith(['/Users/someone/Downloads'])
    expect(text()).toContain('2 albums would go into X/Y')
    expect(button('copy 2 albums').disabled).toBe(true)
  })

  it("says so when the library folder can't be written to", async () => {
    planFor = () => ({
      root: { id: 3, path: '/mnt/music/Library', writable: false },
      albums: [album('Days', 'X', 'Y', 100)],
      collisions: [],
    })
    await openWith(['/Users/someone/Downloads'])
    expect(text()).toContain("can't be written to")
    expect(button('copy 1 album').disabled).toBe(true)
  })

  it('reports a stopped copy and how to finish it', async () => {
    invoke.mockImplementation(async (command: string) => {
      if (command === 'import_read_folders') return FOLDERS
      if (command === 'import_upload')
        return { copied: 1, alreadyThere: 0, failed: [], cancelled: false, stopped: 'The server stopped answering: refused.' }
      return null
    })
    await openWith(['/Users/someone/Downloads'])
    await act(async () => button('copy 2 albums').click())
    await settle()
    expect(text()).toContain('Copying stopped after 1 file: The server stopped answering: refused.')
    expect(text()).toContain('nothing is copied twice')
  })
})

describe('the helpers', () => {
  it('joins a local path with the separator its folder uses', () => {
    expect(localPath('/Users/a/Music', 'Album/01.flac')).toBe('/Users/a/Music/Album/01.flac')
    expect(localPath('/Users/a/Music/', 'Album/01.flac')).toBe('/Users/a/Music/Album/01.flac')
    expect(localPath('C:\\Users\\a\\Music', 'Album/Disc 1/01.flac')).toBe('C:\\Users\\a\\Music\\Album\\Disc 1\\01.flac')
  })

  // #602: from the plan's own file names, only what the copy sends.
  it('counts the tracks a rename would leave under their old names', () => {
    const files = (...names: [string, boolean][]) =>
      names.map(([path, onServer]) => ({ path, target: `A/B/${path}`, size: 1, onServer }))
    const renamed = (list: ReturnType<typeof files>) => ({ ...album('B', 'A', 'B', 1), retag: { album: 'C' }, files: list })
    expect(keepingOldNames(renamed(files(['01.FLAC', false], ['02.Ogg', false], ['03.ape', false], ['04.ogg', true])))).toEqual({
      tracks: 2,
      of: 3,
      formats: ['APE', 'Ogg'],
    })
    // A WAV takes the new names now (#682), as FLAC, MP3 and M4A do.
    expect(keepingOldNames(renamed(files(['01.flac', false], ['02.wav', false], ['03.WAV', false])))).toBeNull()
    // Not a track (.opus, .aiff, art) or not renamed: nothing to say.
    expect(keepingOldNames(renamed(files(['01.flac', false], ['02.opus', false], ['cover.jpg', false])))).toBeNull()
    expect(keepingOldNames({ ...album('B', 'A', 'B', 1), files: files(['01.ogg', false]) })).toBeNull()
    expect(keepingOldNames({ ...renamed(files(['01.ogg', false])), retag: null })).toBeNull()
  })

  it('sizes in decimal units', () => {
    expect([formatBytes(999), formatBytes(1500), formatBytes(340_000_000), formatBytes(18_400_000_000)]).toEqual([
      '999 bytes',
      '1.5 KB',
      '340 MB',
      '18.4 GB',
    ])
  })
})
