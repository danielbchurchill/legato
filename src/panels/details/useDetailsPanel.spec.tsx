// @vitest-environment jsdom
//
// Legato v4 (#635): what opens the details panel, and on what. The table
// under "What opens what" in the W02 brief, row by row, at the panel's
// state; App.details.spec.tsx drives the same through the app.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import { useDetailsPanel, type DetailsPanelState } from './useDetailsPanel'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
afterEach(() => {
  act(() => root?.unmount())
  root = null
})

function mount(initial: { playing: number | null; somethingPlaying?: boolean }) {
  const state = { current: null as unknown as DetailsPanelState }
  function Probe({ playing, somethingPlaying }: { playing: number | null; somethingPlaying: boolean }) {
    state.current = useDetailsPanel(playing, somethingPlaying)
    return null
  }
  root = createRoot(document.createElement('div'))
  const render = (props: { playing: number | null; somethingPlaying?: boolean }) =>
    act(() =>
      root!.render(createElement(Probe, { playing: props.playing, somethingPlaying: props.somethingPlaying ?? props.playing != null })),
    )
  render(initial)
  return { state, render }
}

describe('what opens the details panel', () => {
  it('opens on the playing track from the player, closes from there, and comes back to it from a node', () => {
    const { state } = mount({ playing: 7 })
    expect(state.current.open).toBe(false)
    act(() => state.current.togglePlaying())
    expect(state.current).toMatchObject({ open: true, focus: { kind: 'playing' }, shownId: 7, onPlaying: true })
    act(() => state.current.togglePlaying())
    expect(state.current.open).toBe(false)

    act(() => state.current.openNode(3))
    expect(state.current).toMatchObject({ open: true, focus: { kind: 'node', id: 3 }, onPlaying: false })
    act(() => state.current.togglePlaying())
    expect(state.current).toMatchObject({ open: true, focus: { kind: 'playing' }, shownId: 7 })
  })

  it('leaves a selection to the map while closed, and shows it while open', () => {
    const { state } = mount({ playing: null })
    act(() => state.current.follow(4))
    expect(state.current.open).toBe(false)
    expect(state.current.history.current).toBeNull()

    act(() => state.current.openNode(4))
    act(() => state.current.follow(9))
    expect(state.current).toMatchObject({ open: true, shownId: 9 })
    expect(state.current.history.canBack).toBe(true)
  })

  it('follows playback on the playing track, and stays pinned on a node', () => {
    const { state, render } = mount({ playing: 7 })
    act(() => state.current.togglePlaying())
    render({ playing: 8 })
    expect(state.current.shownId).toBe(8)

    act(() => state.current.openNode(3))
    render({ playing: 9 })
    expect(state.current.shownId).toBe(3)
  })

  it('goes back to the playing track from a link the panel followed', () => {
    const { state } = mount({ playing: 7 })
    act(() => state.current.togglePlaying())
    act(() => state.current.history.visit({ kind: 'node', id: 2 }))
    expect(state.current.shownId).toBe(2)
    act(() => state.current.history.back())
    expect(state.current).toMatchObject({ shownId: 7, onPlaying: true })
  })

  it('closes when Escape asks, keeping where it was for next time', () => {
    const { state } = mount({ playing: null })
    act(() => state.current.openNode(5))
    act(() => state.current.close())
    expect(state.current).toMatchObject({ open: false, shownId: null })
    act(() => state.current.openNode(5))
    expect(state.current.history.canBack).toBe(false)
  })

  it('has nothing to show on the playing track once nothing plays, and closes', () => {
    const { state, render } = mount({ playing: 7 })
    act(() => state.current.togglePlaying())
    // A moment between tracks isn't that: the player is still there.
    render({ playing: null, somethingPlaying: true })
    expect(state.current.open).toBe(true)
    render({ playing: null, somethingPlaying: false })
    expect(state.current.open).toBe(false)
  })

  it('stays on a pinned node when playback stops', () => {
    const { state, render } = mount({ playing: 7 })
    act(() => state.current.openNode(3))
    render({ playing: null, somethingPlaying: false })
    expect(state.current).toMatchObject({ open: true, shownId: 3 })
  })

  it('closes when the node it shows is deleted, and forgets it', () => {
    const { state } = mount({ playing: null })
    act(() => state.current.openNode(3))
    act(() => state.current.openNode(4))
    act(() => state.current.forget([4]))
    expect(state.current.open).toBe(false)
    act(() => state.current.openNode(6))
    act(() => state.current.history.back())
    expect(state.current.shownId).toBe(3)
  })
})
