// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { pushPhonePage, selectPhoneTab, usePhonePlace, type PhonePlace } from './navigation'
import { closePhoneNode, openPhoneNode } from './nodeDetail'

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
    act(() => openPhoneNode(4))
    const before = history.length
    act(() => openPhoneNode(5))
    expect(stack()).toEqual([{ kind: 'node', id: 5 }])
    expect(history.length).toBe(before)
  })

  it('pushes over the details showing for a link inside them', () => {
    mount()
    act(() => openPhoneNode(4))
    act(() => openPhoneNode(9, { push: true }))
    expect(stack()).toEqual([
      { kind: 'node', id: 4 },
      { kind: 'node', id: 9 },
    ])
  })

  it('goes back from a node, and says so', async () => {
    mount()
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
