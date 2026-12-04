// @vitest-environment jsdom
//
// #595: an artist's details deciding whether a joined line is one artist or
// several, and Library health's list of those decisions.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ArtistLineActions } from './ArtistLineActions'
import { Worklist } from './Worklists'
import { DEFAULT_GAP_VIEW } from './healthData'
import { decisionLine, listNames, usableNames, type ArtistLines, type LineDecision, type LineReview } from './artistLineWords'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

type Call = { path: string; method: string; body: unknown }

let root: Root | null = null
let container: HTMLDivElement
let calls: Call[]
let lines: ArtistLines
let review: LineReview
let decisions: LineDecision[]

const json = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body }) as Response

const JOINED: ArtistLines = {
  joined: { line: 'Willie Nelson & Somebody Unheard Of', names: ['Willie Nelson', 'Somebody Unheard Of'], decision: null },
  splitFrom: [],
  splitByHand: [],
}

beforeEach(() => {
  calls = []
  lines = JOINED
  review = {
    line: 'Willie Nelson & Somebody Unheard Of',
    kind: 'split',
    tracks: 3,
    albums: 1,
    artists: [
      { name: 'Willie Nelson', existing: true, tracks: 3, albums: 1 },
      { name: 'Somebody', existing: false, tracks: 3, albums: 1 },
    ],
    replaces: null,
  }
  decisions = [
    { id: 4, line: 'Smith & Jones', kind: 'whole', names: null, decidedAt: '2026-12-03 15:00:00' },
    { id: 3, line: 'Willie Nelson & Somebody', kind: 'split', names: ['Willie Nelson', 'Somebody'], decidedAt: '2026-12-02 15:00:00' },
  ]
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
      if (path.startsWith('/hygiene/artist-lines/artist/')) return json(lines)
      if (path === '/hygiene/artist-lines/review') return json(review)
      if (path === '/hygiene/artist-lines' && method === 'POST') return json({ decision: {}, recordings: 3, nodeId: 51 })
      if (path === '/hygiene/artist-lines' && method === 'GET') return json(decisions)
      if (path.startsWith('/hygiene/artist-lines/') && method === 'DELETE') return json({ recordings: 1 })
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

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

async function mount(onOpenNode = vi.fn(), onChanged = vi.fn(), sheet = false) {
  act(() => {
    root = createRoot(container)
    root.render(<ArtistLineActions artistId={50} sheet={sheet} onOpenNode={onOpenNode} onChanged={onChanged} />)
  })
  await settle()
  return { onOpenNode, onChanged }
}

function button(name: string): HTMLButtonElement {
  const found = [...container.querySelectorAll('button')].find(
    (b) => b.textContent?.trim() === name || b.getAttribute('aria-label') === name,
  )
  if (!found) throw new Error(`no button "${name}" in: ${container.textContent}`)
  return found as HTMLButtonElement
}

async function click(name: string) {
  await act(async () => button(name).click())
  await settle()
}

/** Return on a button by keyboard: it has focus, and the key clicks it. */
async function press(name: string) {
  const target = button(name)
  act(() => target.focus())
  await click(name)
}

async function key(input: HTMLInputElement, name: 'Enter' | 'Escape') {
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true }))
  })
  await settle()
}

function heading(text: string): HTMLElement {
  const found = [...container.querySelectorAll('h3')].find((h) => h.textContent === text)
  if (!found) throw new Error(`no heading "${text}" in: ${container.textContent}`)
  return found
}

function inputs(): HTMLInputElement[] {
  return [...container.querySelectorAll('input')] as HTMLInputElement[]
}

