// @vitest-environment jsdom
//
// #667: a track's details tab takes its MusicBrainz recording's link or ID,
// matched or not, and follows the track when the match folds it into a
// recording that already had the ID.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ToastProvider } from '../../ui/Toast'
import type { NodeDetailsData } from '../nodeDetailsData'
import type { NodeDetail } from '../useNodeDetail'
import { DetailsTab } from './DetailsTab'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const MBID = 'b84ee12a-09ef-421b-82de-0441a926375b'

type Call = { path: string; method: string; body: unknown }

let root: Root | null = null
let container: HTMLDivElement
let calls: Call[]
let mbid: { value: string; source: string } | null
let answer: { status: number; body: unknown }

const json = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body }) as Response

beforeEach(() => {
  calls = []
  mbid = null
  answer = { status: 200, body: { nodeId: 7, mbid: MBID, merged: false } }
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }))
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = new URL(url).pathname.replace('/api/v1', '')
      const method = init?.method ?? 'GET'
      calls.push({ path, method, body: init?.body ? JSON.parse(String(init.body)) : undefined })
      if (path.startsWith('/tag-writes/node/')) return json({ type: 'recording', values: { title: 'Something' } })
      if (path.endsWith('/metadata')) return json({ releaseDate: null, releaseType: null, label: null, mbid })
      if (path.startsWith('/hygiene/manual-match/')) return json(answer.body, answer.status)
      return json({})
    }),
  )
  container = document.createElement('div')
  document.body.appendChild(container)
})

afterEach(() => {
  act(() => root?.unmount())
  root = null
  container.remove()
  vi.unstubAllGlobals()
})

function node(type: string): NodeDetail {
  return {
    id: 7,
    type,
    title: 'Something',
    mbid: null,
    recording: type === 'recording' ? { canonical_duration_ms: 200000 } : null,
    files: [],
    edges: [],
    facts: [],
    article: null,
    description: null,
    playCount: null,
    is_favourite: false,
    releases: [],
  } as unknown as NodeDetail
}

async function render(type = 'recording') {
  const reload = vi.fn()
  const onOpenNode = vi.fn()
  const data = {
    node: node(type),
    settled: true,
    reload,
    summary: null,
    tracklist: null,
    credits: { tracks: [], people: [] },
    kindLine: '',
    artistName: 'The Beatles',
    artistId: 3,
    albumName: 'Abbey Road',
    albumId: 5,
    canPlay: true,
    canShuffle: false,
    play: () => undefined,
    shuffle: () => undefined,
  } as NodeDetailsData
  root = createRoot(container)
  await act(async () =>
    root!.render(
      <ToastProvider>
        <DetailsTab data={data} editAsked={false} onEditStarted={() => undefined} onOpenNode={onOpenNode} onChangeCover={() => undefined} />
      </ToastProvider>,
    ),
  )
  await act(async () => new Promise((r) => setTimeout(r, 0)))
  return { reload, onOpenNode }
}

const button = (name: string) => [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === name) as HTMLButtonElement

async function paste(value: string) {
  const input = container.querySelector('input[aria-label="MusicBrainz recording link or ID"]') as HTMLInputElement
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  await act(async () => {
    setter.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => button('Match').click())
  await act(async () => new Promise((r) => setTimeout(r, 0)))
}

describe("a track's MusicBrainz recording, set from its details (#667)", () => {
  it('offers the field and a search for the track, unmatched', async () => {
    await render()
    expect(container.textContent).toContain('musicbrainz recording')
    expect(container.textContent).toContain('Paste the MusicBrainz link or ID of the recording this is.')
    const search = [...container.querySelectorAll('a')].find((a) => a.textContent === 'Search MusicBrainz')!
    expect(new URL(search.getAttribute('href')!).searchParams.get('query')).toBe('recording:"Something" AND artist:"The Beatles"')
  })

  it('offers it on a matched track too', async () => {
    mbid = { value: MBID, source: 'musicbrainz' }
    await render()
    expect(container.textContent).toContain("If this isn't the right recording, paste the MusicBrainz link or ID of the one it is.")
    expect(container.querySelector('input[aria-label="MusicBrainz recording link or ID"]')).not.toBeNull()
  })

  it('matches by hand and reloads the track when it stays where it is', async () => {
    const { reload, onOpenNode } = await render()
    await paste(`https://musicbrainz.org/recording/${MBID}`)
    expect(calls).toContainEqual({
      path: '/hygiene/manual-match/7',
      method: 'POST',
      body: { reference: `https://musicbrainz.org/recording/${MBID}` },
    })
    expect(reload).toHaveBeenCalled()
    expect(onOpenNode).not.toHaveBeenCalled()
    expect(container.querySelector('[role="status"]')?.textContent).toBe('Matched by hand. Legato keeps the ID; the file is as it was.')
  })

  it('follows the track to the recording it was folded into', async () => {
    answer = { status: 200, body: { nodeId: 41, mbid: MBID, merged: true } }
    const { reload, onOpenNode } = await render()
    await paste(MBID)
    expect(onOpenNode).toHaveBeenCalledWith(41)
    expect(reload).not.toHaveBeenCalled()
  })

  it("says what's wrong with a link and changes nothing", async () => {
    answer = { status: 422, body: { error: 'That links to a MusicBrainz artist, not a recording.' } }
    const { reload, onOpenNode } = await render()
    await paste(`https://musicbrainz.org/artist/${MBID}`)
    expect(container.textContent).toContain('That links to a MusicBrainz artist, not a recording.')
    expect(reload).not.toHaveBeenCalled()
    expect(onOpenNode).not.toHaveBeenCalled()
  })

  it("isn't offered on an album or an artist", async () => {
    await render('artist')
    expect(container.textContent).not.toContain('musicbrainz recording')
  })
})
