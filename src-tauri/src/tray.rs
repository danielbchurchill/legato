//! The tray / menu-bar icon (issue #130): the way back into the app once
//! closing its window only hides it, and the place to pause or quit
//! serving.
//!
//! Where it shows up: the macOS menu bar; the Windows notification area;
//! on Linux, any panel that hosts StatusNotifierItem icons, which Tauri
//! reaches through libayatana-appindicator. COSMIC's status-area applet and
//! KDE host it out of the box. Stock GNOME needs the AppIndicator extension.
//! Linux trays only ever show the menu, so it has to carry every action;
//! nothing here relies on a left-click handler.
//!
//! The icon is the mark alone on a transparent ground (#636), never the app
//! icon's dark square. macOS gets a template image, which the menu bar tints
//! itself. Windows and Linux draw the pixels as they are, so they get a
//! white mark for a dark taskbar or panel and a black one for a light one.

use serde::Serialize;
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{TrayIcon, TrayIconBuilder};
use tauri::{AppHandle, Manager, Wry};

use crate::serving::{self, ServingState, Status};

const OPEN: &str = "open";
const TOGGLE: &str = "toggle-serving";
const QUIT: &str = "quit";

/// Managed only once the tray icon actually exists. lib.rs checks for it
/// before hiding the window on close: with no tray, a hidden window would
/// leave no way back in.
pub struct Tray {
  icon: TrayIcon,
  status: MenuItem<Wry>,
  toggle: MenuItem<Wry>,
}

/// The menu's first (disabled, informational) line and its toggle item.
pub fn labels(status: Status) -> (&'static str, &'static str) {
  match status {
    Status::Serving => ("Legato is serving your library", "Pause serving"),
    Status::Paused => ("Serving is paused", "Resume serving"),
    Status::Failed => ("Legato couldn't start serving", "Try again"),
  }
}

fn current_status(app: &AppHandle) -> Status {
  app
    .try_state::<ServingState>()
    .and_then(|state| state.serving.lock().ok().map(|s| s.status()))
    .unwrap_or(Status::Failed)
}

/// Builds the icon. Returns whether there is one.
///
/// On Linux the appindicator library is loaded at runtime, and when it's
/// missing that load panics rather than returning an error. Catching the
/// panic keeps a machine without it at the old behavior (closing the
/// window quits) instead of a crash at launch.
pub fn install(app: &AppHandle) -> bool {
  match std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| build(app))) {
    Ok(Ok(tray)) => {
      app.manage(tray);
      #[cfg(windows)]
      {
        let app = app.clone();
        taskbar::watch(move || show_art(&app));
      }
      true
    }
    Ok(Err(e)) => {
      log::error!("[tray] couldn't create the tray icon, closing the window will quit: {e}");
      false
    }
    Err(_) => {
      log::error!(
        "[tray] the tray icon library isn't available (on Linux, install libayatana-appindicator3), closing the window will quit"
      );
      false
    }
  }
}

fn build(app: &AppHandle) -> tauri::Result<Tray> {
  let (status_text, toggle_text) = labels(current_status(app));
  let status = MenuItem::with_id(app, "status", status_text, false, None::<&str>)?;
  let toggle = MenuItem::with_id(app, TOGGLE, toggle_text, true, None::<&str>)?;
  let menu = Menu::with_items(
    app,
    &[
      &status,
      &PredefinedMenuItem::separator(app)?,
      &MenuItem::with_id(app, OPEN, "Open Legato", true, None::<&str>)?,
      &toggle,
      &PredefinedMenuItem::separator(app)?,
      &MenuItem::with_id(app, QUIT, "Quit Legato", true, None::<&str>)?,
    ],
  )?;

  let art = art_for(Platform::current(), panel(), scale_factor(app));
  log::info!("[tray] icon {}", art.path);
  let builder = TrayIconBuilder::with_id("legato")
    .icon(art.image.clone())
    .icon_as_template(art.template)
    .tooltip(status_text)
    .menu(&menu)
    .show_menu_on_left_click(true)
    .on_menu_event(|app, event| match event.id().as_ref() {
      OPEN => show_main_window(app),
      TOGGLE => serving::toggle(app),
      // RunEvent::Exit then runs the same teardown as any other quit:
      // server_process::kill on the whole process group, keep-awake released.
      QUIT => app.exit(0),
      _ => {}
    });

  Ok(Tray { icon: builder.build(app)?, status, toggle })
}

