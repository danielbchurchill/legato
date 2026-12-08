// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

import { NodeByline } from './NodeByline'

const roots: Root[] = []

afterEach(() => {
  act(() => roots.splice(0).forEach((root) => root.unmount()))
  document.body.innerHTML = ''
})

function mount(element: ReturnType<typeof createElement>) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  roots.push(root)
  act(() => root.render(element))
  return container
}

const button = (root: ParentNode, name: string) =>
  [...root.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === name)

describe('a node byline (#451)', () => {
  it('reads "Artist · Album", each a link to its node', () => {
    const opened: number[] = []
    const container = mount(
      createElement(NodeByline, {
        artistName: 'Dylan Moss',
        artistId: 1,
        albumName: 'Dylan Moss Live',
        albumId: 2,
        onOpenNode: (id) => opened.push(id),
      }),
    )
    expect(container.textContent).toBe('Dylan Moss · Dylan Moss Live')
    act(() => button(container, 'Dylan Moss Live')!.click())
    act(() => button(container, 'Dylan Moss')!.click())
    expect(opened).toEqual([2, 1])
  })

  it('lets the album give way first, keeping the artist whole up to 70% of the line', () => {
    const container = mount(
      createElement(NodeByline, {
        artistName: 'The Quiet Engineers',
        artistId: 1,
        albumName: 'Signals',
        albumId: 2,
        onOpenNode: () => undefined,
      }),
    )
    const [artist, album] = container.querySelectorAll('button')
    expect(artist.className).toContain('shrink-0')
    expect(artist.className).toContain('max-w-[70%]')
    expect(album.className).not.toContain('shrink-0')
    expect(album.className).toContain('min-w-0')
  })

  it('reads the artist alone where there is no album', () => {
    const container = mount(createElement(NodeByline, { artistName: 'Dylan Moss', artistId: 1, onOpenNode: () => undefined }))
    expect(container.textContent).toBe('Dylan Moss')
    expect(container.querySelectorAll('button')).toHaveLength(1)
  })

  it('leaves a name with no node behind it as text', () => {
    const container = mount(
      createElement(NodeByline, {
        artistName: 'Dylan Moss',
        artistId: null,
        albumName: 'Dylan Moss Live',
        albumId: 2,
        onOpenNode: () => undefined,
      }),
    )
    expect(container.textContent).toBe('Dylan Moss · Dylan Moss Live')
    expect([...container.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Dylan Moss Live'])
  })

  it('draws nothing with neither', () => {
    const container = mount(createElement(NodeByline, { artistName: null, artistId: null, onOpenNode: () => undefined }))
    expect(container.innerHTML).toBe('')
  })

  it('takes taps across 44px in the sheet, truncating inside the button so the target survives', () => {
    const container = mount(
      createElement(NodeByline, {
        artistName: 'Dylan Moss',
        artistId: 1,
        albumName: 'Dylan Moss Live',
        albumId: 2,
        onOpenNode: () => undefined,
        sheet: true,
      }),
    )
    for (const link of container.querySelectorAll('button')) {
      expect(link.className).toContain('touch-target')
      expect(link.className).not.toContain('truncate')
      expect(link.className).not.toContain('hover:')
      expect(link.firstElementChild!.className).toContain('truncate')
    }
  })
})
