// @vitest-environment jsdom
//
// #672: a reissue's details tab says when it first came out, beside the
// release date its own files give it.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ToastProvider } from '../../ui/Toast'
import type { NodeDetailsData } from '../nodeDetailsData'
import type { NodeDetail } from '../useNodeDetail'
import { DetailsTab } from './DetailsTab'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const TRACK: NodeDetail = {
  id: 3,
  type: 'recording',
  title: 'Rain',
  mbid: null,
  created_at: '2026-10-11 03:17:11',
  recording: { canonical_duration_ms: 180_000 },
  files: [
    {
      id: 30,
      file_path: '/music/Pearl/Northern Fever/01 Rain.mp3',
      format: 'MPEG',
      bitrate: 320_000,
      track_no: 1,
      bpm: null,
      label: null,
      release_date: '2011-03-14',
      release_type: null,
    },
  ],
  edges: [],
  facts: [],
  article: null,
  description: null,
  playCount: 0,
  is_favourite: false,
  releases: [],
}

const ALBUM: NodeDetail = { ...TRACK, id: 2, type: 'release', title: 'Northern Fever', recording: null, files: [] }

let metadata: Record<string, unknown> = {}

function data(node: NodeDetail): NodeDetailsData {
  return {
    node,
    settled: true,
    reload: () => undefined,
    summary: null,
    tracklist: null,
    credits: { people: [], tracks: [] } as unknown as NodeDetailsData['credits'],
    kindLine: '',
    artistName: null,
    artistId: null,
    albumName: null,
    albumId: null,
    canPlay: true,
    canShuffle: false,
    play: () => undefined,
    shuffle: () => undefined,
  }
}

let root: Root | null = null
let host: HTMLDivElement

beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const path = new URL(url, 'http://test').pathname
      const body = path.endsWith('/metadata')
        ? metadata
        : path.includes('/tag-writes/node/')
          ? { type: 'recording', values: { title: 'Rain', releaseDate: '2011-03-14' } }
          : null
      return { ok: body != null, json: async () => body }
    }),
  )
})

afterEach(() => {
  act(() => root?.unmount())
  root = null
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

async function render(node: NodeDetail) {
  await act(async () => {
    root = createRoot(host)
    root.render(
      createElement(
        ToastProvider,
        null,
        createElement(DetailsTab, {
          data: data(node),
          editAsked: false,
          onEditStarted: () => undefined,
          onOpenNode: () => undefined,
          onChangeCover: () => undefined,
        }),
      ),
    )
  })
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

/** The details rows, as label and value. */
function rows(): [string, string][] {
  return [...host.querySelectorAll('dt')].map((dt) => [dt.textContent ?? '', dt.nextElementSibling?.textContent ?? ''])
}

describe('first released (#672)', () => {
  it('says when a reissue first came out, in a row of its own under its release date', async () => {
    metadata = {
      releaseDate: { value: '2011-03-14', source: 'tags' },
      releaseType: null,
      label: null,
      mbid: null,
      firstReleased: 1971,
    }
    await render(TRACK)
    const labels = rows().map(([label]) => label)
    expect(labels.indexOf('first released')).toBe(labels.indexOf('release date') + 1)
    expect(rows().filter(([label]) => label === 'release date' || label === 'first released')).toEqual([
      ['release date', '2011-03-14'],
      ['first released', '1971'],
    ])
  })

  it('says it on an album too', async () => {
    metadata = { releaseDate: { value: '2011', source: 'tags' }, releaseType: null, label: null, mbid: null, firstReleased: 1969 }
    await render(ALBUM)
    expect(rows()).toContainEqual(['first released', '1969'])
  })

  it('leaves the row out when the record first came out then, and for a server from before #672', async () => {
    metadata = { releaseDate: { value: '1971-11-08', source: 'tags' }, releaseType: null, label: null, mbid: null, firstReleased: null }
    await render(TRACK)
    expect(rows().map(([label]) => label)).not.toContain('first released')
    act(() => root?.unmount())
    metadata = { releaseDate: { value: '2011-03-14', source: 'tags' }, releaseType: null, label: null, mbid: null }
    await render(TRACK)
    expect(rows()).toContainEqual(['release date', '2011-03-14'])
    expect(rows().map(([label]) => label)).not.toContain('first released')
  })
})