/// One of the tray's pictures, made from the brand mark by
/// scripts/make-tray-icons.mjs and decoded as this crate compiles, so every
/// build carries them and none looks for a file at run time.
struct TrayArt {
  /// Where it's kept, from src-tauri/.
  path: &'static str,
  image: Image<'static>,
  /// A macOS template: only its alpha counts, and the menu bar tints it.
  template: bool,
}

macro_rules! tray_art {
  ($path:tt, template: $template:expr) => {
    TrayArt {
      path: $path,
      image: {
        // include_image! decodes the file but doesn't tell Cargo about it,
        // so a regenerated icon wouldn't rebuild the crate. This does.
        const _: &[u8] = include_bytes!(concat!(env!("CARGO_MANIFEST_DIR"), "/", $path));
        tauri::include_image!($path)
      },
      template: $template,
    }
  };
}

/// tray-icon draws a menu-bar image 18 points tall, so these are 18 and 36 px.
static TEMPLATE: TrayArt = tray_art!("icons/tray/tray-template.png", template: true);
static TEMPLATE_2X: TrayArt = tray_art!("icons/tray/tray-template@2x.png", template: true);
/// A white mark, for a dark taskbar or panel.
static LIGHT: TrayArt = tray_art!("icons/tray/tray-light.png", template: false);
static LIGHT_2X: TrayArt = tray_art!("icons/tray/tray-light@2x.png", template: false);
/// A black mark, for a light taskbar or panel.
static DARK: TrayArt = tray_art!("icons/tray/tray-dark.png", template: false);
static DARK_2X: TrayArt = tray_art!("icons/tray/tray-dark@2x.png", template: false);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Platform {
  MacOs,
  Windows,
  Linux,
}

impl Platform {
  fn current() -> Self {
    if cfg!(target_os = "macos") {
      Platform::MacOs
    } else if cfg!(target_os = "windows") {
      Platform::Windows
    } else {
      Platform::Linux
    }
  }
}

/// The colours of the bar the icon sits on, which needn't be the apps':
/// Windows 10 starts with a dark taskbar and light apps. Only Windows can
/// tell, so elsewhere only the tests make a Dark or a Light.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(windows), allow(dead_code))]
enum Panel {
  Dark,
  Light,
  Unknown,
}

/// The picture for this platform, bar and display.
///
/// macOS tints the template itself, whatever the menu bar looks like.
/// Elsewhere a light bar gets the black mark and anything else the white
/// one: most panels are dark, and a Windows too old for a light taskbar has
/// a dark one.
///
/// The smaller size only where it's at least as big as the icon is drawn,
/// so the OS only ever scales a picture down. macOS draws it 18 points tall
/// and Windows 16 px, each times the display's scale. A Linux panel picks
/// its own size, 22 px or more, so Linux always gets the larger one.
fn art_for(platform: Platform, panel: Panel, scale_factor: f64) -> &'static TrayArt {
  let (small, large) = match (platform, panel) {
    (Platform::MacOs, _) => (&TEMPLATE, &TEMPLATE_2X),
    (_, Panel::Light) => (&DARK, &DARK_2X),
    (_, Panel::Dark | Panel::Unknown) => (&LIGHT, &LIGHT_2X),
  };
  let drawn = match platform {
    Platform::MacOs => 18.0,
    Platform::Windows => 16.0,
    Platform::Linux => return large,
  };
  if drawn * scale_factor <= f64::from(small.image.width()) {
    small
  } else {
    large
  }
}

#[cfg(windows)]
fn panel() -> Panel {
  taskbar::panel()
}

/// No StatusNotifierItem host tells an item whether its panel is light or
/// dark, so on Linux it's never known and the white mark shows. macOS tints
/// the template itself.
#[cfg(not(windows))]
fn panel() -> Panel {
  Panel::Unknown
}

/// The scale the icon is drawn at. Windows shows the notification area on
/// the main display's taskbar, so that display's. A Mac has a menu bar on
/// every display, so the sharpest one's: a picture too big for the others is
/// only scaled down, where one too small would blur. It's read once, so a
/// Mac that starts with only standard displays keeps the smaller picture
/// until the app restarts, even on a Retina display plugged in later. With
/// no display to ask, 2, for the same reason.
fn scale_factor(app: &AppHandle) -> f64 {
  let monitors = if cfg!(windows) {
    app.primary_monitor().ok().flatten().into_iter().collect()
  } else {
    app.available_monitors().unwrap_or_default()
  };
  monitors.iter().map(|m| m.scale_factor()).reduce(f64::max).unwrap_or(2.0)
}

