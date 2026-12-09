// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  closePhonePages,
  currentPhonePlace,
  forgetNoticeEntry,
  onNoticeEntry,
  pagesOf,
  popPhonePage,
  popPhonePageThen,
  pushNoticeEntry,
  pushPhoneEntry,
  pushPhonePage,
  replacePhoneEntry,
  selectPhoneTab,
  topPhoneEntry,
  usePhonePlace,
  type PhoneEntry,
  type PhonePlace,
} from './navigation'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const roots: Root[] = []
let seen: PhonePlace[] = []

function Probe() {
  seen.push(usePhonePlace())
  return null
}

function mount() {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  roots.push(root)
  act(() => root.render(createElement(Probe)))
}

/* jsdom fires popstate for history.back() and go() on a later task, as a
 * browser does. This listens for the next one now and waits for it once
 * awaited, inside an act of its own, so whatever starts the back can run in
 * an act of its own first. */
function popped(): PromiseLike<void> {
  const landed = new Promise<void>((resolve) => window.addEventListener('popstate', () => resolve(), { once: true }))
  return { then: (ok, fail) => act(async () => await landed).then(ok, fail) }
}

async function back() {
  const done = popped()
  history.back()
  await done
}

const now = () => seen.at(-1)!
const stack = (tab: PhonePlace['tab'] = now().tab) => now().stacks[tab]
const state = () => (history.state as { legatoPhone: PhonePlace }).legatoPhone
const page = (name: string): PhoneEntry => ({ kind: 'page', page: name as never })

beforeEach(() => {
  history.replaceState(null, '')
  seen = []
})

afterEach(async () => {
  act(() => roots.splice(0).forEach((root) => root.unmount()))
  document.body.innerHTML = ''
})

describe('phone navigation', () => {
  it('starts on the map with nothing pushed, and marks the entry it starts on', () => {
    mount()
    expect(now()).toEqual({ tab: 'map', stacks: { map: [], library: [], search: [], collections: [] } })
    expect(state()).toEqual(now())
  })

  it('pushes a page onto the tab showing, as a history entry carrying every stack', () => {
    mount()
    const before = history.length
    act(() => pushPhonePage('settings'))
    act(() => pushPhoneEntry({ kind: 'node', id: 4 }))
    expect(stack()).toEqual([page('settings'), { kind: 'node', id: 4 }])
    expect(history.length).toBe(before + 2)
    expect(state().stacks.map).toEqual([page('settings'), { kind: 'node', id: 4 }])
  })

  it("doesn't push what's already on top", () => {
    mount()
    const before = history.length
    act(() => pushPhonePage('settings'))
    act(() => pushPhonePage('settings'))
    act(() => pushPhoneEntry({ kind: 'playlist', playlistId: 3 }))
    act(() => pushPhoneEntry({ kind: 'playlist', playlistId: 3 }))
    expect(stack()).toEqual([page('settings'), { kind: 'playlist', playlistId: 3 }])
    expect(history.length).toBe(before + 2)
  })

  it('replaces the entry on top without a new history entry', () => {
    mount()
    act(() => pushPhoneEntry({ kind: 'node', id: 4 }))
    const before = history.length
    act(() => replacePhoneEntry({ kind: 'node', id: 5 }))
    expect(history.length).toBe(before)
    expect(stack()).toEqual([{ kind: 'node', id: 5 }])
  })

  it("keeps whatever else is in the history entry's state", () => {
    history.replaceState({ other: 1 }, '')
    mount()
    act(() => pushPhonePage('settings'))
    expect(history.state).toMatchObject({ other: 1, legatoPhone: { tab: 'map' } })
  })

  it("pops a page with the system's back, as Android's gesture, iOS's swipe and the browser's button do", async () => {
    mount()
    act(() => pushPhonePage('settings'))
    act(() => pushPhonePage('health'))
    await back()
    expect(stack()).toEqual([page('settings')])
  })

  it('pops a page with its own back, through the history', async () => {
    mount()
    act(() => pushPhonePage('you'))
    const done = popped()
    popPhonePage()
    await done
    expect(stack()).toEqual([])
  })

  it('closes a page, then goes on once the back has landed: a node opened from Now playing', async () => {
    mount()
    act(() => pushPhonePage('now-playing'))
    const done = popped()
    let stackThen: unknown = null
    popPhonePageThen(() => {
      stackThen = state().stacks.map
      pushPhoneEntry({ kind: 'node', id: 7 })
    })
    // Nothing happens until the back is answered.
    expect(topPhoneEntry()).toEqual(page('now-playing'))
    await done
    expect(stackThen).toEqual([])
    expect(stack()).toEqual([{ kind: 'node', id: 7 }])
    // The node took the closed page's place: back from it is the map.
    await back()
    expect(stack()).toEqual([])
  })

  it('goes on at once with no page to close', () => {
    mount()
    let ran = false
    popPhonePageThen(() => (ran = true))
    expect(ran).toBe(true)
  })

  it("does nothing at a tab's root, rather than leaving the app", () => {
    mount()
    const before = history.length
    popPhonePage()
    closePhonePages()
    expect(history.length).toBe(before)
    expect(stack()).toEqual([])
  })

  it('closes every page on the tab at once', async () => {
    mount()
    act(() => pushPhonePage('settings'))
    act(() => pushPhonePage('health'))
    act(() => pushPhonePage('worklist:missing'))
    const done = popped()
    closePhonePages()
    await done
    expect(stack()).toEqual([])
  })

  it("reads the stacks already in the history, as after a reload, dropping anything it doesn't know", () => {
    history.replaceState(
      {
        legatoPhone: {
          tab: 'library',
          stacks: {
            library: [
              { kind: 'node', id: 4 },
              { kind: 'node', id: 'x' },
              page('worklist:nonsense'),
              page('worklist:duplicates'),
              // v2's up next page, retired with #644.
              page('up-next'),
              'nonsense',
            ],
            collections: [{ kind: 'playlist', playlistId: 2 }],
            map: [{ kind: 'card', id: 9, tools: true }],
          },
        },
      },
      '',
    )
    mount()
    expect(now().tab).toBe('library')
    expect(stack()).toEqual([{ kind: 'node', id: 4 }, page('worklist:duplicates')])
    expect(stack('collections')).toEqual([{ kind: 'playlist', playlistId: 2 }])
    expect(stack('map')).toEqual([{ kind: 'card', id: 9, tools: true }])
  })
})

