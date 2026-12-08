// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computeShellLayout } from './layout'
import {
  PANEL_WIDTHS_KEY,
  clampPanelWidth,
  panelWidthsSnapshot,
  readPanelWidths,
  reloadPanelWidths,
  resetPanelWidths,
  resizedWidths,
  setPanelWidths,
  useAfterPanelResize,
  usePanelWidths,
  writePanelWidths,
} from './panelWidths'

// So act() flushes effects without warning.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function memoryStorage(initial?: string): Storage & { writes: number } {
  const data = new Map<string, string>()
  if (initial != null) data.set(PANEL_WIDTHS_KEY, initial)
  const storage = {
    writes: 0,
    get length() {
      return data.size
    },
    clear: () => data.clear(),
    getItem: (key: string) => data.get(key) ?? null,
    key: (i: number) => [...data.keys()][i] ?? null,
    removeItem: (key: string) => {
      storage.writes++
      data.delete(key)
    },
    setItem: (key: string, value: string) => {
      storage.writes++
      data.set(key, value)
    },
  }
  return storage
}

describe('readPanelWidths', () => {
  it('is the defaults with nothing stored', () => {
    expect(readPanelWidths(memoryStorage())).toEqual({ left: 320, right: 360 })
    expect(readPanelWidths(null)).toEqual({ left: 320, right: 360 })
  })

  it('reads what was stored', () => {
    expect(readPanelWidths(memoryStorage('{"left":392,"right":440}'))).toEqual({ left: 392, right: 440 })
  })

  it('clamps each width to its limits, in whole pixels', () => {
    expect(readPanelWidths(memoryStorage('{"left":100,"right":9000}'))).toEqual({ left: 280, right: 560 })
    expect(readPanelWidths(memoryStorage('{"left":391.6,"right":-4}'))).toEqual({ left: 392, right: 320 })
  })

  it('ignores junk, wholly or a side at a time', () => {
    for (const junk of ['', 'not json', '[392, 360]', 'null', '392', '"wide"', '{"left":"392"}']) {
      expect(readPanelWidths(memoryStorage(junk)), junk).toEqual({ left: 320, right: 360 })
    }
    expect(readPanelWidths(memoryStorage('{"left":400,"right":null}'))).toEqual({ left: 400, right: 360 })
    expect(readPanelWidths(memoryStorage('{"left":"x","right":500,"extra":1}'))).toEqual({ left: 320, right: 500 })
    expect(clampPanelWidth('left', Number.NaN)).toBe(320)
    expect(clampPanelWidth('right', Infinity)).toBe(360)
  })

  it('treats storage that refuses to be read as none', () => {
    const storage = memoryStorage()
    storage.getItem = () => {
      throw new Error('SecurityError')
    }
    expect(readPanelWidths(storage)).toEqual({ left: 320, right: 360 })
  })
})

describe('writePanelWidths', () => {
  it('writes only on change', () => {
    const storage = memoryStorage()
    expect(writePanelWidths({ left: 392, right: 360 }, storage)).toBe(true)
    expect(storage.getItem(PANEL_WIDTHS_KEY)).toBe('{"left":392,"right":360}')
    expect(writePanelWidths({ left: 392, right: 360 }, storage)).toBe(false)
    expect(storage.writes).toBe(1)
  })

  it('stores the defaults as nothing, and never writes them for someone who never dragged', () => {
    const storage = memoryStorage()
    expect(writePanelWidths({ left: 320, right: 360 }, storage)).toBe(false)
    expect(storage.writes).toBe(0)
    writePanelWidths({ left: 400, right: 360 }, storage)
    expect(writePanelWidths({ left: 320, right: 360 }, storage)).toBe(true)
    expect(storage.getItem(PANEL_WIDTHS_KEY)).toBeNull()
  })

  it('survives storage that refuses a write', () => {
    const storage = memoryStorage()
    storage.setItem = () => {
      throw new Error('QuotaExceededError')
    }
    expect(writePanelWidths({ left: 400, right: 360 }, storage)).toBe(false)
  })
})