/// Puts up the picture for the taskbar as it is now, after a theme change.
#[cfg(windows)]
fn show_art(app: &AppHandle) {
  let Some(tray) = app.try_state::<Tray>() else { return };
  let art = art_for(Platform::current(), panel(), scale_factor(app));
  if let Err(e) = tray.icon.set_icon(Some(art.image.clone())) {
    log::warn!("[tray] couldn't change the icon to {}: {e}", art.path);
  }
}

/// The taskbar's theme on Windows, read from the registry, since Tauri's
/// window theme is the apps' (`AppsUseLightTheme`). Settings → Personalization
/// → Colors → "Choose your default Windows mode" sets `SystemUsesLightTheme`,
/// which the taskbar and the notification area follow. A Windows from before
/// light taskbars has no such value, so its panel is unknown and gets the
/// white mark its dark taskbar wants.
#[cfg(windows)]
mod taskbar {
  use super::Panel;
  use std::ffi::c_void;
  use std::ptr::{null, null_mut};
  use std::time::Duration;

  /// HKEY_CURRENT_USER, sign-extended to a pointer's width as winreg.h does.
  const HKEY_CURRENT_USER: isize = 0x8000_0001_u32 as i32 as isize;
  const KEY_QUERY_VALUE: u32 = 0x0001;
  const KEY_NOTIFY: u32 = 0x0010;
  const REG_NOTIFY_CHANGE_LAST_SET: u32 = 0x0004;
  const RRF_RT_REG_DWORD: u32 = 0x0010;
  const ERROR_SUCCESS: i32 = 0;

  // Advapi32 is part of every Windows, and both the MSVC and the MinGW
  // toolchains carry its import library.
  #[link(name = "advapi32")]
  extern "system" {
    fn RegOpenKeyExW(key: isize, sub_key: *const u16, options: u32, access: u32, opened: *mut isize) -> i32;
    fn RegGetValueW(
      key: isize,
      sub_key: *const u16,
      value: *const u16,
      flags: u32,
      kind: *mut u32,
      data: *mut c_void,
      size: *mut u32,
    ) -> i32;
    fn RegNotifyChangeKeyValue(key: isize, watch_subtree: i32, filter: u32, event: isize, asynchronous: i32) -> i32;
    fn RegCloseKey(key: isize) -> i32;
  }

  fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(Some(0)).collect()
  }

  struct Personalize(isize);

  impl Personalize {
    fn open() -> Option<Self> {
      let path = wide(r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize");
      let mut key = 0;
      // SAFETY: path is NUL-terminated and outlives the call; key is written only on success.
      let status = unsafe { RegOpenKeyExW(HKEY_CURRENT_USER, path.as_ptr(), 0, KEY_QUERY_VALUE | KEY_NOTIFY, &mut key) };
      (status == ERROR_SUCCESS).then_some(Self(key))
    }

    fn panel(&self) -> Panel {
      let name = wide("SystemUsesLightTheme");
      let mut light: u32 = 0;
      let mut size = std::mem::size_of::<u32>() as u32;
      // SAFETY: the key is open, name is NUL-terminated, and data is a u32 with its size in size.
      let status = unsafe {
        RegGetValueW(self.0, null(), name.as_ptr(), RRF_RT_REG_DWORD, null_mut(), (&mut light as *mut u32).cast(), &mut size)
      };
      match (status, light) {
        (ERROR_SUCCESS, 0) => Panel::Dark,
        (ERROR_SUCCESS, _) => Panel::Light,
        _ => Panel::Unknown,
      }
    }

    /// Blocks until a value under the key is set.
    fn wait(&self) -> bool {
      // SAFETY: the key is open with KEY_NOTIFY; with no event and not asynchronous, it returns on a change.
      unsafe { RegNotifyChangeKeyValue(self.0, 0, REG_NOTIFY_CHANGE_LAST_SET, 0, 0) == ERROR_SUCCESS }
    }
  }

  impl Drop for Personalize {
    fn drop(&mut self) {
      // SAFETY: opened by RegOpenKeyExW and closed only here.
      unsafe { RegCloseKey(self.0) };
    }
  }

  pub fn panel() -> Panel {
    Personalize::open().map_or(Panel::Unknown, |key| key.panel())
  }

  /// Calls changed, on a thread of its own, each time the taskbar's theme
  /// changes, for as long as the app runs.
  pub fn watch(changed: impl Fn() + Send + 'static) {
    let spawned = std::thread::Builder::new().name("tray-theme".into()).spawn(move || {
      let Some(key) = Personalize::open() else {
        log::info!("[tray] no Personalize key, so the icon won't follow the taskbar's theme");
        return;
      };
      let mut was = key.panel();
      while key.wait() {
        // Settings writes the mode's values one after another.
        std::thread::sleep(Duration::from_millis(100));
        let now = key.panel();
        if now != was {
          was = now;
          changed();
        }
      }
      log::warn!("[tray] stopped following the taskbar's theme");
    });
    if let Err(e) = spawned {
      log::warn!("[tray] couldn't follow the taskbar's theme: {e}");
    }
  }
}

