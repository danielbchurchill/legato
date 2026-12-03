// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MapControls } from './MapControls'
import type { Settings } from '../hooks/useSettings'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const roots: Root[] = []

afterEach(() => {
  act(() => roots.splice(0).forEach((root) => root.unmount()))
  document.body.innerHTML = ''
})

function render(settings: Settings, hidden = false) {
  const updateSettings = vi.fn(async () => undefined)
  const onOpenSearch = vi.fn()
  const onOpenSettings = vi.fn()
  const onOpenMapOptions = vi.fn()
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  roots.push(root)
  act(() => root.render(createElement(MapControls, { settings, updateSettings, onOpenSearch, onOpenSettings, onOpenMapOptions, hidden })))
  const chip = (label: string) =>
    [...container.querySelectorAll<HTMLButtonElement>('[role="group"] button')].find((b) => b.textContent === label)!
  return { container, chip, updateSettings, onOpenSearch, onOpenSettings, onOpenMapOptions }
}

describe('MapControls', () => {
  it("shows the node types and roles the map shows, by the desktop's own settings and defaults", () => {
    const { container, chip } = render({})
    expect(chip('artists').getAttribute('aria-pressed')).toBe('true')
    expect(chip('albums').getAttribute('aria-pressed')).toBe('true')
    expect(chip('tracks').getAttribute('aria-pressed')).toBe('true')
    // #592: a chip per role, every one off on a new map, as on the desktop.
    const roles = ['producers', 'engineers', 'mixers', 'mastering', 'players', 'others']
    for (const role of roles) expect(chip(role).getAttribute('aria-pressed'), role).toBe('false')
    expect(render({ showMixers: 'true' }).chip('mixers').getAttribute('aria-pressed')).toBe('true')
    // One row: the kinds, a hairline, then the roles, all in the group that
    // scrolls sideways.
    const group = container.querySelector('[role="group"]')!
    expect([...group.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['artists', 'albums', 'tracks', ...roles])
    expect(group.children[3]!.tagName).toBe('SPAN')
    expect(group.className).toContain('overflow-x-auto')
  })

  it('toggles the same settings the map options do', () => {
    const { chip, updateSettings } = render({ showTracks: 'false', showProducers: 'true' })
    expect(chip('tracks').getAttribute('aria-pressed')).toBe('false')
    act(() => chip('tracks').click())
    act(() => chip('producers').click())
    act(() => chip('players').click())
    act(() => chip('artists').click())
    expect(updateSettings.mock.calls).toEqual([
      [{ showTracks: 'true' }],
      [{ showProducers: 'false' }],
      [{ showPlayers: 'true' }],
      [{ showArtists: 'false' }],
    ])
  })

  it('draws inactive types in ink-2 and active ones in ink', () => {
    const { chip } = render({ showReleases: 'false' })
    expect(chip('albums').className).toContain('text-[var(--color-ink-2)]')
    expect(chip('artists').className).toContain('text-[var(--color-ink)]')
  })

  it('opens search from the capsule and settings from the button beside it', () => {
    const { container, onOpenSearch, onOpenSettings } = render({})
    const capsule = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Search artists, albums, people')!
    act(() => capsule.click())
    act(() => container.querySelector<HTMLButtonElement>('button[aria-label="Settings"]')!.click())
    expect(onOpenSearch).toHaveBeenCalledOnce()
    expect(onOpenSettings).toHaveBeenCalledOnce()
  })

  // #467: the rest of the map options, in the sheet.
  it('opens the map options from the button leading the chips', () => {
    const { container, onOpenMapOptions } = render({})
    const button = container.querySelector<HTMLButtonElement>('button[aria-label="Map options"]')!
    // Beside the chips' row, not in it, so it stays put when they scroll.
    expect(button.closest('[role="group"]')).toBeNull()
    expect(button.nextElementSibling?.getAttribute('role')).toBe('group')
    act(() => button.click())
    expect(onOpenMapOptions).toHaveBeenCalledOnce()
  })

  it('takes itself out of reach while the sheet is large', () => {
    const { container } = render({}, true)
    expect(container.firstElementChild!.hasAttribute('inert')).toBe(true)
  })
})
