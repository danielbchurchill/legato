import { useEffect, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { Switch } from '../ui/Switch'
import { IS_TAURI } from '../config/runtime'
import { API_BASE } from '../config/serverHost'
import { OWN_APP } from '../auth/gateCopy'
import { QrCode } from '../auth/QrCode'
import { useTheme } from '../hooks/useTheme'
import { SettingsGroup, SettingsRow } from './SettingsPrimitives'

/* Issue #130: the desktop app keeps serving the library from the tray once
 * its window is closed. These are that mode's settings. They belong to this
 * machine, not the account, so they live in the Rust shell
 * (src-tauri/src/serving.rs), not in useSettings' server-backed store:
 * launch at login is the OS's own login item, and keep-awake and the
 * network switch (#315) are a file in the shell's config dir. Desktop app
 * only, the same way StreamQualityRow is web only. */

// serving.rs's ServingSettingsView.
type ServingSettings = {
  launchAtLogin: boolean
  keepAwake: boolean
  keepAwakeAvailable: boolean
  advertiseOnLan: boolean
  /** LEGATO_MDNS where the app starts, which wins over the switch. */
  mdnsEnvironment: string | null
}

type SwitchKey = 'launchAtLogin' | 'keepAwake' | 'advertiseOnLan'

const NOTE = 'text-[length:var(--text-sm)] text-[color:var(--color-control)]'

/* Issue #548: the address a phone on the same Wi-Fi opens to play from this
 * computer, as text and as a QR code. Only in the desktop app on the server
 * it carries (OWN_APP): pointed at another server, the address Account
 * shows is already the one to use, and this computer's isn't. The server
 * reads its own network interfaces when asked (GET /phone-address,
 * server/src/network/interfaces.ts), best first, and never offers loopback,
 * Tailscale or a container bridge. With no network it answers none, and the
 * row says so rather than show 127.0.0.1. Asked again when the network
 * comes or goes, which is when the answer changes. */
export function PhoneAddressRow({ ownApp = OWN_APP }: { ownApp?: boolean }) {
  const { resolvedTheme } = useTheme()
  const [urls, setUrls] = useState<string[] | null>(null)

  useEffect(() => {
    if (!ownApp) return
    let live = true
    const read = () =>
      fetch(`${API_BASE}/phone-address`)
        .then((res) => (res.ok ? (res.json() as Promise<{ urls?: unknown }>) : null))
        .then((body) => {
          if (live && body && Array.isArray(body.urls)) setUrls(body.urls.filter((u): u is string => typeof u === 'string'))
        })
        // Nothing to say: this row is extra help, and an unreachable server
        // has its own screen.
        .catch(() => undefined)
    void read()
    window.addEventListener('online', read)
    window.addEventListener('offline', read)
    return () => {
      live = false
      window.removeEventListener('online', read)
      window.removeEventListener('offline', read)
    }
  }, [ownApp])

  if (!ownApp || urls === null) return null
  const [first, ...others] = urls

  return (
    <SettingsRow label="phone" align="start">
      {first ? (
        <div className="flex flex-col gap-[var(--spacing-sm)]">
          <div className="flex flex-col gap-[var(--spacing-xs)]">
            <p className={NOTE}>
              On a phone on the same Wi-Fi as this computer, open this address in Safari or Chrome, or scan the code
              with the phone's camera.
            </p>
            <p className="mono select-text text-[length:var(--text-body)] leading-[20px] text-[var(--color-ink)] wrap-anywhere">
              {first}
            </p>
          </div>
          <QrCode value={first} theme={resolvedTheme} label={`QR code for ${first}`} />
          {others.length > 0 && (
            <div className="flex flex-col gap-[var(--spacing-xs)]">
              <p className={NOTE}>Or, if that one doesn't open:</p>
              <ul className="flex flex-col">
                {others.map((url) => (
                  <li key={url} className="mono select-text text-mono text-[var(--color-ink-2)] wrap-anywhere">
                    {url}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <p className={NOTE}>The phone then asks for the password you chose when you first opened Legato.</p>
        </div>
      ) : (
        <p className={NOTE}>This computer isn't on a network right now, so there's no address for a phone to open.</p>
      )}
    </SettingsRow>
  )
}

/* Issue #315: whether this computer's Legato announces itself over mDNS,
 * so Legato on the household's other computers lists it under "on this
 * network" (src/connect/ConnectScreen.tsx) without anyone typing an address.
 * Off by default (#314): a laptop would otherwise tell every network it
 * joins its name. It takes effect at once, without restarting anything, so
 * a phone playing from this computer plays on (src-tauri/src/serving.rs's
 * set_advertise_on_lan). LEGATO_MDNS where the app starts wins, as
 * LEGATO_UPDATE_CHECK does over the update switch, and the switch then shows
 * what it says, disabled. */
function NetworkRow({ settings, onChange }: { settings: ServingSettings; onChange: (enabled: boolean) => void }) {
  const forced = settings.mdnsEnvironment
  const forcedOn = forced !== null && forced.toLowerCase() !== 'off'
  return (
    <SettingsRow label="network" align="start">
      <div className="flex flex-col gap-[var(--spacing-xs)]">
        <Switch
          checked={forced === null ? settings.advertiseOnLan : forcedOn}
          disabled={forced !== null}
          onChange={onChange}
          accessibilityLabel="let other devices on this network see this computer"
        />
        <p className={NOTE}>
          Lets other devices on this network see this computer's name, so Legato on your other computers lists it
          under “on this network” and connects without typing an address. Anyone else on the same network can see
          the name too, which is why it starts off.
        </p>
        {forced !== null && (
          <p className={NOTE}>
            {forcedOn ? 'On' : 'Off'}, because <span className="mono">LEGATO_MDNS={forced}</span> is set where Legato
            starts.
          </p>
        )}
      </div>
    </SettingsRow>
  )
}

export function ServingGroup() {
  const [settings, setSettings] = useState<ServingSettings | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!IS_TAURI) return
    invoke<ServingSettings>('serving_settings')
      .then(setSettings)
      .catch((e) => setError(String(e)))
  }, [])

  if (!IS_TAURI) return null

  // Not optimistic: a login item the OS refused to create must not look
  // switched on.
  const change = async (command: string, key: SwitchKey, enabled: boolean) => {
    setError(null)
    try {
      await invoke(command, { enabled })
      setSettings((s) => (s ? { ...s, [key]: enabled } : s))
    } catch (e) {
      setError(String(e))
    }
  }

  return (
    <SettingsGroup title="serving">
      <p className={NOTE}>
        Closing the window keeps your library playing on your other devices. Quit or pause it from Legato's icon in the
        menu bar or system tray.
      </p>
      <PhoneAddressRow />
      {settings && (
        <>
          <SettingsRow label="login" align="start">
            <div className="flex flex-col gap-[var(--spacing-xs)]">
              <Switch
                checked={settings.launchAtLogin}
                onChange={(v) => void change('set_launch_at_login', 'launchAtLogin', v)}
                accessibilityLabel="open Legato when you log in"
              />
              <p className={NOTE}>Starts in the tray when you log in, without opening the window.</p>
            </div>
          </SettingsRow>
          <SettingsRow label="awake" align="start">
            <div className="flex flex-col gap-[var(--spacing-xs)]">
              <Switch
                checked={settings.keepAwake}
                disabled={!settings.keepAwakeAvailable}
                onChange={(v) => void change('set_keep_awake', 'keepAwake', v)}
                accessibilityLabel="keep this computer awake while serving"
              />
              {settings.keepAwakeAvailable ? (
                <p className={NOTE}>
                  Stops this computer going to sleep while someone is listening, and lets it sleep again 15 minutes
                  after the music stops. That costs battery: a laptop left awake on battery overnight can run most of
                  its charge down, where asleep it would barely lose any. The screen still turns off, and closing the
                  lid still puts it to sleep.
                </p>
              ) : (
                <p className={NOTE}>
                  Keeping this computer awake needs systemd-inhibit, which isn't installed here.
                </p>
              )}
            </div>
          </SettingsRow>
          <NetworkRow settings={settings} onChange={(v) => void change('set_advertise_on_lan', 'advertiseOnLan', v)} />
        </>
      )}
      {error && <p className={NOTE}>{error}</p>}
    </SettingsGroup>
  )
}
