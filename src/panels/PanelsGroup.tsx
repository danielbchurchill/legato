import { Button } from '../ui/Button'
import { DEFAULT_PANEL_WIDTHS } from '../shell/layout'
import { resetPanelWidths, usePanelWidths } from '../shell/panelWidths'
import { SettingsGroup, SettingsRow } from './SettingsPrimitives'

/* #634: the widths the side panels were dragged to, on this device, and a
 * way back to the defaults. The widths are dragged, not typed: the grips on
 * the panels' inner edges set them (shell/PanelGrip.tsx). This shows what's
 * stored, which a narrow window may be drawing a panel narrower than. */

const WIDTH = 'mono text-[length:var(--text-mono)] leading-[16px] text-[var(--color-ink)]'

export function PanelsGroup() {
  const widths = usePanelWidths()
  const atDefaults = widths.left === DEFAULT_PANEL_WIDTHS.left && widths.right === DEFAULT_PANEL_WIDTHS.right
  return (
    <SettingsGroup title="panels">
      <SettingsRow label="Left panel">
        <span className={WIDTH}>{widths.left}</span>
      </SettingsRow>
      <SettingsRow label="Details panel">
        <span className={WIDTH}>{widths.right}</span>
      </SettingsRow>
      <div>
        <Button variant="link" onClick={resetPanelWidths} disabled={atDefaults}>
          Reset widths
        </Button>
      </div>
    </SettingsGroup>
  )
}
