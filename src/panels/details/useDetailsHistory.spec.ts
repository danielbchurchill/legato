// Legato v4 (#635): the details panel's own history. Visits, back and
// forward, the 50-visit cap, and each visit's tab and scroll.
import { describe, expect, it } from 'vitest'
import type { DetailsFocus, DetailsTabV4 } from '../../shell/panels'
import { EMPTY_HISTORY, HISTORY_LIMIT, historyReducer, type HistoryAction, type HistoryState } from './useDetailsHistory'

const node = (id: number): DetailsFocus => ({ kind: 'node', id })
const PLAYING: DetailsFocus = { kind: 'playing' }

function run(...actions: HistoryAction[]): HistoryState {
  return actions.reduce(historyReducer, EMPTY_HISTORY)
}
const visit = (focus: DetailsFocus, scroll: number | null = 0, tab?: DetailsTabV4): HistoryAction => ({ type: 'visit', focus, scroll, tab })
const current = (state: HistoryState) => state.entries[state.index]

describe('the details panel history', () => {
  it('pushes each visit and steps back and forward through them', () => {
    let state = run(visit(PLAYING), visit(node(1)), visit(node(2)))
    expect(state.entries.map((e) => e.focus)).toEqual([PLAYING, node(1), node(2)])
    expect(state.index).toBe(2)
    state = historyReducer(state, { type: 'back', scroll: 0 })
    expect(current(state).focus).toEqual(node(1))
    state = historyReducer(state, { type: 'back', scroll: 0 })
    expect(current(state).focus).toEqual(PLAYING)
    // Nothing before the first.
    expect(historyReducer(state, { type: 'back', scroll: 0 })).toBe(state)
    state = historyReducer(state, { type: 'forward', scroll: 0 })
    state = historyReducer(state, { type: 'forward', scroll: 0 })
    expect(current(state).focus).toEqual(node(2))
    // Nothing after the last.
    expect(historyReducer(state, { type: 'forward', scroll: 0 })).toBe(state)
  })

  it('clears what was forward when a new visit is made from back there', () => {
    let state = run(visit(node(1)), visit(node(2)), visit(node(3)))
    state = historyReducer(state, { type: 'back', scroll: 0 })
    state = historyReducer(state, { type: 'back', scroll: 0 })
    state = historyReducer(state, visit(node(4)))
    expect(state.entries.map((e) => e.focus)).toEqual([node(1), node(4)])
    expect(state.index).toBe(1)
  })

  it('keeps 50 visits, dropping the oldest', () => {
    const actions = Array.from({ length: HISTORY_LIMIT + 10 }, (_, i) => visit(node(i + 1)))
    const state = run(...actions)
    expect(HISTORY_LIMIT).toBe(50)
    expect(state.entries).toHaveLength(50)
    expect(state.entries[0].focus).toEqual(node(11))
    expect(current(state).focus).toEqual(node(60))
  })

  it("restores each visit's tab and scroll on the way back and forward", () => {
    let state = run(visit(node(1)))
    state = historyReducer(state, { type: 'tab', tab: 'tracks' })
    // Leaving the album 240px down its tracklist, for one of its tracks.
    state = historyReducer(state, visit(node(5), 240))
    state = historyReducer(state, { type: 'tab', tab: 'details' })
    state = historyReducer(state, { type: 'back', scroll: 80 })
    expect(current(state)).toMatchObject({ focus: node(1), tab: 'tracks', scroll: 240 })
    state = historyReducer(state, { type: 'forward', scroll: 240 })
    expect(current(state)).toMatchObject({ focus: node(5), tab: 'details', scroll: 80 })
  })

  it('starts a new tab from the top', () => {
    let state = run(visit(node(1)), visit(node(2), 0), { type: 'back', scroll: 0 })
    state = historyReducer(state, { type: 'forward', scroll: 0 })
    state = historyReducer(state, { type: 'back', scroll: 300 })
    expect(state.entries[1].scroll).toBe(300)
    state = historyReducer(state, { type: 'forward', scroll: 0 })
    state = historyReducer(state, { type: 'tab', tab: 'credits' })
    expect(current(state)).toMatchObject({ tab: 'credits', scroll: 0 })
  })

  it('keeps what it said about scroll when nothing scrolled (the panel was closed)', () => {
    let state = run(visit(node(1)), visit(node(2), 120), { type: 'back', scroll: 64 })
    expect(state.entries[1].scroll).toBe(64)
    // Leaving node 1 for node 2 at 120px down said where node 1 was.
    state = historyReducer(state, visit(node(3), null))
    expect(state.entries[0].scroll).toBe(120)
    state = historyReducer(state, { type: 'back', scroll: null })
    expect(current(state)).toMatchObject({ focus: node(1), scroll: 120 })
  })

  it('makes no new visit for where it already is, though it takes a tab asked for', () => {
    let state = run(visit(PLAYING), visit(PLAYING))
    expect(state.entries).toHaveLength(1)
    state = historyReducer(state, visit(node(4)))
    state = historyReducer(state, { type: 'visit', focus: node(4), tab: 'credits', scroll: 0 })
    expect(state.entries).toHaveLength(2)
    expect(current(state).tab).toBe('credits')
  })

  it('tells visits apart, so the same node twice is two places', () => {
    const state = run(visit(node(1)), visit(node(2)), visit(node(1)))
    expect(new Set(state.entries.map((e) => e.key)).size).toBe(3)
  })

  it('forgets deleted nodes, keeping the nearest visit before them on screen', () => {
    let state = run(visit(node(1)), visit(node(2)), visit(node(1)), visit(node(3)))
    state = historyReducer(state, { type: 'forget', ids: [3] })
    expect(current(state).focus).toEqual(node(1))
    state = historyReducer(state, { type: 'forget', ids: [2] })
    // The two visits to node 1 are side by side now, and one.
    expect(state.entries.map((e) => e.focus)).toEqual([node(1)])
    expect(state.index).toBe(0)
    expect(historyReducer(state, { type: 'forget', ids: [1] })).toMatchObject({ entries: [], index: -1 })
  })
})
