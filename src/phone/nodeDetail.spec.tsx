// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { pushPhoneEntry, pushPhonePage, selectPhoneTab, usePhonePlace, type PhonePlace } from './navigation'
import { closePhoneNode, collapseProgress, holdPhoneNode, openPhoneNode, visitPhoneNodeInPlace } from './nodeDetail'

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

/* The next popstate, waited for in an act of its own once awaited. */
function popped(): PromiseLike<void> {
  const landed = new Promise<void>((resolve) => window.addEventListener('popstate', () => resolve(), { once: true }))
  return { then: (ok, fail) => act(async () => await landed).then(ok, fail) }
}

const stack = () => {
  const place = seen.at(-1)!
  return place.stacks[place.tab]
}

beforeEach(() => {
  history.replaceState(null, '')
  seen = []
})

afterEach(() => {
  act(() => roots.splice(0).forEach((root) => root.unmount()))
  document.body.innerHTML = ''
})

describe("opening a node's details on the phone", () => {
  it('pushes a page on the tab showing, so back returns there', () => {
    mount()
    act(() => selectPhoneTab('library'))
    act(() => openPhoneNode(4))
    expect(seen.at(-1)!.tab).toBe('library')
    expect(stack()).toEqual([{ kind: 'node', id: 4 }])
  })

  it('opens over another page, so back returns to it', () => {
    mount()
    act(() => pushPhonePage('insights'))
    act(() => openPhoneNode(4))
    expect(stack()).toEqual([
      { kind: 'page', page: 'insights' },
      { kind: 'node', id: 4 },
    ])
  })

  it("takes the place of a node's details on top, by default", () => {
    mount()
    act(() => selectPhoneTab('library'))
    act(() => openPhoneNode(4))
    const before = history.length
    act(() => openPhoneNode(5))
    expect(stack()).toEqual([{ kind: 'node', id: 5 }])
    expect(history.length).toBe(before)
  })

  it('pushes over the details showing for a link inside them', () => {
    mount()
    act(() => selectPhoneTab('library'))
    act(() => openPhoneNode(4))
    act(() => openPhoneNode(9, { push: true }))
    expect(stack()).toEqual([
      { kind: 'node', id: 4 },
      { kind: 'node', id: 9 },
    ])
  })

  it('goes back from a node, and says so', async () => {
    mount()
    act(() => selectPhoneTab('library'))
    act(() => openPhoneNode(4))
    act(() => openPhoneNode(9, { push: true }))
    const back = popped()
    let closed = false
    act(() => {
      closed = closePhoneNode()
    })
    await back
    expect(closed).toBe(true)
    expect(stack()).toEqual([{ kind: 'node', id: 4 }])
  })

  it("closes nothing when no node's details are on top", () => {
    mount()
    act(() => pushPhonePage('you'))
    const before = history.length
    expect(closePhoneNode()).toBe(false)
    expect(history.length).toBe(before)
  })
})

describe('a node on the map (#644)', () => {
  it("opens a tap's card over the map, and another tap replaces it", () => {
    mount()
    act(() => selectPhoneTab('map'))
    act(() => openPhoneNode(4))
    expect(stack()).toEqual([{ kind: 'card', id: 4 }])
    const before = history.length
    act(() => openPhoneNode(5))
    expect(stack()).toEqual([{ kind: 'card', id: 5 }])
    expect(history.length).toBe(before)
  })

  it("opens a hold's map actions where the card goes, and a tap afterwards the card", () => {
    mount()
    act(() => selectPhoneTab('map'))
    act(() => holdPhoneNode(4))
    expect(stack()).toEqual([{ kind: 'card', id: 4, tools: true }])
    act(() => openPhoneNode(6))
    expect(stack()).toEqual([{ kind: 'card', id: 6 }])
  })

  it('pushes the details from the card, and a hold anywhere but the map does nothing', () => {
    mount()
    act(() => selectPhoneTab('map'))
    act(() => openPhoneNode(4))
    act(() => openPhoneNode(4, { push: true }))
    expect(stack()).toEqual([
      { kind: 'card', id: 4 },
      { kind: 'node', id: 4 },
    ])
    act(() => holdPhoneNode(5))
    expect(stack()).toHaveLength(2)
  })

  it('closes the card on a tap on the empty map', async () => {
    mount()
    act(() => selectPhoneTab('map'))
    act(() => openPhoneNode(4))
    const back = popped()
    let closed = false
    act(() => {
      closed = closePhoneNode()
    })
    await back
    expect(closed).toBe(true)
    expect(stack()).toEqual([])
  })
})

describe('moving in place (#644)', () => {
  it('records a parent or a sibling as a visit drawn by the page under it', () => {
    mount()
    act(() => selectPhoneTab('library'))
    act(() => openPhoneNode(4))
    act(() => visitPhoneNodeInPlace(2))
    act(() => visitPhoneNodeInPlace(2))
    expect(stack()).toEqual([
      { kind: 'node', id: 4 },
      { kind: 'node', id: 2, inPlace: true },
    ])
  })

  it("moves the playing track's page in place too, and pushes a page from anywhere else", () => {
    mount()
    act(() => selectPhoneTab('search'))
    act(() => pushPhonePage('now-playing'))
    act(() => visitPhoneNodeInPlace(2))
    expect(stack().at(-1)).toEqual({ kind: 'node', id: 2, inPlace: true })
    act(() => selectPhoneTab('collections'))
    act(() => pushPhoneEntry({ kind: 'favourites' }))
    act(() => visitPhoneNodeInPlace(3))
    expect(stack().at(-1)).toEqual({ kind: 'node', id: 3 })
  })
})

describe("the playing page's header collapsing", () => {
  // The tabs stick 70px under the top bar once the page has scrolled 500px.
  const tabsTop = 570
  const strip = 70

  it('brings the strip in over its own height of scroll, ending as the tabs stick', () => {
    expect(collapseProgress(0, tabsTop, strip, false)).toBe(0)
    expect(collapseProgress(430, tabsTop, strip, false)).toBe(0)
    expect(collapseProgress(465, tabsTop, strip, false)).toBeCloseTo(0.5)
    expect(collapseProgress(500, tabsTop, strip, false)).toBe(1)
    expect(collapseProgress(900, tabsTop, strip, false)).toBe(1)
  })

  it('switches at a threshold under reduced motion, and back on the way up', () => {
    expect(collapseProgress(460, tabsTop, strip, true)).toBe(0)
    expect(collapseProgress(465, tabsTop, strip, true)).toBe(1)
    expect(collapseProgress(0, tabsTop, strip, true)).toBe(0)
  })
})
