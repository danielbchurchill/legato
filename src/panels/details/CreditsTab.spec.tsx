// @vitest-environment jsdom
//
// Legato v4 (#633): nobody in the credits gets an empty circle. The name
// leads every row, and a picture, when there is one, is 28px at the row's
// end, after the count. jsdom loads no images: a person's picture is
// answered by hand with a load, or a 404 with an error.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CreditsTab } from './CreditsTab'
import type { CreditedPerson } from '../nodeDetailsData'
import type { NodeDetail } from '../useNodeDetail'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const ALBUM: NodeDetail = {
  id: 1,
  type: 'release',
  title: 'Highway 61 Revisited',
  mbid: null,
  recording: null,
  files: [],
  edges: [],
  facts: [],
  article: null,
  description: null,
  playCount: null,
  is_favourite: false,
  releases: [],
}

const PEOPLE: CreditedPerson[] = [
  { id: 10, title: 'Bob Johnston', type: 'credit', role: 'producer', count: 22 },
  { id: 11, title: 'Bob Dylan', type: 'artist', role: 'performer', count: 61 },
]

const roots: Root[] = []

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }))
})

afterEach(() => {
  act(() => roots.splice(0).forEach((root) => root.unmount()))
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

function render() {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  roots.push(root)
  act(() => root.render(<CreditsTab node={ALBUM} people={PEOPLE} reload={() => {}} onFocusNode={() => {}} />))
  const row = (name: string) => [...container.querySelectorAll('button')].find((b) => b.textContent?.includes(name))!
  const picture = (name: string) => row(name).querySelector('img')!
  return { row, picture }
}

/** Round avatars a person would see in a row: none hidden while loading. */
const circles = (row: Element) => [...row.querySelectorAll('.rounded-full')].filter((el) => !el.closest('.hidden'))

describe('CreditsTab, people without images', () => {
  it('draws no circle for someone without a picture, before or after the 404', () => {
    const { row, picture } = render()
    expect(circles(row('Bob Johnston'))).toEqual([])
    expect(row('Bob Johnston').querySelector('[class*="node-credit"]')).toBeNull()
    act(() => picture('Bob Johnston').dispatchEvent(new Event('error')))
    expect(row('Bob Johnston').querySelector('.rounded-full')).toBeNull()
    expect(row('Bob Johnston').querySelector('img')).toBeNull()
  })

  it('leads with the name, and puts a picture after the count once it has loaded', () => {
    const { row, picture } = render()
    const bob = row('Bob Dylan')
    expect(bob.firstElementChild!.textContent).toContain('Bob Dylan')
    act(() => picture('Bob Dylan').dispatchEvent(new Event('load')))
    const [avatar] = circles(bob)
    expect(avatar).toBeDefined()
    expect(avatar.className).toContain('size-[28px]')
    const count = [...bob.querySelectorAll('.mono')].find((el) => el.textContent === '61 tracks')!
    expect(count.compareDocumentPosition(avatar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(bob.lastElementChild).toBe(avatar)
  })
})
