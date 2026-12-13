// @vitest-environment jsdom
import { act, createElement, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GraphDataContext, type GraphData } from '../canvas/graphContext'
import type { Favourite, PlaylistSummary } from '../panels/collectionsData'
import { FavouritesView, PhoneCollections } from './PhoneCollections'
import { topPhoneEntry } from './navigation'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/* The phone's collections tab (#389, step 3) against a fake server. */

let playlists: PlaylistSummary[]
let favourites: Favourite[]
let created: string[]
let asked: string[]
let root: Root | null = null

const GRAPH: GraphData = { nodes: [], edges: [], loading: false, refetch: async () => undefined, byId: new Map() }

beforeEach(() => {
  history.replaceState(null, '')
  // Each playlist's cover as the server picks it (#462): four cells.
  playlists = [
    { id: 1, name: 'Sunday mornings', track_count: 6, cover_ids: [21, 22, 23, 24] },
    { id: 2, name: 'Road trip', track_count: 1, cover_ids: [25, null, null, null] },
  ]
  favourites = [
    { id: 10, type: 'artist', title: 'Bob Dylan' },
    { id: 11, type: 'release', title: 'Highway 61 Revisited' },
  ]
  created = []
  asked = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const route = new URL(input).pathname.replace(/^.*\/api\/v1/, '')
      asked.push(route)
      if (route === '/playlists' && init?.method === 'POST') {
        const { name } = JSON.parse(String(init.body)) as { name: string }
        created.push(name)
        const playlist = { id: 99, name, track_count: 0, cover_ids: [null, null, null, null] }
        playlists = [...playlists, playlist]
        return Response.json(playlist)
      }
      if (route === '/playlists') return Response.json(playlists)
      if (route === '/favourites') return Response.json(favourites)
      if (route === '/favourites/cover') return Response.json({ cover_ids: [11, 10, null, null] })
      if (/^\/playlists\/\d+\/tracks$/.test(route)) return Response.json([])
      // A playlist that wasn't imported has no import report.
      return Response.json(null)
    }),
  )
  vi.stubGlobal(
    'WebSocket',
    class {
      onmessage = null
      close() {}
    },
  )
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined })),
  )
})

afterEach(() => {
  act(() => root?.unmount())
  root = null
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

async function settle() {
  for (let i = 0; i < 3; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }
}

async function render(node: ReactElement = createElement(PhoneCollections, { onOpenYou: () => undefined })) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  await act(async () => {
    root = createRoot(container)
    root.render(createElement(GraphDataContext.Provider, { value: GRAPH }, node))
  })
  await settle()
  return { container }
}

const tiles = (container: HTMLElement) =>
  [...container.querySelectorAll('[aria-label="Collections"] > li')].map((li) => li.textContent?.trim())
const button = (container: HTMLElement, text: string) =>
  [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes(text))!

describe('the phone collections tab', () => {
  it('heads the page with its title, "new" and the avatar', async () => {
    const { container } = await render()
    expect(container.querySelector('h1')?.textContent).toBe('Collections')
    expect(button(container, 'new').className).toContain('h-[36px]')
    expect(container.querySelector('button[aria-label="You"]')).not.toBeNull()
  })

  it('counts favourites as one collection, first, then the playlists, under "playlists"', async () => {
    const { container } = await render()
    expect(container.textContent).toContain('playlists3')
    expect(tiles(container)).toEqual(['Favourites2 favourites', 'Sunday mornings6 tracks', 'Road trip1 track'])
  })

  it("draws Favourites as the heart and each playlist's cover from the server's cells, asking for no tracks", async () => {
    const { container } = await render()
    const tilesNow = [...container.querySelectorAll('[aria-label="Collections"] > li')]
    const covers = tilesNow.map((li) => [...li.querySelectorAll('img')].map((img) => new URL(img.src).pathname.replace(/^.*\/api\/v1/, '')))
    expect(covers).toEqual([[], ['/nodes/21/cover', '/nodes/22/cover', '/nodes/23/cover', '/nodes/24/cover'], ['/nodes/25/cover']])
    // The heart, filled, in the accent, on wash-2.
    const art = tilesNow[0].querySelector<HTMLElement>('[class*="aspect-square"]')!
    expect(art.querySelector('svg')).not.toBeNull()
    expect(art.className).toContain('text-[var(--color-accent)]')
    expect(art.className).toContain('bg-[var(--color-wash-2)]')
    expect(asked.some((route) => /^\/playlists\/\d+\/tracks$/.test(route))).toBe(false)
  })

  it('leaves favourites out when there are none', async () => {
    favourites = []
    const { container } = await render()
    expect(container.textContent).toContain('playlists2')
    expect(tiles(container)).toEqual(['Sunday mornings6 tracks', 'Road trip1 track'])
  })

  it('pushes Favourites and a playlist as pages on the tab', async () => {
    const { container } = await render()
    await act(async () => button(container, 'Favourites').click())
    expect(topPhoneEntry()).toEqual({ kind: 'favourites' })
    await act(async () => button(container, 'Road trip').click())
    expect(topPhoneEntry()).toEqual({ kind: 'playlist', playlistId: 2 })
  })

  it('names a new playlist from "new" and opens it', async () => {
    const { container } = await render()
    await act(async () => button(container, 'new').click())
    await act(async () => button(document.body, 'New playlist').click())
    const field = container.querySelector<HTMLInputElement>('input[aria-label="New playlist name"]')!
    expect(field).not.toBeNull()
    await act(async () => {
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setValue.call(field, 'Late night')
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(button(container, 'Create').className).toContain('touch-target')
    await act(async () => button(container, 'Create').click())
    await settle()
    expect(created).toEqual(['Late night'])
    expect(topPhoneEntry()).toEqual({ kind: 'playlist', playlistId: 99 })
  })

  it("says there's nothing yet, with the desktop's two ways to start, at a phone's size", async () => {
    playlists = []
    favourites = []
    const { container } = await render()
    expect(container.textContent).toContain('No playlists yet')
    expect(container.querySelector('[aria-label="Collections"]')).toBeNull()
    for (const name of ['New playlist', 'Import']) {
      expect(button(container, name).className).toContain('h-[36px]')
      expect(button(container, name).className).toContain('touch-target')
    }
    await act(async () => button(container, 'Import').click())
    expect(topPhoneEntry()).toEqual({ kind: 'import' })
  })
})

describe("Favourites' page", () => {
  it("lists what was favourited, in the library's words, and opens it", async () => {
    const onOpenNode = vi.fn()
    const { container } = await render(createElement(FavouritesView, { onOpenNode }))
    const list = container.querySelector('ul[aria-label="Favourites"]')!
    expect(list.textContent).toContain('Bob Dylan')
    expect(list.textContent).toContain('album')
    await act(async () => button(list as HTMLElement, 'Highway 61 Revisited').click())
    expect(onOpenNode).toHaveBeenCalledWith(11)
  })

  // #668: a favourited credit is a credit, not a producer.
  it('calls a favourited credit a credit', async () => {
    favourites = [{ id: 12, type: 'credit', title: 'Mara Quill' }]
    const { container } = await render(createElement(FavouritesView, { onOpenNode: vi.fn() }))
    const list = container.querySelector('ul[aria-label="Favourites"]')!
    expect(list.textContent).toContain('Mara Quillcredit')
    expect(list.textContent).not.toContain('producer')
  })
})
