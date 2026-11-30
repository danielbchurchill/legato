// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'

// A plain browser tab: no Tauri, so no serving settings and no phone row,
// whatever server the page talks to. The phone's own Settings has neither.
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => false, invoke: vi.fn() }))

import { PhoneAddressRow, ServingGroup } from './ServingGroup'

afterEach(() => {
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

it("shows no phone address in a plain browser, and doesn't ask for one", async () => {
  const fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  const container = document.createElement('div')
  document.body.appendChild(container)
  await act(async () => {
    createRoot(container).render(createElement('div', null, createElement(ServingGroup), createElement(PhoneAddressRow)))
  })
  expect(container.textContent).toBe('')
  expect(fetchMock).not.toHaveBeenCalled()
})
