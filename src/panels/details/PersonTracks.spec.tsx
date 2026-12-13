// @vitest-environment jsdom
//
// Legato v4 (#637): a person's tracks, works with and details. The role
// chips narrow the groups and their counts; a group shows five tracks
// until "all N"; a row says what they did on the track and plays
// everything listed; nobody without a picture gets an avatar element; and
// the phone's touch sizes.
import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { usePlayback } from '../../playback/usePlayback'
import { ToastProvider } from '../../ui/Toast'
import { PersonDetails } from './PersonDetails'
import { PersonTracks } from './PersonTracks'
import { PersonWorks } from './PersonWorks'
import {
  creditedSpan,
  everything,
  matchedLine,
  personKindLine,
  totalsLine,
  trackRoleLine,
  withLine,
  type PersonWorksData,
  type WorkTrack,
} from './personWorksData'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

type Playback = ReturnType<typeof usePlayback>

const track = (id: number, title: string, trackNo: number, roles: string[], roleDetail?: string): WorkTrack => ({
  id,
  title,
  trackNo,
  durationMs: 200_000 + id * 1000,
  roles,
  ...(roleDetail ? { roleDetail } : {}),
})

// Jeff Lynne, as the board draws him: producer on all of Full Moon Fever's
// first seven tracks, playing on three, and producer on Vol. 1's first.
const FMF = [
  track(101, 'Free Fallin’', 1, ['producer', 'player'], 'guitar, bass, keys'),
  track(102, 'I Won’t Back Down', 2, ['producer', 'player'], 'bass, keys'),
  track(103, 'Love Is a Long Road', 3, ['producer']),
  track(104, 'A Face in the Crowd', 4, ['producer', 'player'], 'guitar, keys'),
  track(105, 'Runnin’ Down a Dream', 5, ['producer']),
  track(106, 'Feel a Whole Lot Better', 6, ['producer']),
  track(107, 'Yer So Bad', 7, ['producer']),
]
const WORKS: PersonWorksData = {
  totals: { tracks: 9, albums: 2, artists: 2 },
  roles: [
    { role: 'producer', count: 8 },
    { role: 'player', count: 4 },
  ],
  albums: [
    {
      release: { id: 12, title: 'Full Moon Fever', year: 1989, artistId: 31, artistTitle: 'Tom Petty', coverHash: 'fmf' },
      tracks: FMF,
    },
    {
      release: { id: 13, title: 'Vol. 1', year: 1988, artistId: 32, artistTitle: 'The Traveling Wilburys', coverHash: null },
      tracks: [track(201, 'Handle with Care', 1, ['producer'])],
    },
  ],
  loose: [track(301, 'A Demo', 1, ['player'], 'drums')],
  with: [
    {
      id: 31,
      title: 'Tom Petty',
      type: 'artist',
      role: 'artist',
      roles: ['artist'],
      count: 7,
      hasImage: true,
      album: { id: 12, title: 'Full Moon Fever' },
      member: false,
    },
    {
      id: 41,
      title: 'Mike Campbell',
      type: 'credit',
      role: 'producer',
      roles: ['producer', 'player'],
      count: 6,
      hasImage: false,
      album: null,
      member: false,
    },
  ],
  hasImage: false,
  elsewhere: 9,
  sources: ['local', 'musicbrainz'],
  years: { from: 1988, to: 1989 },
}

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }))
})

let root: Root | null = null
afterEach(() => {
  act(() => root?.unmount())
  root = null
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

function fakePlayback(playing: number | null = null) {
  return {
    status: { playing: playing != null, positionMs: 0, currentRecordingNodeId: playing },
    queueBusy: false,
    playTracks: vi.fn(async () => undefined),
    queueTracks: vi.fn(async () => ({ placed: 'next', count: 1 })),
  } as unknown as Playback & { playTracks: ReturnType<typeof vi.fn> }
}

function render(node: ReactNode) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => root!.render(createElement(ToastProvider, null, node)))
  return container
}

const chips = (c: HTMLElement) => [...c.querySelectorAll<HTMLButtonElement>('[role="group"][aria-label="Roles"] button')]
const chip = (c: HTMLElement, label: string) => chips(c).find((b) => b.firstElementChild?.textContent === label)
const groups = (c: HTMLElement) =>
  [...c.querySelectorAll('section')].map((s) => ({
    label: s.getAttribute('aria-label'),
    rows: [...s.querySelectorAll('li')].map((li) => li.querySelector('button[title]')?.textContent ?? li.textContent),
    all: [...s.querySelectorAll('button')].find((b) => /^all \d+$/.test(b.textContent ?? ''))?.textContent ?? null,
  }))
