// @vitest-environment jsdom
//
// #668: the connect screen comes before the shell, and shows the L mark the
// rail does rather than the wordmark, in the theme's colour.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ResolvedTheme } from '../hooks/useTheme'
import { ConnectScreenView } from './ConnectScreen'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
afterEach(() => {
  act(() => root?.unmount())
  root = null
  document.body.innerHTML = ''
})

function render(theme: ResolvedTheme) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() =>
    root!.render(
      createElement(ConnectScreenView, {
        theme,
        reason: 'switch',
        currentLabel: 'this computer',
        network: { supported: false },
        networkRows: [],
        account: { kind: 'unsupported' },
        yours: { kind: 'unsupported' },
        yourRows: [],
        address: '',
        addressBusy: false,
        addressError: null,
        onAddressChange: vi.fn(),
        onConnectAddress: vi.fn(),
        onRelaySignIn: vi.fn(),
        onRelayCancel: vi.fn(),
        onRetryYours: vi.fn(),
        onUseDefault: null,
        onClose: null,
      }),
    ),
  )
  return container
}

describe('the connect screen', () => {
  it.each([
    ['dark', 'white-logo'],
    ['light', 'black-logo'],
  ] as const)('shows the L mark in %s, 64px square', (theme, file) => {
    const container = render(theme)
    const mark = container.querySelector<HTMLImageElement>('img[alt="legato"]')!
    expect(mark.getAttribute('src')).toContain(file)
    expect(mark.className).toContain('size-[64px]')
    expect(container.innerHTML).not.toContain('wordmark')
  })
})