// The coordinator's rule for #634, in DESIGN.md's Panels: a drag or a key
// on one panel stores the other at the width it's drawn at.
describe('resizedWidths', () => {
  const both = { leftOpen: true, rightOpen: true }

  it('sets the panel dragged and leaves the other alone when it draws at its stored width', () => {
    const stored = { left: 320, right: 400 }
    const layout = computeShellLayout(1440, 900, { ...both, panelWidths: stored })
    expect(resizedWidths('left', 392, stored, layout)).toEqual({ left: 392, right: 400 })
  })

  it('stores the other panel at the width a narrow window draws it at', () => {
    // 1300 wide: the details panel, the wider, gives way to 384.
    const stored = { left: 400, right: 500 }
    const layout = computeShellLayout(1300, 900, { ...both, panelWidths: stored })
    expect(layout.rightPanelWidth).toBe(384)
    const next = resizedWidths('left', 380, stored, layout)
    expect(next).toEqual({ left: 380, right: 384 })
    // So the room the drag freed stays with the stage, and dragging back
    // gets the left panel back to where it was.
    const after = computeShellLayout(1300, 900, { ...both, panelWidths: next })
    expect(after.rightPanelWidth).toBe(384)
    expect(resizedWidths('left', 400, next, after)).toEqual({ left: 400, right: 384 })
    expect(computeShellLayout(1300, 900, { ...both, panelWidths: { left: 400, right: 384 } }).leftPanelWidth).toBe(400)
  })

  it('leaves a closed panel its stored width', () => {
    const stored = { left: 480, right: 360 }
    const layout = computeShellLayout(1280, 900, { leftOpen: false, rightOpen: true, panelWidths: stored })
    expect(layout.leftPanelWidth).toBe(404)
    expect(resizedWidths('right', 400, stored, layout)).toEqual({ left: 480, right: 400 })
  })
})

describe('the store', () => {
  let storage: ReturnType<typeof memoryStorage>
  let root: Root | null = null
  let host: HTMLDivElement

  beforeEach(() => {
    storage = memoryStorage()
    vi.stubGlobal('localStorage', storage)
    reloadPanelWidths(storage)
    host = document.createElement('div')
    document.body.appendChild(host)
  })

  afterEach(() => {
    act(() => root?.unmount())
    root = null
    host.remove()
    vi.unstubAllGlobals()
  })

  it('follows a drag without storing it, and stores it once when it lets go', () => {
    setPanelWidths({ left: 330, right: 360 }, { live: true })
    setPanelWidths({ left: 360, right: 360 }, { live: true })
    expect(panelWidthsSnapshot()).toEqual({ left: 360, right: 360 })
    expect(storage.writes).toBe(0)
    setPanelWidths({ left: 392, right: 360 })
    expect(storage.writes).toBe(1)
    expect(readPanelWidths(storage)).toEqual({ left: 392, right: 360 })
  })

  it('resets to the defaults and stores nothing', () => {
    setPanelWidths({ left: 392, right: 440 })
    resetPanelWidths()
    expect(panelWidthsSnapshot()).toEqual({ left: 320, right: 360 })
    expect(storage.getItem(PANEL_WIDTHS_KEY)).toBeNull()
  })

  it('takes another tab’s change from the storage event', () => {
    const seen: number[] = []
    function Probe() {
      seen.push(usePanelWidths().left)
      return null
    }
    root = createRoot(host)
    act(() => root!.render(createElement(Probe)))
    storage.setItem(PANEL_WIDTHS_KEY, '{"left":444,"right":360}')
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: PANEL_WIDTHS_KEY }))
    })
    expect(seen.at(-1)).toBe(444)
  })

  it('tells what waits on a resize once it is kept, not while a drag goes on, and not for no change', () => {
    const resized = vi.fn()
    function Probe() {
      useAfterPanelResize(resized)
      return null
    }
    root = createRoot(host)
    act(() => root!.render(createElement(Probe)))
    expect(resized).not.toHaveBeenCalled()
    act(() => setPanelWidths({ left: 340, right: 360 }, { live: true }))
    act(() => setPanelWidths({ left: 360, right: 360 }, { live: true }))
    expect(resized).not.toHaveBeenCalled()
    act(() => setPanelWidths({ left: 360, right: 360 }))
    expect(resized).toHaveBeenCalledTimes(1)
    // A key at the limit, or a drag that came back where it started.
    act(() => setPanelWidths({ left: 360, right: 360 }))
    expect(resized).toHaveBeenCalledTimes(1)
    act(() => setPanelWidths({ left: 320, right: 360 }))
    expect(resized).toHaveBeenCalledTimes(2)
  })
})
