// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { panelWidthsSnapshot, reloadPanelWidths, setPanelWidths } from '../shell/panelWidths'
import { PanelsGroup } from './PanelsGroup'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  localStorage.clear()
  reloadPanelWidths()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  localStorage.clear()
})

const reset = () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Reset widths')!

describe('Settings › panels', () => {
  it("shows each panel's width in mono, and has nothing to reset at the defaults", () => {
    act(() => root.render(createElement(PanelsGroup)))
    expect(host.textContent).toContain('panels')
    expect(host.textContent).toContain('Left panel320')
    expect(host.textContent).toContain('Details panel360')
    expect(host.querySelectorAll('.mono')).toHaveLength(2)
    expect(reset().disabled).toBe(true)
  })

  it('follows a drag elsewhere, and resets both widths', () => {
    act(() => root.render(createElement(PanelsGroup)))
    act(() => setPanelWidths({ left: 392, right: 440 }))
    expect(host.textContent).toContain('Left panel392')
    expect(host.textContent).toContain('Details panel440')
    expect(reset().disabled).toBe(false)
    act(() => reset().click())
    expect(panelWidthsSnapshot()).toEqual({ left: 320, right: 360 })
    expect(localStorage.getItem('legato.panelWidths')).toBeNull()
    expect(host.textContent).toContain('Left panel320')
  })
})
