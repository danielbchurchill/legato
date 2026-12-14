// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MapMode } from '../shell/panels'
import { MapControls, MapToolColumn } from './MapControls'
import type { Settings } from '../hooks/useSettings'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const roots: Root[] = []

afterEach(() => {
  act(() => roots.splice(0).forEach((root) => root.unmount()))
  document.body.innerHTML = ''
})

function render(settings: Settings) {
  const updateSettings = vi.fn(async () => undefined)
  const onOpenYou = vi.fn()
  const onOpenMapOptions = vi.fn()
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  roots.push(root)
  act(() => root.render(createElement(MapControls, { settings, updateSettings, onOpenYou, onOpenMapOptions })))
  const chip = (label: string) =>
    [...container.querySelectorAll<HTMLButtonElement>('[role="group"] button')].find((b) => b.textContent === label)!
  return { container, chip, updateSettings, onOpenYou, onOpenMapOptions }
}

describe('MapControls', () => {
  it("shows the node types and roles the map shows, by the desktop's own settings and defaults", () => {
    const { container, chip } = render({})
    expect(chip('artists').getAttribute('aria-pressed')).toBe('true')
    expect(chip('albums').getAttribute('aria-pressed')).toBe('true')
    expect(chip('tracks').getAttribute('aria-pressed')).toBe('true')
    // #679: record labels, off on a new map, as on the desktop.
    expect(chip('labels').getAttribute('aria-pressed')).toBe('false')
    expect(render({ showLabels: 'true' }).chip('labels').getAttribute('aria-pressed')).toBe('true')
    // #592: a chip per role, every one off on a new map, as on the desktop.
    const roles = ['producers', 'engineers', 'mixers', 'mastering', 'players', 'others']
    for (const role of roles) expect(chip(role).getAttribute('aria-pressed'), role).toBe('false')
    expect(render({ showMixers: 'true' }).chip('mixers').getAttribute('aria-pressed')).toBe('true')
    // One row: the kinds, a hairline, then the roles, all in the group that
    // scrolls sideways.
    const group = container.querySelector('[role="group"]')!
    expect([...group.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['artists', 'albums', 'tracks', 'labels', ...roles])
    expect(group.children[4]!.tagName).toBe('SPAN')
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

  // Legato v4 (#643): one row, 12px under the top inset: map options, the
  // chips, and the avatar, which opens You. Search is a tab, and Settings
  // is in You.
  it('opens You from the avatar at the end of the row, with no search capsule or settings button', () => {
    const { container, onOpenYou } = render({})
    const row = container.firstElementChild as HTMLElement
    expect(row.className).toContain('top-[calc(env(safe-area-inset-top)+12px)]')
    const you = row.lastElementChild as HTMLButtonElement
    expect(you.getAttribute('aria-label')).toBe('You')
    expect(you.className).toContain('size-[44px]')
    act(() => you.click())
    expect(onOpenYou).toHaveBeenCalledOnce()
    expect(container.textContent).not.toContain('Search')
    expect(container.querySelector('button[aria-label="Settings"]')).toBeNull()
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

  it('makes the map options a 44px round button', () => {
    const { container } = render({})
    const button = container.querySelector<HTMLButtonElement>('button[aria-label="Map options"]')!
    expect(button.className).toContain('size-[44px]')
    expect(button.className).toContain('rounded-full')
  })
})

const OFF: MapMode = { follow: 'off', route: false, trail: null, selecting: false }

function renderColumn(mode: MapMode = OFF) {
  const onFit = vi.fn()
  const onModeChange = vi.fn()
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  roots.push(root)
  act(() => root.render(createElement(MapToolColumn, { onFit, dockTop: '158px', mode, onModeChange })))
  const column = container.querySelector<HTMLElement>('[role="toolbar"]')!
  const button = (label: string) => column.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
  return { column, button, onFit, onModeChange }
}

describe('MapToolColumn', () => {
  it('fits the map from a 52px glass column 12px in, 12px above the dock', () => {
    const { column, button, onFit } = renderColumn()
    expect(column.className).toContain('w-[52px]')
    expect(column.className).toContain('rounded-[18px]')
    expect(column.style.right).toBe('12px')
    expect(column.style.bottom).toBe('calc(170px)')
    const fit = button('Fit the map')
    expect([fit.style.width, fit.style.height]).toEqual(['44px', '44px'])
    act(() => fit.click())
    expect(onFit).toHaveBeenCalledOnce()
  })

  it('holds follow along, the route and the trail over a 28px hairline above fit, each 44px', () => {
    const { column } = renderColumn()
    const labels = [...column.children].map((el) => el.getAttribute('aria-label') ?? el.querySelector('button')?.getAttribute('aria-label') ?? el.className)
    expect(labels.slice(0, 3)).toEqual(['Follow along', 'Show the queue as a route', 'Show the listening trail'])
    expect(labels[3]).toContain('w-[28px]')
    expect(labels[4]).toBe('Fit the map')
    for (const b of column.querySelectorAll('button')) expect(b.style.width).toBe('44px')
  })

  it('draws each mode as the desktop toolbar does: plain off, ink on wash-2 on, the accent glyph while following', () => {
    const off = renderColumn()
    expect(off.button('Follow along').className).not.toContain('bg-[var(--color-wash-2)]')
    expect(off.button('Follow along').getAttribute('aria-pressed')).toBe('false')

    const following = renderColumn({ ...OFF, follow: 'following', route: true, trail: 'session' })
    const follow = following.button('Follow along')
    expect(follow.className).toContain('bg-[var(--color-wash-2)]')
    expect(follow.className).toContain('text-[var(--color-accent)]!')
    expect(follow.getAttribute('aria-pressed')).toBe('true')
    for (const label of ['Show the queue as a route', 'Show the listening trail']) {
      expect(following.button(label).className).toContain('bg-[var(--color-wash-2)] text-[var(--color-ink)]')
      expect(following.button(label).getAttribute('aria-pressed')).toBe('true')
    }

    // Paused: ink on wash-2, and the button says it resumes.
    const paused = renderColumn({ ...OFF, follow: 'paused' })
    const resume = paused.button('Resume follow along')
    expect(resume.className).toContain('bg-[var(--color-wash-2)] text-[var(--color-ink)]')
    expect(resume.className).not.toContain('color-accent')
    expect(resume.getAttribute('aria-pressed')).toBe('false')
  })

  it('resumes a paused follow along, stops a following one, and toggles the route and the trail', () => {
    const paused = renderColumn({ ...OFF, follow: 'paused' })
    act(() => paused.button('Resume follow along').click())
    expect(paused.onModeChange).toHaveBeenLastCalledWith({ ...OFF, follow: 'following' })

    const following = renderColumn({ ...OFF, follow: 'following' })
    act(() => following.button('Follow along').click())
    expect(following.onModeChange).toHaveBeenLastCalledWith({ ...OFF, follow: 'off' })
    act(() => following.button('Show the queue as a route').click())
    expect(following.onModeChange).toHaveBeenLastCalledWith({ ...OFF, follow: 'following', route: true })
    act(() => following.button('Show the listening trail').click())
    expect(following.onModeChange).toHaveBeenLastCalledWith({ ...OFF, follow: 'following', trail: 'session' })
  })
})
