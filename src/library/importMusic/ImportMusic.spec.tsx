// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Adding music from the desktop app (#530): the panel against a faked Rust
// side and server. invoke() stands in for src-tauri/src/import.rs, fetch for
// server/src/routes/import.ts.

const invoke = vi.fn()
const wsHandlers = new Map<string, (payload?: unknown) => void>()
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true, invoke: (...args: unknown[]) => invoke(...args) }))
vi.mock('@tauri-apps/api/event', () => ({ listen: () => Promise.resolve(() => {}) }))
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
const { localPath, formatBytes } = await import('./importMusicApi')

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
      if (url.endsWith('/finish')) return Response.json({ files: 2, copied: 2, alreadyThere: 0, notSent: 0, scanJobId: 9 })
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
  planFor = (body) => {
    const overrides = (body.overrides as { source: string; skip?: boolean }[]) ?? []
    const skipped = new Set(overrides.filter((o) => o.skip).map((o) => o.source))
    return {
      root: { id: 3, path: '/mnt/music/Library', writable: true },
      albums: [album('Days', 'The Mountain Goats', 'Days', 100), album('Tidal', 'Fiona Apple', 'Tidal', 50)].map((a) => ({
        ...a,
        skip: skipped.has(a.source),
      })),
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
})

async function settle() {
  for (let i = 0; i < 5; i++) await act(async () => await new Promise((r) => setTimeout(r, 0)))
}

function text() {
  return document.body.textContent ?? ''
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

  it('sizes in decimal units', () => {
    expect([formatBytes(999), formatBytes(1500), formatBytes(340_000_000), formatBytes(18_400_000_000)]).toEqual([
      '999 bytes',
      '1.5 KB',
      '340 MB',
      '18.4 GB',
    ])
  })
})
