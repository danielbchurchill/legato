// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, describe, expect, it } from 'vitest'
import { addRecentSearch, clearRecentSearches, readRecentSearches, useRecentSearches } from './recents'
import type { Item } from './searchData'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const artist = (id: number, title: string): Item => ({ key: `n${id}`, kind: 'artist', id, title })

beforeEach(() => localStorage.clear())

describe('recent searches', () => {
  it('starts empty', () => {
    expect(readRecentSearches()).toEqual([])
  })

  it('keeps the newest first, each once', () => {
    addRecentSearch(artist(1, 'Tom Petty'))
    addRecentSearch(artist(2, 'Bob Dylan'))
    addRecentSearch(artist(1, 'Tom Petty'))
    expect(readRecentSearches().map((r) => r.title)).toEqual(['Tom Petty', 'Bob Dylan'])
  })

  it('keeps five', () => {
    for (let id = 1; id <= 7; id++) addRecentSearch(artist(id, `Artist ${id}`))
    expect(readRecentSearches().map((r) => r.id)).toEqual([7, 6, 5, 4, 3])
  })

  it('keeps a playlist apart from a node with the same id', () => {
    addRecentSearch(artist(3, 'Tom Petty'))
    addRecentSearch({ key: 'p3', kind: 'playlist', id: 3, title: 'Sunday' })
    expect(readRecentSearches().map((r) => r.key)).toEqual(['p3', 'n3'])
  })

  it('keeps only what a row needs', () => {
    addRecentSearch({ ...artist(1, 'Tom Petty'), extra: 'x' } as Item)
    expect(readRecentSearches()).toEqual([artist(1, 'Tom Petty')])
  })

  it('clears', () => {
    addRecentSearch(artist(1, 'Tom Petty'))
    clearRecentSearches()
    expect(readRecentSearches()).toEqual([])
    expect(localStorage.getItem('legato:recent-searches')).toBeNull()
  })

  it('reads a damaged store as nothing, and drops a damaged entry', () => {
    localStorage.setItem('legato:recent-searches', 'not json')
    expect(readRecentSearches()).toEqual([])
    localStorage.setItem('legato:recent-searches', JSON.stringify([{ key: 'n1', kind: 'album', id: 1, title: 'x' }, artist(2, 'Ok')]))
    expect(readRecentSearches()).toEqual([artist(2, 'Ok')])
  })

  it('gives the same list until it changes', () => {
    addRecentSearch(artist(1, 'Tom Petty'))
    expect(readRecentSearches()).toBe(readRecentSearches())
  })

  it('updates whoever is showing them', () => {
    const seen: string[][] = []
    function Probe() {
      seen.push(useRecentSearches().map((r) => r.title))
      return null
    }
    const root = createRoot(document.createElement('div'))
    act(() => root.render(createElement(Probe)))
    act(() => addRecentSearch(artist(1, 'Tom Petty')))
    expect(seen.at(-1)).toEqual(['Tom Petty'])
    act(() => root.unmount())
  })
})