function type(input: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('ArtistLineActions', () => {
  it('offers to split a joined artist, proposing the names at its joiner', async () => {
    await mount()
    expect(calls[0]).toEqual({ path: '/hygiene/artist-lines/artist/50', method: 'GET', body: undefined })
    expect(container.textContent).toContain('Legato reads “Willie Nelson & Somebody Unheard Of” as one artist.')

    await click('Split into…')

    expect(inputs().map((i) => i.value)).toEqual(['Willie Nelson', 'Somebody Unheard Of'])
    // Two names is the least a split can be.
    expect(button('Remove Willie Nelson').disabled).toBe(true)
  })

  it('takes edited names to a review that says what each artist gets, then applies it', async () => {
    const { onOpenNode } = await mount()
    await click('Split into…')
    type(inputs()[1]!, 'Somebody')
    await click('add a name')
    type(inputs()[2]!, 'Extra')
    await click('Remove Extra')
    await click('Review split')

    expect(calls.at(-1)).toEqual({
      path: '/hygiene/artist-lines/review',
      method: 'POST',
      body: { line: 'Willie Nelson & Somebody Unheard Of', kind: 'split', names: ['Willie Nelson', 'Somebody'] },
    })
    const text = container.textContent ?? ''
    expect(text).toContain('review before splitting')
    expect(text).toContain('3 tracks on 1 album credit “Willie Nelson & Somebody Unheard Of”.')
    expect(text).toContain('already in your library · 3 tracks on 1 album')
    expect(text).toContain('a new artist · 3 tracks on 1 album')
    expect(text).toContain('Nothing is written to your files.')

    await click('Split into 2 artists')

    expect(calls.find((c) => c.path === '/hygiene/artist-lines' && c.method === 'POST')).toEqual({
      path: '/hygiene/artist-lines',
      method: 'POST',
      body: { line: 'Willie Nelson & Somebody Unheard Of', kind: 'split', names: ['Willie Nelson', 'Somebody'] },
    })
    // The joined artist is gone, so the panel moves to the first name.
    expect(onOpenNode).toHaveBeenCalledWith(51)
  })

  it('offers to keep a line an automatic split made as one artist', async () => {
    lines = { joined: null, splitFrom: [{ line: 'Smith & Jones' }], splitByHand: [] }
    review = {
      ...review,
      line: 'Smith & Jones',
      kind: 'whole',
      artists: [{ name: 'Smith & Jones', existing: false, tracks: 1, albums: 1 }],
    }
    const { onOpenNode } = await mount()
    expect(container.textContent).toContain('Legato split “Smith & Jones” into separate artists.')

    await click('This is one artist: Smith & Jones')
    expect(calls.at(-1)?.body).toEqual({ line: 'Smith & Jones', kind: 'whole', names: null })
    expect(container.textContent).toContain('Afterwards, they credit one artist:')
    await click('Keep as one artist')

    expect(calls.find((c) => c.path === '/hygiene/artist-lines' && c.method === 'POST')).toEqual({
      path: '/hygiene/artist-lines',
      method: 'POST',
      body: { line: 'Smith & Jones', kind: 'whole', names: null },
    })
    expect(onOpenNode).toHaveBeenCalledWith(51)
  })

  it("says what was decided by hand, and shows the server's words when it refuses", async () => {
    lines = {
      ...JOINED,
      joined: { ...JOINED.joined!, decision: { id: 1, line: 'x', kind: 'whole', names: null, decidedAt: '' } },
      splitByHand: [{ line: 'Willie Nelson & Somebody', decision: decisions[1]! }],
    }
    vi.mocked(fetch).mockImplementation(async (url) => {
      const path = new URL(String(url)).pathname.replace('/api/v1', '')
      if (path.startsWith('/hygiene/artist-lines/artist/')) return json(lines)
      return json({ error: 'A split needs at least two different names.' }, 422)
    })
    await mount()
    expect(container.textContent).toContain('You kept “Willie Nelson & Somebody Unheard Of” as one artist.')
    expect(container.textContent).toContain('You split “Willie Nelson & Somebody” by hand.')

    await click('Split into…')
    await click('Review split')
    expect(container.textContent).toContain('A split needs at least two different names.')
  })

  it('shows nothing for an artist no joined line concerns, or a server without these routes', async () => {
    lines = { joined: null, splitFrom: [], splitByHand: [] }
    await mount()
    expect(container.textContent).toBe('')
  })
})

// #616: each step takes the place of the control that has focus, so focus
// moves to what replaced it, and back to what opened it on cancel.
describe.each([
  ['desktop', false],
  ['phone sheet', true],
])('ArtistLineActions keeps focus (%s)', (_, sheet) => {
  it('moves to the first name as "Split into…" opens the editor, and back on cancel', async () => {
    await mount(vi.fn(), vi.fn(), sheet)
    await press('Split into…')
    expect(document.activeElement).toBe(inputs()[0])
    expect(inputs()[0]!.getAttribute('aria-label')).toBe('Artist 1')

    await press('cancel')
    expect(document.activeElement).toBe(button('Split into…'))
  })

  it('goes back to "Split into…" when Escape leaves the editor', async () => {
    await mount(vi.fn(), vi.fn(), sheet)
    await press('Split into…')
    await key(inputs()[1]!, 'Escape')
    expect(document.activeElement).toBe(button('Split into…'))
  })

  it('moves to the review\'s heading from "Review split" or Return in a name, and back to "Split into…" on cancel', async () => {
    await mount(vi.fn(), vi.fn(), sheet)
    await press('Split into…')
    await press('Review split')
    expect(document.activeElement).toBe(heading('review before splitting'))

    await press('cancel')
    expect(document.activeElement).toBe(button('Split into…'))

    await press('Split into…')
    act(() => inputs()[1]!.focus())
    await key(inputs()[1]!, 'Enter')
    expect(document.activeElement).toBe(heading('review before splitting'))
  })

  it('moves to the review\'s heading from "This is one artist", and back to that line\'s button on cancel', async () => {
    lines = { joined: null, splitFrom: [{ line: 'Smith & Jones' }, { line: 'Hall & Oates' }], splitByHand: [] }
    review = { ...review, line: 'Hall & Oates', kind: 'whole', artists: [{ name: 'Hall & Oates', existing: false, tracks: 1, albums: 1 }] }
    await mount(vi.fn(), vi.fn(), sheet)
    await press('This is one artist: Hall & Oates')
    expect(document.activeElement).toBe(heading('review before joining'))

    await press('cancel')
    expect(document.activeElement).toBe(button('This is one artist: Hall & Oates'))
  })

  it('gives focus back to the button that asked when the server refuses', async () => {
    vi.mocked(fetch).mockImplementation(async (url) => {
      const path = new URL(String(url)).pathname.replace('/api/v1', '')
      if (path.startsWith('/hygiene/artist-lines/artist/')) return json(lines)
      return json({ error: 'A split needs at least two different names.' }, 422)
    })
    await mount(vi.fn(), vi.fn(), sheet)
    await press('Split into…')
    await press('Review split')
    expect(container.textContent).toContain('A split needs at least two different names.')
    expect(document.activeElement).toBe(button('Review split'))
  })
})

describe("Library health's split and joined artists", () => {
  it('lists every decision with a way to undo it', async () => {
    act(() => {
      root = createRoot(container)
      root.render(
        <Worklist kind="artist-lines" gapView={DEFAULT_GAP_VIEW} onGapViewChange={() => undefined} onFocusNode={() => undefined} />,
      )
    })
    await settle()
    const text = container.textContent ?? ''
    expect(text).toContain('Kept “Smith & Jones” as one artist')
    expect(text).toContain('Split “Willie Nelson & Somebody” into Willie Nelson and Somebody')

    await act(async () => [...container.querySelectorAll('button')].filter((b) => b.textContent === 'Undo')[1]!.click())
    await settle()
    expect(calls).toContainEqual({ path: '/hygiene/artist-lines/3', method: 'DELETE', body: undefined })
  })
})

describe('artist line words', () => {
  it('keeps two or more different names for a split', () => {
    expect(usableNames([' A ', 'a', ''])).toBeNull()
    expect(usableNames(['A', ' B  C ', ''])).toEqual(['A', 'B C'])
  })

  it('lists names and decisions in sentences', () => {
    expect(listNames(['A', 'B', 'C'])).toBe('A, B and C')
    expect(decisionLine({ id: 1, line: 'A & B', kind: 'split', names: ['A', 'B'], decidedAt: '' })).toBe('Split “A & B” into A and B')
  })
})
