import { useContext, useState } from 'react'
import { Chip } from '../ui/Chip'
import { Slider } from '../ui/Slider'
import { Switch } from '../ui/Switch'
import { Tabs } from '../ui/Tabs'
import { SectionLabel } from '../ui/SectionLabel'
import { Button } from '../ui/Button'
import { AlertDialog } from '../ui/Dialog'
import { ToastContext } from '../ui/toastContext'
import { tidyMap, usePlacements } from '../canvas/placed'
import type { MapPresetId } from '../canvas/mapPresets'
import type { MapPresetHistory } from '../hooks/useMapPresetHistory'
import type { Settings } from '../hooks/useSettings'
import { PEOPLE, SHOW, isOn } from './mapShow'
import { MAP_LAYOUTS, MAP_SLIDERS, MAP_SWITCHES, mapLineColour, mapOptionDefaults, useMapLines } from './mapOptionSettings'

/* The map options popover, opened from the map toolbar. It replaces the
 * shipped Music Map settings panel with the choices that change how the
 * map reads: a layout preset, which kinds of node to show and which people
 * by role (#592), four switches, and five sliders: three forces, node size
 * and line width (#467).
 * Everything saves to the server's settings, so it's per library rather
 * than per device, and another device's change shows here as it's made.
 * The phone lays out the same options in a sheet (phone/MapOptionsSheet.tsx).
 *
 * Spacing and "pull of related music" are the presets' own axes: the repel
 * and link forces. Moving one, or gravity, off a preset leaves no preset
 * selected, rather than claiming a preset the map isn't in.
 *
 * Under the switches is the key to the line colours (MAP_LINES): what a
 * track's lines lead to. It's the one place the app says what they mean,
 * and it names only the lines the map is drawing (useMapLines).
 *
 * At the foot, beside Restore defaults, "Tidy map" (Legato v4, #638) gives
 * every dot someone dragged into place back to the layout. */

type MapOptionsProps = {
  settings: Settings
  updateSettings: (partial: Settings) => Promise<void>
  mapPresets: MapPresetHistory
}

export function MapOptions({ settings, updateSettings, mapPresets }: MapOptionsProps) {
  return (
    <>
      <div className="flex items-baseline justify-between">
        <span className="text-heading text-[var(--color-ink)]">Map</span>
        <span className="text-small text-[var(--color-ink-3)]">saved for this library</span>
      </div>

      <div className="flex flex-col gap-[8px]">
        <SectionLabel>layout</SectionLabel>
        <Tabs
          label="layout"
          options={MAP_LAYOUTS}
          value={(mapPresets.activePreset ?? '') as MapPresetId}
          onChange={(id) => mapPresets.applyPreset(id)}
          className="self-start"
        />
      </div>

      <ShowChips label="show" items={SHOW} settings={settings} updateSettings={updateSettings} />
      {/* #592: credits by role, each its own setting, all off on a new map. */}
      <ShowChips label="credits" items={PEOPLE} settings={settings} updateSettings={updateSettings} />

      <div className="flex flex-col gap-[10px]">
        {MAP_SWITCHES.map((item) => (
          <div key={item.key} className="flex items-center justify-between gap-[12px]">
            <span className="text-[length:var(--text-body)] leading-[20px] text-[var(--color-ink)]">{item.label}</span>
            <Switch
              checked={isOn(settings, item.key, item.defaultOn)}
              onChange={(checked) => void updateSettings({ [item.key]: String(checked) })}
              accessibilityLabel={item.label}
            />
          </div>
        ))}
      </div>

      <MapLineKey settings={settings} />

      <div className="flex flex-col gap-[8px]">
        {MAP_SLIDERS.map((slider) => (
          <div key={slider.key} className="flex flex-col gap-[8px]">
            <SectionLabel>{slider.label}</SectionLabel>
            <Slider
              label={slider.label}
              min={slider.min}
              max={slider.max}
              step={slider.step}
              format={slider.format}
              value={slider.value(settings)}
              onChange={(v) => void updateSettings(slider.write(v))}
            />
          </div>
        ))}
      </div>

      <div className="flex flex-wrap gap-[8px] self-start">
        <Button onClick={() => void updateSettings(mapOptionDefaults())}>Restore defaults</Button>
        <TidyMapButton />
      </div>
    </>
  )
}

/* "Tidy map" (#638): releases every dot someone dragged into place and
 * settles the whole map once, on every device showing it (placed.ts). It
 * can't be undone, so it asks first, saying how many it lets go, with
 * cancel focused. With nothing placed there's nothing to tidy. Rebuild map,
 * in Settings, is still the fresh start; the handoff had this beside it,
 * but the map options are where you watch the map change. */
export function TidyMapButton() {
  const { ids } = usePlacements()
  const [confirming, setConfirming] = useState(false)
  const toast = useContext(ToastContext)
  const count = ids.size
  const tidy = async () => {
    setConfirming(false)
    if (!(await tidyMap(ids))) toast?.show({ title: "couldn't tidy the map", description: "couldn't reach Legato's server." })
  }
  return (
    <>
      <Button onClick={() => setConfirming(true)} disabled={count === 0}>
        Tidy map
      </Button>
      <AlertDialog
        open={confirming}
        onCancel={() => setConfirming(false)}
        onConfirm={() => void tidy()}
        title={`Release ${count} placed ${count === 1 ? 'dot' : 'dots'}?`}
        description={`${count === 1 ? 'The dot' : 'Each dot'} you dragged into place goes back to the layout, and the map settles once. This can't be undone.`}
        confirmLabel="Tidy map"
        destructive
      />
    </>
  )
}

/* A labelled row of show chips, wrapping onto a second line where they
 * don't fit beside each other. */
function ShowChips({
  label,
  items,
  settings,
  updateSettings,
}: {
  label: string
  items: readonly { key: string; label: string; defaultOn: boolean }[]
  settings: Settings
  updateSettings: (partial: Settings) => Promise<void>
}) {
  return (
    <div className="flex flex-col gap-[8px]">
      <SectionLabel>{label}</SectionLabel>
      <div className="flex flex-wrap gap-[6px]">
        {items.map((item) => {
          const on = isOn(settings, item.key, item.defaultOn)
          return (
            <Chip key={item.key} active={on} onClick={() => void updateSettings({ [item.key]: String(!on) })}>
              {item.label}
            </Chip>
          )
        })}
      </div>
    </div>
  )
}

/* The key to the line colours, in two columns so six rows cost the popover
 * three. Each swatch is a short line, as it is on the map. The grey row
 * names every role it stands for, so it takes both columns. With nothing
 * drawn that it could name, the key isn't there. */
function MapLineKey({ settings }: { settings: Settings }) {
  const rows = useMapLines(settings)
  if (rows.length === 0) return null
  return (
    <div className="flex flex-col gap-[8px]">
      <SectionLabel>a track's lines lead to its</SectionLabel>
      <ul className="grid grid-cols-2 gap-x-[12px] gap-y-[6px]">
        {rows.map(({ line, label }) => (
          <li
            key={line.token + line.label}
            className={`flex items-center gap-[8px] text-small text-[var(--color-ink-2)] ${line.type === null ? 'col-span-2' : ''}`}
          >
            <span
              aria-hidden="true"
              className="h-[2px] w-[14px] shrink-0 rounded-full"
              style={{ background: mapLineColour(settings, line) }}
            />
            {label}
          </li>
        ))}
      </ul>
    </div>
  )
}