/// Brings the labels and tooltip in line with the current serving state.
pub fn refresh(app: &AppHandle) {
  let Some(tray) = app.try_state::<Tray>() else { return };
  let (status_text, toggle_text) = labels(current_status(app));
  let _ = tray.status.set_text(status_text);
  let _ = tray.toggle.set_text(toggle_text);
  let _ = tray.icon.set_tooltip(Some(status_text));
}

/// Where this platform puts the icon, for the first-close notice (#552,
/// close_notice.rs) to name. closeNotice.ts's IconPlace.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum IconPlace {
  MenuBar,
  NotificationArea,
  /// A Linux panel that's showing StatusNotifierItem icons right now.
  Tray,
  /// Linux, with no StatusNotifierItem host. The icon may still be there:
  /// libayatana-appindicator falls back to an old XEmbed tray icon, which an
  /// X11 panel such as i3bar or LXDE's shows. It may not: stock GNOME has
  /// neither. So the shell can't tell, and the notice says both.
  TrayUnconfirmed,
}

/// Asks the session bus on Linux, so not on the main thread.
pub fn icon_place() -> IconPlace {
  if cfg!(target_os = "macos") {
    IconPlace::MenuBar
  } else if cfg!(target_os = "windows") {
    IconPlace::NotificationArea
  } else {
    linux_place(status_notifier_host())
  }
}

fn linux_place(host: bool) -> IconPlace {
  if host {
    IconPlace::Tray
  } else {
    IconPlace::TrayUnconfirmed
  }
}

/// Whether a panel has registered with the StatusNotifierWatcher to show
/// tray icons: KDE, COSMIC, GNOME with the AppIndicator extension, waybar.
/// No session bus, no watcher, or no answer within half a second all count
/// as no.
#[cfg(target_os = "linux")]
fn status_notifier_host() -> bool {
  let ask = || -> zbus::Result<bool> {
    let bus = zbus::blocking::connection::Builder::session()?.method_timeout(std::time::Duration::from_millis(500)).build()?;
    let reply = bus.call_method(
      Some("org.kde.StatusNotifierWatcher"),
      "/StatusNotifierWatcher",
      Some("org.freedesktop.DBus.Properties"),
      "Get",
      &("org.kde.StatusNotifierWatcher", "IsStatusNotifierHostRegistered"),
    )?;
    let value: zbus::zvariant::OwnedValue = reply.body().deserialize()?;
    Ok(bool::try_from(value)?)
  };
  ask().unwrap_or_else(|e| {
    log::info!("[tray] no StatusNotifierItem host to show the icon: {e}");
    false
  })
}

#[cfg(not(target_os = "linux"))]
fn status_notifier_host() -> bool {
  false
}

