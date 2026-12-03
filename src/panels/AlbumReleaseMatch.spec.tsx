// @vitest-environment jsdom
//
// #594: an album's MusicBrainz release, set by hand from its metadata tab:
// the link is looked up, the pairing reviewed, and only then applied.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AlbumReleaseMatch } from './AlbumReleaseMatch'
import { appliedLine, trackNumber, type ReleaseReview } from './releaseMatchWords'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

type Call = { path: string; method: string; body: unknown }

let root: Root | null = null
let container: HTMLDivElement
let calls: Call[]
let reviewAnswer: { status: number; body: unknown }
let applyAnswer: { status: number; body: unknown }

const REVIEW: ReleaseReview = {
  token: 'tok-1',
  release: {
    mbid: '1d4ad9cb-5c11-4c3c-a3c8-8f4b3d4a8e81',
    title: 'The White Album',
    artist: 'The Beatles',
    date: '1968-11-22',
    discs: 2,
    tracks: 4,
  },
  replaces: { mbid: '9e53c190-5621-3848-8ae4-39ad9f7d9ace', title: null, byHand: false },
  placed: [
    {
      fileId: 1,
      title: 'Back in the USSR',
      disc: 1,
      position: 1,
      releaseTitle: 'Back in the U.S.S.R.',
      durationMs: 163000,
      fileDurationMs: 163400,
      by: 'number',
      titleAgrees: true,
    },
    {
      fileId: 2,
      title: 'Cumpleaños',
      disc: 2,
      position: 1,
      releaseTitle: 'Birthday',
      durationMs: 162000,
      fileDurationMs: 162500,
      by: 'number',
      titleAgrees: false,
    },
  ],
  unplaced: [{ fileId: 3, title: 'Bonus Demo', disc: null, trackNo: null, reason: 'No track on the release is called “Bonus Demo”' }],
  missing: [{ disc: 2, position: 2, title: 'Yer Blues', durationMs: 241000 }],
  writes: {
    fileCount: 1,
    formats: ['FLAC'],
    skipped: [
      {
        fileId: 2,
        path: '/music/White Album/2-01.ogg',
        reason: "Legato can't write tags to Ogg files yet, only FLAC, MP3 and M4A, so its match is kept in Legato alone",
      },
    ],
  },
}

const json = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body }) as Response

beforeEach(() => {
  calls = []
  reviewAnswer = { status: 200, body: REVIEW }
  applyAnswer = { status: 200, body: { placed: 2, written: 1, failed: [], notReadBack: [] } }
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
      if (path.endsWith('/apply')) return json(applyAnswer.body, applyAnswer.status)
      if (path.startsWith('/hygiene/release-match/')) return json(reviewAnswer.body, reviewAnswer.status)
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

function mount(onApplied = vi.fn()) {
  act(() => {
    root = createRoot(container)
    root.render(<AlbumReleaseMatch albumId={12} onApplied={onApplied} />)
  })
  return onApplied
}

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

function type(value: string) {
  const input = container.querySelector('input[aria-label="MusicBrainz release link or ID"]') as HTMLInputElement
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    setter.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function button(name: string): HTMLButtonElement {
  const found = [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === name)
  if (!found) throw new Error(`no button "${name}" in: ${container.textContent}`)
  return found as HTMLButtonElement
}

async function lookUp(link = 'https://musicbrainz.org/release/1d4ad9cb-5c11-4c3c-a3c8-8f4b3d4a8e81') {
  type(link)
  await act(async () => button('Look up').click())
  await settle()
}

describe('AlbumReleaseMatch', () => {
  it('looks the pasted link up and shows the pairing before anything is applied', async () => {
    mount()
    expect(button('Look up').disabled).toBe(true)
    await lookUp()

    expect(calls).toEqual([
      {
        path: '/hygiene/release-match/12',
        method: 'POST',
        body: { reference: 'https://musicbrainz.org/release/1d4ad9cb-5c11-4c3c-a3c8-8f4b3d4a8e81' },
      },
    ])
    const text = container.textContent ?? ''
    expect(text).toContain('review before matching')
    expect(text).toContain('The White Album')
    expect(text).toContain('The Beatles · 1968-11-22 · 2 discs · 4 tracks')
    // The release it replaces, by its ID when MusicBrainz's match left no title.
    expect(text).toContain('Replaces the release MusicBrainz matched (9e53c190)')
    // Placed, numbered by disc, with a title the release spells otherwise.
    expect(text).toContain('1-01')
    expect(text).toContain('as “Birthday” on the release')
    expect(text).not.toContain('as “Back in the U.S.S.R.”')
    // What it couldn't place and why, and what has no file.
    expect(text).toContain('Bonus Demo')
    expect(text).toContain('No track on the release is called “Bonus Demo”.')
    expect(text).toContain('Yer Blues')
    // What it writes, and the files it can't write to, by name.
    expect(text).toContain('Writes MusicBrainz IDs to 1 FLAC file. You can revert from Library health.')
    expect(text).toContain('Writes nothing to 1 file')
    expect(text).toContain('so its match is kept in Legato alone.')
    expect(text).toContain('2-01.ogg')
    expect(button('Match 2 tracks')).toBeTruthy()
  })

  it('applies the review it showed, then says what it did', async () => {
    const onApplied = mount()
    await lookUp()
    await act(async () => button('Match 2 tracks').click())
    await settle()

    expect(calls.at(-1)).toEqual({ path: '/hygiene/release-match/12/apply', method: 'POST', body: { token: 'tok-1' } })
    expect(onApplied).toHaveBeenCalledTimes(1)
    expect(container.textContent).toContain(
      'Matched 2 tracks from The White Album. MusicBrainz IDs written to 1 file; you can revert them from Library health.',
    )
    expect(container.textContent).not.toContain('review before matching')
  })

  it('cancels without applying anything', async () => {
    const onApplied = mount()
    await lookUp()
    act(() => button('cancel').click())
    expect(container.textContent).not.toContain('review before matching')
    expect(calls.filter((c) => c.path.endsWith('/apply'))).toEqual([])
    expect(onApplied).not.toHaveBeenCalled()
  })

  it("shows the server's words when the link isn't a release", async () => {
    reviewAnswer = {
      status: 422,
      body: { error: "That's a release group, which is every edition at once. Open the edition you have and paste its release link." },
    }
    mount()
    await lookUp('https://musicbrainz.org/release-group/9162580e-5df4-32de-80cc-f45a8d8a9b1d')
    expect(container.textContent).toContain('Open the edition you have and paste its release link.')
    expect(container.textContent).not.toContain('review before matching')
  })

  it("names the files whose IDs didn't land", async () => {
    applyAnswer = {
      status: 200,
      body: { placed: 2, written: 1, failed: [{ fileId: 1, path: '/music/a/01.flac', error: 'EACCES' }], notReadBack: [] },
    }
    mount()
    await lookUp()
    await act(async () => button('Match 2 tracks').click())
    await settle()
    expect(container.textContent).toContain('01.flac: EACCES')
  })
})

describe('wording', () => {
  it('numbers a track by disc only on a release of more than one', () => {
    expect(trackNumber(1, 3, 1)).toBe('3')
    expect(trackNumber(2, 5, 2)).toBe('2-05')
  })

  it('says where the IDs went, or that they stayed in Legato', () => {
    expect(appliedLine({ placed: 3, written: 0, failed: [], notReadBack: [] }, 'Abbey Road')).toBe(
      'Matched 3 tracks from Abbey Road. The IDs are kept in Legato.',
    )
  })
})