const click = (el: Element | null | undefined) => {
  expect(el).toBeTruthy()
  act(() => (el as HTMLElement).click())
}

describe('the tracks tab', () => {
  it('shows "all" and a chip per role, with counts, and "all" pressed', () => {
    const c = render(createElement(PersonTracks, { works: WORKS, playback: fakePlayback(), onFocusNode: () => undefined }))
    expect(chips(c).map((b) => b.textContent)).toEqual(['all9', 'producer8', 'player4'])
    expect(chip(c, 'all')?.getAttribute('aria-pressed')).toBe('true')
  })

  it('groups by album, five tracks until "all N", then tracks on no album', () => {
    const c = render(createElement(PersonTracks, { works: WORKS, playback: fakePlayback(), onFocusNode: () => undefined }))
    expect(groups(c)).toEqual([
      { label: 'Full Moon Fever', rows: FMF.slice(0, 5).map((t) => t.title), all: 'all 7' },
      { label: 'Vol. 1', rows: ['Handle with Care'], all: null },
      { label: 'Not on an album', rows: ['A Demo'], all: null },
    ])
    click(groups(c) && [...c.querySelectorAll('button')].find((b) => b.textContent === 'all 7'))
    expect(groups(c)[0]).toEqual({ label: 'Full Moon Fever', rows: FMF.map((t) => t.title), all: null })
  })

  it('heads a group with its cover, its title as a link, and its artist and year', () => {
    const onFocusNode = vi.fn()
    const c = render(createElement(PersonTracks, { works: WORKS, playback: fakePlayback(), onFocusNode }))
    const head = c.querySelector('section')!
    expect(head.querySelector('img')?.getAttribute('src')).toContain('/nodes/12/cover')
    expect(head.textContent).toContain('Tom Petty · 1989')
    click([...head.querySelectorAll('button')].find((b) => b.textContent === 'Full Moon Fever'))
    expect(onFocusNode).toHaveBeenCalledWith(12)
  })

  it('narrows the groups and their counts to a role', () => {
    const c = render(createElement(PersonTracks, { works: WORKS, playback: fakePlayback(), onFocusNode: () => undefined }))
    click(chip(c, 'player'))
    expect(chip(c, 'player')?.getAttribute('aria-pressed')).toBe('true')
    expect(chip(c, 'all')?.getAttribute('aria-pressed')).toBe('false')
    expect(groups(c)).toEqual([
      { label: 'Full Moon Fever', rows: ['Free Fallin’', 'I Won’t Back Down', 'A Face in the Crowd'], all: null },
      { label: 'Not on an album', rows: ['A Demo'], all: null },
    ])
    click(chip(c, 'producer'))
    expect(groups(c).map((g) => [g.label, g.all])).toEqual([
      ['Full Moon Fever', 'all 7'],
      ['Vol. 1', null],
    ])
  })

  it('leaves the chips out for a person with one role', () => {
    const works = { ...WORKS, roles: [{ role: 'producer', count: 9 }] }
    const c = render(createElement(PersonTracks, { works, playback: fakePlayback(), onFocusNode: () => undefined }))
    expect(c.querySelector('[role="group"][aria-label="Roles"]')).toBeNull()
  })

  it('says what they did on each track, their parts standing for "player"', () => {
    const c = render(createElement(PersonTracks, { works: WORKS, playback: fakePlayback(), onFocusNode: () => undefined }))
    const first = c.querySelector('li')!
    expect(first.textContent).toContain('producer · guitar, bass, keys')
    expect(first.textContent).toContain('5:01')
  })

  it("plays everything listed from a row's number, under the chip that's on", () => {
    const playback = fakePlayback()
    const c = render(createElement(PersonTracks, { works: WORKS, playback, onFocusNode: () => undefined }))
    click(c.querySelector('button[aria-label="Play Love Is a Long Road"]'))
    const [list, index, source] = playback.playTracks.mock.calls[0]
    expect((list as { id: number }[]).map((t) => t.id)).toEqual([...FMF.map((t) => t.id), 201, 301])
    expect(index).toBe(2)
    expect(source).toBeNull()

    click(chip(c, 'player'))
    click(c.querySelector('button[aria-label="Play A Demo"]'))
    const [narrowedList, at] = playback.playTracks.mock.calls[1]
    expect((narrowedList as { id: number }[]).map((t) => t.id)).toEqual([101, 102, 104, 301])
    expect(at).toBe(3)
  })

  it('opens the track from its title, and marks the playing one', () => {
    const onFocusNode = vi.fn()
    const c = render(createElement(PersonTracks, { works: WORKS, playback: fakePlayback(102), onFocusNode }))
    click(c.querySelector('button[title="Love Is a Long Road"]'))
    expect(onFocusNode).toHaveBeenCalledWith(103)
    expect(c.querySelector('li[aria-current="true"]')?.textContent).toContain('I Won’t Back Down')
  })

  it("draws the phone's touch sizes with sheet set: 32px chips, 44px covers, 52px rows", () => {
    const c = render(createElement(PersonTracks, { works: WORKS, playback: fakePlayback(), onFocusNode: () => undefined, sheet: true }))
    expect(chips(c)[0].className).toContain('h-[32px]')
    expect(c.querySelector('section div.size-\\[44px\\]')).not.toBeNull()
    const row = c.querySelector('li')!
    expect(row.getAttribute('data-hold-track')).toBe('101')
    expect(row.getAttribute('data-hold-album')).toBe('12')
    expect(row.querySelector('button')!.className).toContain('min-h-[52px]')
  })

  it('says so when none of their tracks are in the library', () => {
    const works = { ...WORKS, totals: { tracks: 0, albums: 0, artists: 0 }, roles: [], albums: [], loose: [] }
    const c = render(createElement(PersonTracks, { works, playback: fakePlayback(), onFocusNode: () => undefined }))
    expect(c.textContent).toContain("None of the tracks they're credited on are in the library.")
  })
})

