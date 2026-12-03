// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { copyText } from './clipboard'

/* #589: copying where the Clipboard API is, and where it isn't (a phone on
 * the server's LAN address over plain HTTP). */

const MBID = 'b1a9c0e9-d987-4042-ae91-78d6a3267d69'

let copiedBySelection: string[]
let execResult: boolean

beforeEach(() => {
  copiedBySelection = []
  execResult = true
  // jsdom has no copy command: this one copies whatever is selected.
  document.execCommand = vi.fn((command: string) => {
    if (command !== 'copy') return false
    copiedBySelection.push(window.getSelection()?.toString() ?? '')
    return execResult
  }) as typeof document.execCommand
})

afterEach(() => {
  vi.unstubAllGlobals()
  Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true })
  Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
  document.body.innerHTML = ''
})

function context({ secure, clipboard }: { secure: boolean; clipboard?: { writeText: (text: string) => Promise<void> } }) {
  Object.defineProperty(window, 'isSecureContext', { value: secure, configurable: true })
  Object.defineProperty(navigator, 'clipboard', { value: clipboard, configurable: true })
}

describe('copying text', () => {
  it('uses the Clipboard API in a secure context', async () => {
    const writeText = vi.fn(async () => undefined)
    context({ secure: true, clipboard: { writeText } })
    expect(await copyText(MBID)).toBe(true)
    expect(writeText).toHaveBeenCalledWith(MBID)
    expect(document.execCommand).not.toHaveBeenCalled()
  })

  it('selects the text and runs the copy command over plain HTTP, where there is no Clipboard API', async () => {
    context({ secure: false, clipboard: undefined })
    const copied = copyText(MBID)
    // Before anything is awaited: still inside the tap that asked for it.
    expect(copiedBySelection).toEqual([MBID])
    expect(await copied).toBe(true)
    // Nothing is left behind in the page.
    expect(document.body.textContent).toBe('')
  })

  it('falls back to the copy command when the Clipboard API refuses', async () => {
    context({ secure: true, clipboard: { writeText: vi.fn(async () => Promise.reject(new Error('NotAllowedError'))) } })
    expect(await copyText(MBID)).toBe(true)
    expect(copiedBySelection).toEqual([MBID])
  })

  it('says so when neither way copies', async () => {
    context({ secure: false, clipboard: undefined })
    execResult = false
    expect(await copyText(MBID)).toBe(false)
  })

  it('puts back what the page had selected', async () => {
    context({ secure: false, clipboard: undefined })
    const paragraph = document.createElement('p')
    paragraph.textContent = 'Night Ferry'
    document.body.appendChild(paragraph)
    const range = document.createRange()
    range.selectNodeContents(paragraph)
    window.getSelection()!.addRange(range)
    await copyText(MBID)
    expect(window.getSelection()!.toString()).toBe('Night Ferry')
  })
})
