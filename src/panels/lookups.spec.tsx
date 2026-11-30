// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { lookupsLine, useLookups, type Lookups } from './healthData'

/* Library health's status card said "Up to date" for the hours a new
 * library's lookups took. It reads the count now, and keeps reading it for
 * as long as there are lookups left. */

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let answer: Lookups = { left: 0, done: 0 }
let root: Root | null = null
const seen: { current: Lookups | null } = { current: null }
const statusFetches = () => vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith('/enrich/status')).length

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json(answer)),
  )
  vi.stubGlobal(
    'WebSocket',
    class {
      onmessage = null
      close() {}
    },
  )
})

afterEach(() => {
  act(() => root?.unmount())
  root = null
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function mount() {
  function Harness() {
    seen.current = useLookups()
    return null
  }
  await act(async () => {
    root = createRoot(document.createElement('div'))
    root.render(createElement(Harness))
    await vi.advanceTimersByTimeAsync(0)
  })
}

describe('the lookup count', () => {
  it('is read again every few seconds while lookups are left, and not once there are none', async () => {
    answer = { left: 3, done: 10 }
    await mount()
    expect(seen.current).toEqual({ left: 3, done: 10 })
    expect(statusFetches()).toBe(1)

    answer = { left: 0, done: 13 }
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000)
    })
    expect(seen.current).toEqual({ left: 0, done: 13 })
    expect(statusFetches()).toBe(2)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000)
    })
    expect(statusFetches()).toBe(2)
  })

  it("doesn't poll a library with nothing to look up", async () => {
    answer = { left: 0, done: 0 }
    await mount()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000)
    })
    expect(statusFetches()).toBe(1)
  })

  it('says how many are left, and one as one', () => {
    expect(lookupsLine(4449)).toBe('4,449 lookups to go. Credits, covers and band members fill in as they finish.')
    expect(lookupsLine(1)).toContain('1 lookup to go')
  })
})