describe('the works with tab', () => {
  it('lists who they share tracks with and how, a picture only for someone who has one', () => {
    const onFocusNode = vi.fn()
    const c = render(createElement(PersonWorks, { works: WORKS, onFocusNode }))
    const rows = [...c.querySelectorAll('li')]
    expect(rows.map((r) => r.textContent)).toEqual([
      'Tom Pettyartist · on Full Moon Fever7 tracks',
      'Mike Campbellproducer, player · alongside6 tracks',
    ])
    expect(rows[0].querySelector('img')?.getAttribute('src')).toContain('/nodes/31/cover')
    // No avatar element at all for someone without a picture: nothing asks.
    expect(rows[1].querySelector('img, [aria-hidden].rounded-full')).toBeNull()
    click(rows[1].querySelector('button'))
    expect(onFocusNode).toHaveBeenCalledWith(41)
  })

  it('says so when nobody else is credited', () => {
    const c = render(createElement(PersonWorks, { works: { ...WORKS, with: [] }, onFocusNode: () => undefined }))
    expect(c.textContent).toBe('Nobody else is credited on their tracks.')
  })
})

describe('the details tab', () => {
  it('shows tracks, albums and artists, then roles, the years and how they were matched', () => {
    const c = render(createElement(PersonDetails, { works: WORKS }))
    expect([...c.querySelectorAll('dl')[0].children].map((tile) => tile.textContent)).toEqual(['9tracks', '2albums', '2artists'])
    expect([...c.querySelectorAll('dl')[1].children].map((row) => row.textContent)).toEqual([
      'rolesproducer · player',
      'credited1988 to 1989',
      'matchedtags and MusicBrainz · by name',
    ])
    expect(c.textContent).not.toContain('edit tags')
  })
})

describe('the words', () => {
  it('says their kind, totals and parts as the boards do', () => {
    // #668: their roles, or "credit" with none known, else what their own
    // lines say on a server from before /works.
    expect(personKindLine(WORKS)).toBe('producer · player')
    expect(personKindLine(null)).toBe('credit')
    expect(personKindLine(null, 'mixer')).toBe('mixer')
    expect(personKindLine({ ...WORKS, roles: [] }, 'engineer')).toBe('engineer')
    expect(totalsLine(WORKS.totals)).toBe('9 tracks · 2 albums · 2 artists')
    expect(totalsLine({ tracks: 1, albums: 0, artists: 1 })).toBe('1 track · 1 artist')
    expect(trackRoleLine(FMF[0])).toBe('producer · guitar, bass, keys')
    expect(trackRoleLine(track(1, 'x', 1, ['player']))).toBe('player')
    expect(withLine({ ...WORKS.with[0], member: true })).toBe('band · a member')
    expect(withLine({ ...WORKS.with[0], album: null })).toBe('artist')
    expect(creditedSpan({ from: 1989, to: 1989 })).toBe('1989')
    expect(creditedSpan(null)).toBeNull()
    expect(matchedLine(['musicbrainz'])).toBe('MusicBrainz · by name')
    expect(matchedLine([])).toBeNull()
  })

  it('plays everything album by album, then the loose tracks', () => {
    expect(everything(WORKS).map((t) => t.id)).toEqual([...FMF.map((t) => t.id), 201, 301])
    expect(everything(WORKS, 'player').map((t) => t.id)).toEqual([101, 102, 104, 301])
  })
})