pub fn show_main_window(app: &AppHandle) {
  if let Some(window) = app.get_webview_window("main") {
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn the_toggle_names_what_it_will_do_next() {
    assert_eq!(labels(Status::Serving), ("Legato is serving your library", "Pause serving"));
    assert_eq!(labels(Status::Paused).1, "Resume serving");
    assert_eq!(labels(Status::Failed).1, "Try again");
  }

  #[test]
  fn linux_names_the_tray_only_when_a_panel_is_showing_icons() {
    assert_eq!(linux_place(true), IconPlace::Tray);
    assert_eq!(linux_place(false), IconPlace::TrayUnconfirmed);
  }

  const ALL: [&TrayArt; 6] = [&TEMPLATE, &TEMPLATE_2X, &LIGHT, &LIGHT_2X, &DARK, &DARK_2X];

  fn alpha(art: &TrayArt, x: u32, y: u32) -> u8 {
    art.image.rgba()[((y * art.image.width() + x) * 4 + 3) as usize]
  }

  #[test]
  fn every_picture_is_the_mark_on_a_transparent_ground() {
    let expected_sizes = [18, 36, 32, 64, 32, 64];
    for (art, size) in ALL.iter().zip(expected_sizes) {
      let image = &art.image;
      assert_eq!((image.width(), image.height()), (size, size), "{}", art.path);
      assert_eq!(image.rgba().len(), (size * size * 4) as usize, "{}", art.path);
      let last = size - 1;
      for (x, y) in [(0, 0), (last, 0), (0, last), (last, last)] {
        assert_eq!(alpha(art, x, y), 0, "{} corner ({x}, {y})", art.path);
      }
      let inked = image.rgba().chunks(4).filter(|px| px[3] > 0).count();
      assert!(inked > (size * size / 10) as usize, "{} has too little of the mark: {inked} px", art.path);
    }
  }

  #[test]
  fn each_picture_is_one_colour() {
    for (art, colour) in [(&TEMPLATE, 0), (&TEMPLATE_2X, 0), (&LIGHT, 255), (&LIGHT_2X, 255), (&DARK, 0), (&DARK_2X, 0)] {
      assert!(art.image.rgba().chunks(4).all(|px| px[..3] == [colour; 3]), "{}", art.path);
    }
    assert!(ALL.iter().all(|art| art.template == art.path.contains("template")));
  }

  #[test]
  fn macos_gets_the_template_whatever_the_menu_bar() {
    for panel in [Panel::Dark, Panel::Light, Panel::Unknown] {
      assert_eq!(art_for(Platform::MacOs, panel, 1.0).path, "icons/tray/tray-template.png");
      assert_eq!(art_for(Platform::MacOs, panel, 2.0).path, "icons/tray/tray-template@2x.png");
    }
    assert!(art_for(Platform::MacOs, Panel::Unknown, 2.0).template);
  }

  #[test]
  fn windows_follows_the_taskbar() {
    assert_eq!(art_for(Platform::Windows, Panel::Dark, 1.0).path, "icons/tray/tray-light.png");
    assert_eq!(art_for(Platform::Windows, Panel::Light, 1.0).path, "icons/tray/tray-dark.png");
    assert_eq!(art_for(Platform::Windows, Panel::Unknown, 1.0).path, "icons/tray/tray-light.png");
    assert!(!art_for(Platform::Windows, Panel::Light, 1.0).template);
  }

  #[test]
  fn windows_takes_the_larger_size_only_past_200_percent() {
    // The notification area draws a 16 px icon, so 32 px covers up to 200%.
    for scale in [1.0, 1.25, 1.5, 2.0] {
      assert_eq!(art_for(Platform::Windows, Panel::Light, scale).path, "icons/tray/tray-dark.png", "{scale}");
    }
    assert_eq!(art_for(Platform::Windows, Panel::Light, 2.5).path, "icons/tray/tray-dark@2x.png");
    assert_eq!(art_for(Platform::Windows, Panel::Dark, 3.0).path, "icons/tray/tray-light@2x.png");
  }

  #[test]
  fn linux_shows_the_white_mark_unless_a_panel_is_known_to_be_light() {
    assert_eq!(art_for(Platform::Linux, Panel::Unknown, 1.0).path, "icons/tray/tray-light@2x.png");
    assert_eq!(art_for(Platform::Linux, Panel::Dark, 2.0).path, "icons/tray/tray-light@2x.png");
    assert_eq!(art_for(Platform::Linux, Panel::Light, 1.0).path, "icons/tray/tray-dark@2x.png");
    if Platform::current() == Platform::Linux {
      assert_eq!(panel(), Panel::Unknown);
    }
  }

  #[test]
  fn this_platform_names_its_own_place() {
    let expected = if cfg!(target_os = "macos") {
      IconPlace::MenuBar
    } else if cfg!(target_os = "windows") {
      IconPlace::NotificationArea
    } else {
      // A test run has no panel; CI's Linux runner has no session bus.
      return;
    };
    assert_eq!(icon_place(), expected);
  }
}
