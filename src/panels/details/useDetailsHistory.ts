import { useCallback, useMemo, useReducer, useRef } from 'react'
import type { DetailsFocus, DetailsTabV4 } from '../../shell/panels'

/* The details panel's own history (Legato v4, #635): every node it has shown,
 * in order, with the tab each was on and how far down it was scrolled, so
 * back and forward land where you left. Up to 50 visits a session; the oldest
 * go first. A new visit clears whatever was forward of the one it leaves, as a
 * browser does.
 *
 * The playing track is a visit like any other, but it follows playback: its
 * entry says "the playing track", not which one, so going back to it shows
 * whatever is playing then. */

export const HISTORY_LIMIT = 50

export type Visit = {
  /** Tells visits apart, so the panel knows it arrived somewhere new even
   * when it's the same node again (back, then forward). */
  key: number
  focus: DetailsFocus
  /** The tab chosen there; null until one is, which means the node's first. */
  tab: DetailsTabV4 | null
  /** The body's scroll position when the visit was left. */
  scroll: number
}

export type HistoryState = { entries: Visit[]; index: number; nextKey: number }

export const EMPTY_HISTORY: HistoryState = { entries: [], index: -1, nextKey: 1 }

export type HistoryAction =
  /** `scroll` is where the visit being left was, or null to keep what it
   * last said (the panel was closed, so nothing scrolled). */
  | { type: 'visit'; focus: DetailsFocus; tab?: DetailsTabV4 | null; scroll: number | null }
  | { type: 'back'; scroll: number | null }
  | { type: 'forward'; scroll: number | null }
  | { type: 'tab'; tab: DetailsTabV4 }
  /** Nodes that are gone (deleted): their visits go with them. */
  | { type: 'forget'; ids: number[] }

export function sameFocus(a: DetailsFocus, b: DetailsFocus): boolean {
  return a.kind === 'playing' ? b.kind === 'playing' : b.kind === 'node' && a.id === b.id
}

function leaving(state: HistoryState, scroll: number | null): Visit[] {
  if (scroll == null || state.index < 0) return state.entries
  return state.entries.map((entry, i) => (i === state.index ? { ...entry, scroll } : entry))
}

export function historyReducer(state: HistoryState, action: HistoryAction): HistoryState {
  const current = state.index >= 0 ? state.entries[state.index] : null
  switch (action.type) {
    case 'visit': {
      // Somewhere it already is: no new entry, though a tab asked for is
      // taken.
      if (current && sameFocus(current.focus, action.focus)) {
        if (action.tab == null || action.tab === current.tab) return state
        return { ...state, entries: state.entries.map((e, i) => (i === state.index ? { ...e, tab: action.tab ?? null } : e)) }
      }
      const kept = leaving(state, action.scroll).slice(0, state.index + 1)
      const entries = [...kept, { key: state.nextKey, focus: action.focus, tab: action.tab ?? null, scroll: 0 }].slice(-HISTORY_LIMIT)
      return { entries, index: entries.length - 1, nextKey: state.nextKey + 1 }
    }
    case 'back':
      if (state.index <= 0) return state
      return { ...state, entries: leaving(state, action.scroll), index: state.index - 1 }
    case 'forward':
      if (state.index >= state.entries.length - 1) return state
      return { ...state, entries: leaving(state, action.scroll), index: state.index + 1 }
    case 'tab':
      if (!current || current.tab === action.tab) return state
      // A tab is a new place to read from the top.
      return { ...state, entries: state.entries.map((e, i) => (i === state.index ? { ...e, tab: action.tab, scroll: 0 } : e)) }
    case 'forget': {
      const gone = (v: Visit) => v.focus.kind === 'node' && action.ids.includes(v.focus.id)
      if (!state.entries.some(gone)) return state
      // What was showing becomes the nearest visit before it that's left, or
      // the first one after it when there's none before.
      const showing = state.entries.slice(0, state.index + 1).findLast((v) => !gone(v)) ?? state.entries.find((v) => !gone(v))
      // Two visits to one node, side by side once what was between them has
      // gone, are one.
      const entries: Visit[] = []
      let index = -1
      for (const v of state.entries) {
        if (gone(v)) continue
        const last = entries[entries.length - 1]
        if (!last || !sameFocus(last.focus, v.focus)) entries.push(v)
        if (v === showing) index = entries.length - 1
      }
      return { ...state, entries, index }
    }
  }
}

export type DetailsHistory = {
  current: Visit | null
  canBack: boolean
  canForward: boolean
  visit: (focus: DetailsFocus, tab?: DetailsTabV4 | null) => void
  back: () => void
  forward: () => void
  setTab: (tab: DetailsTabV4) => void
  forget: (ids: number[]) => void
  /** The panel sets this to read its body's scroll position, which each
   * step away saves into the visit it leaves. Null while nothing's drawn. */
  readScroll: { current: (() => number) | null }
}

export function useDetailsHistory(): DetailsHistory {
  const [state, dispatch] = useReducer(historyReducer, EMPTY_HISTORY)
  const readScroll = useRef<(() => number) | null>(null)

  const visit = useCallback(
    (focus: DetailsFocus, tab?: DetailsTabV4 | null) => dispatch({ type: 'visit', focus, tab, scroll: readScroll.current?.() ?? null }),
    [],
  )
  const back = useCallback(() => dispatch({ type: 'back', scroll: readScroll.current?.() ?? null }), [])
  const forward = useCallback(() => dispatch({ type: 'forward', scroll: readScroll.current?.() ?? null }), [])
  const setTab = useCallback((tab: DetailsTabV4) => dispatch({ type: 'tab', tab }), [])
  const forget = useCallback((ids: number[]) => dispatch({ type: 'forget', ids }), [])

  const current = state.index >= 0 ? (state.entries[state.index] ?? null) : null
  return useMemo(
    () => ({
      current,
      canBack: state.index > 0,
      canForward: state.index < state.entries.length - 1,
      visit,
      back,
      forward,
      setTab,
      forget,
      readScroll,
    }),
    [current, state.index, state.entries.length, visit, back, forward, setTab, forget],
  )
}
