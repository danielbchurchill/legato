// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const show = vi.hoisted(() => vi.fn())
vi.mock('../ui/toastContext', () => ({ useToast: () => ({ show, dismiss: () => undefined }) }))

import { LOOKUPS_WORTH_SAYING, lookupsNotice, useLookupsNotice } from './useLookupsNotice'

/* A scan's lookups go on for hours after its map is drawn, and nothing said
 * so. The first scan to finish with a long run of them ahead says it once. */

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let sockets: { onmessage: ((msg: { data: string }) => void) | null }[]
let left = 0
let root: Root | null = null

async function scanDone(payload: unknown) {
  await act(async () => {
    for (const socket of sockets) socket.onmessage?.({ data: JSON.stringify({ event: 'scan:done', payload }) })
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

beforeEach(() => {
  sockets = []
  show.mockClear()
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ left, done: 0 })),
  )
  vi.stubGlobal(
    'WebSocket',
    class {
      onmessage: ((msg: { data: string }) => void) | null = null
      constructor() {
        sockets.push(this)
      }
      close() {}
    },
  )
  function Harness() {
    useLookupsNotice()
    return null
  }
  act(() => {
    root = createRoot(document.createElement('div'))
    root.render(createElement(Harness))
  })
})

afterEach(() => {
  act(() => root?.unmount())
  root = null
  vi.unstubAllGlobals()
})

describe('the notice that lookups go on after a scan', () => {
  it('says how many are left, once, however many scans finish', async () => {
    left = 4449
    await scanDone({ jobId: 1, libraryRootId: 1 })
    expect(show).toHaveBeenCalledTimes(1)
    expect(show.mock.calls[0][0]).toMatchObject(lookupsNotice(4449))
    expect(lookupsNotice(4449).description).toContain('4,449 lookups to go')

    await scanDone({ jobId: 2, libraryRootId: 1 })
    expect(show).toHaveBeenCalledTimes(1)
  })

  it('says nothing for a handful, and still speaks up for a later scan that queues many', async () => {
    left = LOOKUPS_WORTH_SAYING - 1
    await scanDone({ jobId: 1, libraryRootId: 1 })
    expect(show).not.toHaveBeenCalled()

    left = 900
    await scanDone({ jobId: 2, libraryRootId: 1 })
    expect(show).toHaveBeenCalledTimes(1)
  })

  it('says nothing when a folder was removed, which ends on the same event with no scan', async () => {
    left = 4449
    await scanDone({ jobId: null, libraryRootId: 1 })
    expect(show).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  })
})
