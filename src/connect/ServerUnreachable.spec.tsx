// @vitest-environment jsdom
//
// #668: with no shell to keep, the unreachable state takes the whole window
// with the L mark the rail shows, rather than the wordmark; over the shell
// it has no mark at all.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ResolvedTheme } from '../hooks/useTheme'
import { ServerUnreachableOverShell, ServerUnreachableWindow, type UnreachableView } from './ServerUnreachable'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const VIEW: UnreachableView = {
  title: "Can't reach musicbox",
  why: "It's probably asleep.",
  hint: null,
  footer: 'Legato keeps checking in the background.',
  retrying: false,
  onRetry: vi.fn(),
  onConnectElsewhere: vi.fn(),
}

let root: Root | null = null
afterEach(() => {
  act(() => root?.unmount())
  root = null
  document.body.innerHTML = ''
})

function render(element: ReturnType<typeof createElement>) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => root!.render(element))
  return container
}

describe('the server unreachable state', () => {
  it.each([
    ['dark', 'white-logo'],
    ['light', 'black-logo'],
  ] as const)('shows the L mark over the bare canvas in %s, 64px square', (theme: ResolvedTheme, file) => {
    const container = render(createElement(ServerUnreachableWindow, { view: VIEW, theme }))
    const mark = container.querySelector<HTMLImageElement>('img[alt="legato"]')!
    expect(mark.getAttribute('src')).toContain(file)
    expect(mark.className).toContain('size-[64px]')
    expect(container.innerHTML).not.toContain('wordmark')
    expect(container.textContent).toContain("Can't reach musicbox")
  })

  it('has no mark over the shell', () => {
    const container = render(createElement(ServerUnreachableOverShell, { view: VIEW }))
    expect(container.querySelector('img')).toBeNull()
  })
})