describe('the pages a stack draws (#644)', () => {
  it('draws each visit made in place in the page under it', () => {
    const stack: PhoneEntry[] = [
      page('you'),
      { kind: 'node', id: 4 },
      { kind: 'node', id: 2, inPlace: true },
      { kind: 'node', id: 1, inPlace: true },
      { kind: 'node', id: 7 },
      page('now-playing'),
      { kind: 'node', id: 2, inPlace: true },
    ]
    expect(pagesOf(stack)).toEqual([
      { base: 0, top: 0 },
      { base: 1, top: 3 },
      { base: 4, top: 4 },
      { base: 5, top: 6 },
    ])
  })

  it('gives an in-place visit over anything but a node or the playing page a page of its own', () => {
    expect(pagesOf([page('history'), { kind: 'node', id: 2, inPlace: true }])).toEqual([
      { base: 0, top: 0 },
      { base: 1, top: 1 },
    ])
  })
})

describe('the tabs', () => {
  it('switches with no history entry of its own, rewriting the root entry', () => {
    mount()
    const before = history.length
    act(() => selectPhoneTab('library'))
    expect(now().tab).toBe('library')
    expect(history.length).toBe(before)
    expect(state().tab).toBe('library')
  })

  it('keeps each tab its own stack, and back walks the tab showing', async () => {
    mount()
    act(() => selectPhoneTab('library'))
    act(() => pushPhoneEntry({ kind: 'node', id: 4 }))
    act(() => pushPhoneEntry({ kind: 'node', id: 5 }))

    // To search: back to the root entry, which becomes search's.
    const done = popped()
    act(() => selectPhoneTab('search'))
    expect(now().tab).toBe('search')
    await done
    expect(state()).toMatchObject({
      tab: 'search',
      stacks: {
        library: [
          { kind: 'node', id: 4 },
          { kind: 'node', id: 5 },
        ],
        search: [],
      },
    })
    act(() => pushPhoneEntry({ kind: 'node', id: 9 }))

    // Back pops search's own page, and leaves the library's alone.
    await back()
    expect(stack('search')).toEqual([])
    expect(stack('library')).toEqual([
      { kind: 'node', id: 4 },
      { kind: 'node', id: 5 },
    ])

    // Back to the library: its pages come back into the history, so back
    // walks them one by one.
    act(() => selectPhoneTab('library'))
    expect(state().stacks.library).toEqual([
      { kind: 'node', id: 4 },
      { kind: 'node', id: 5 },
    ])
    await back()
    expect(now()).toMatchObject({ tab: 'library', stacks: { library: [{ kind: 'node', id: 4 }] } })
    await back()
    expect(stack('library')).toEqual([])
    expect(now().tab).toBe('library')

    // The library's root is the root entry, still the library's.
    expect(history.state).toMatchObject({ legatoPhone: { tab: 'library', stacks: { library: [] } } })
  })

  it("never closes something on a tab out of sight: back from search doesn't touch the library's page", async () => {
    mount()
    act(() => selectPhoneTab('library'))
    act(() => pushPhonePage('you'))
    const done = popped()
    act(() => selectPhoneTab('search'))
    await done
    // The search tab's root is the entry the history is on.
    expect(state().stacks.search).toEqual([])
    expect(stack('library')).toEqual([page('you')])
  })

  it("shows a tab's root with clear, as Show on the map does, leaving other tabs' pages", async () => {
    mount()
    act(() => pushPhoneEntry({ kind: 'node', id: 3 }))
    const toLibrary = popped()
    act(() => selectPhoneTab('library'))
    await toLibrary
    act(() => pushPhoneEntry({ kind: 'node', id: 4 }))
    const toMap = popped()
    act(() => selectPhoneTab('map', { clear: true }))
    expect(now()).toMatchObject({ tab: 'map', stacks: { map: [], library: [{ kind: 'node', id: 4 }] } })
    await toMap
    expect(state()).toMatchObject({ tab: 'map', stacks: { map: [] } })
  })

  it('clears the tab showing too, back to its root', async () => {
    mount()
    act(() => pushPhoneEntry({ kind: 'node', id: 3 }))
    act(() => pushPhoneEntry({ kind: 'map-options' }))
    const done = popped()
    act(() => selectPhoneTab('map', { clear: true }))
    await done
    expect(stack('map')).toEqual([])
    expect(state().stacks.map).toEqual([])
  })

  it('writes what was pushed during a switch once the switch lands', async () => {
    mount()
    act(() => selectPhoneTab('library'))
    act(() => pushPhoneEntry({ kind: 'node', id: 4 }))
    const done = popped()
    act(() => selectPhoneTab('collections'))
    act(() => pushPhoneEntry({ kind: 'favourites' }))
    expect(stack('collections')).toEqual([{ kind: 'favourites' }])
    await done
    expect(state()).toMatchObject({ tab: 'collections', stacks: { collections: [{ kind: 'favourites' }] } })
    await back()
    expect(stack('collections')).toEqual([])
    expect(currentPhonePlace().tab).toBe('collections')
  })
})

// #412: the away-from-home notice's own history entry.
describe("the notice's entry", () => {
  it('is the current entry again, marked, and nothing pushed after it is marked', () => {
    mount()
    act(() => pushPhonePage('settings'))
    pushNoticeEntry()
    expect(onNoticeEntry()).toBe(true)
    expect(state().stacks.map).toEqual([page('settings')])
    // Pushed before the notice's back was answered: not the notice's.
    act(() => pushPhonePage('health'))
    expect(onNoticeEntry()).toBe(false)
    expect(state().stacks.map).toEqual([page('settings'), page('health')])
  })

  it('is forgotten after a reload rather than reopening the notice', () => {
    history.replaceState({ legatoPhone: { tab: 'map', stacks: {} }, legatoAwayNotice: true }, '')
    forgetNoticeEntry()
    expect(onNoticeEntry()).toBe(false)
    expect(history.state).toEqual({ legatoPhone: { tab: 'map', stacks: {} } })
  })
})
