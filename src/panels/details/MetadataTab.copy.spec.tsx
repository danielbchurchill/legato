// @vitest-environment jsdom
//
// #589: the details panel's MusicBrainz row copies its ID, for a track, an
// album and an artist, on the desktop and in the phone's sheet.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ToastProvider } from '../../ui/Toast'
import { MetadataTab } from './MetadataTab'
import type { NodeDetail } from '../useNodeDetail'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const RECORDING = 'b1a9c0e9-d987-4042-ae91-78d6a3267d69'
const RELEASE = '5c5b6c9e-4b9b-4d1b-9a8f-6d0e3a0f2c11'
const ARTIST = '7a2c3b1d-0f4e-4d2a-9c8b-1e2f3a4b5c6d'

const node = (id: number, type: string, title: string): NodeDetail => ({
  id,
  type,
  title,
  mbid: null,
  created_at: '2026-10-11 03:17:11',
  recording: type === 'recording' ? { canonical_duration_ms: 27_000 } : null,
  files: [],
  edges: [],
  facts: [],
  article: null,
  description: null,
  playCount: null,
  is_favourite: false,
  releases: [],
})

let mbid: string | null
let root: Root | null = null
let writeText: ReturnType<typeof vi.fn>

beforeEach(() => {
  mbid = null
  writeText = vi.fn(async () => undefined)
  Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true })
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }))
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const path = new URL(url, 'http://test').pathname
      if (path.endsWith('/metadata')) {
        return {
          ok: true,
          json: async () => ({
            releaseDate: null,
            releaseType: null,
            label: null,
            mbid: mbid ? { value: mbid, source: 'musicbrainz' } : null,
          }),
        }
      }
      if (path.includes('/tag-writes/node/')) return { ok: true, json: async () => ({ type: 'recording', values: {} }) }
      return { ok: true, json: async () => null }
    }),
  )
})

afterEach(() => {
  act(() => root?.unmount())
  root = null
  vi.unstubAllGlobals()
  Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
  document.body.innerHTML = ''
})

async function render(detail: NodeDetail, sheet = false) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root!.render(
      createElement(ToastProvider, null, createElement(MetadataTab, { node: detail, summary: null, reload: () => undefined, sheet })),
    )
  })
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
  return container
}

const mbidRow = (container: HTMLElement) =>
  [...container.querySelectorAll('dl > div')].find((row) => row.querySelector('dt')?.textContent === 'mbid')!
const copyButton = (container: HTMLElement) =>
  mbidRow(container).querySelector<HTMLButtonElement>('button[aria-label="Copy MusicBrainz ID"]')

describe("the details panel's MusicBrainz row", () => {
  it.each([
    ['a track', node(3, 'recording', "Dylan's Dream"), RECORDING],
    ['an album', node(2, 'release', 'Dylan Moss Live'), RELEASE],
    ['an artist', node(1, 'artist', 'Dylan Moss'), ARTIST],
  ])('copies the ID it shows, for %s, and says so', async (_, detail, id) => {
    mbid = id
    const container = await render(detail)
    expect(mbidRow(container).textContent).toContain(id)
    await act(async () => {
      copyButton(container)!.click()
      await Promise.resolve()
    })
    expect(writeText).toHaveBeenCalledWith(id)
    const toast = [...document.querySelectorAll('[role="status"]')].map((t) => t.textContent)
    expect(toast).toContain(`MusicBrainz ID copied${id}`)
  })

  it('has nothing to copy without an ID', async () => {
    const container = await render(node(2, 'release', 'Dylan Moss Live'))
    expect(copyButton(container)).toBeNull()
  })

  it('keeps the ID selectable beside the button', async () => {
    mbid = RECORDING
    const container = await render(node(3, 'recording', "Dylan's Dream"))
    expect(mbidRow(container).querySelector('[data-selectable]')?.textContent).toContain(RECORDING)
  })

  it("takes taps across 44px in the phone's sheet", async () => {
    mbid = RECORDING
    const container = await render(node(3, 'recording', "Dylan's Dream"), true)
    const button = copyButton(container)!
    expect(button.className).toContain('touch-target')
    expect(button.style.width).toBe('32px')
  })

  it('copies over plain HTTP, where the Clipboard API is missing', async () => {
    mbid = RECORDING
    Object.defineProperty(window, 'isSecureContext', { value: false, configurable: true })
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
    const copied: string[] = []
    document.execCommand = vi.fn(() => {
      copied.push(window.getSelection()?.toString() ?? '')
      return true
    }) as typeof document.execCommand
    const container = await render(node(3, 'recording', "Dylan's Dream"), true)
    await act(async () => {
      copyButton(container)!.click()
      await Promise.resolve()
    })
    expect(copied).toEqual([RECORDING])
  })
})
