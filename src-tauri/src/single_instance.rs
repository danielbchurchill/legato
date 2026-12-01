//! One app per data dir (#562).
//!
//! Opening Legato while it's already running starts a second process on
//! Windows and Linux, and on macOS with `open -n`. Before #562 that process
//! started a server of its own, which couldn't take the port, and put a
//! second icon in the tray. Now it asks the app already running on its data
//! dir to show its window (unhide, unminimise, focus) and ends before it has
//! started anything: no server, no tray icon, no window. A reopen from the
//! Dock, Finder or Spotlight on macOS never gets this far, since macOS sends
//! the running app RunEvent::Reopen instead (lib.rs).
//!
//! It's keyed on the data dir, which is what two apps would fight over, and
//! not on the bundle identifier, which is the only key
//! tauri-plugin-single-instance has on macOS and Windows: there, every dev
//! instance (instance.rs, #336) would hand over to whichever Legato was
//! already running. Keyed on the data dir, an instance with its own runs
//! beside the installed app and beside other instances, and a second launch
//! on the same data dir hands over like any other. lock.rs has how: an
//! flock and a Unix socket on macOS and Linux, a named pipe on Windows. None
//! of it needs D-Bus, so a Linux session without a session bus gets the same
//! as any other.
//!
//! A launch that finds the app exiting, after a quit from the tray a moment
//! before, waits for it to finish, so that its own server can take the
//! port, and then runs. "restart to update" (updater.rs) never waits: Tauri
//! clears the resource table, and with it the lock, before it starts the
//! new version.
//!
//! The running app answers from a thread of its own, so a window that's
//! stuck still gets the request and shows when the app gets to it. If there's
//! no answer at all within lock::PATIENCE, the new launch runs as every
//! launch did before #562 and logs why, rather than leave someone looking at
//! nothing.

mod lock;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use tauri::{AppHandle, Manager};

use crate::instance::Instance;
use crate::tray;
use lock::{Launch, Request};

/// Managed state: set once this app has begun to exit, so a launch that asks
/// waits for it to finish rather than handing over to it.
struct Exiting(Arc<AtomicBool>);

/// The lock, held in the resource table, which Tauri clears on the way out:
/// after RunEvent::Exit, and before a restart starts the new version.
struct Held {
  _listening: lock::Listening,
}

impl tauri::Resource for Held {}

/// Settles whether this launch runs, before anything has started. A launch
/// that hands over to the app already running ends the process here.
pub fn claim(app: &tauri::App, background: bool) {
  let dir = match app.state::<Instance>().data_dir(app.handle()) {
    Ok(dir) => dir,
    Err(e) => {
      log::warn!("[single-instance] not checking for another Legato: {e}");
      return;
    }
  };
  let request = Request::for_launch(background);
  match lock::launch_on(&dir, request, lock::PATIENCE) {
    Launch::HandedOver => {
      log::info!("[single-instance] Legato is already running on {dir:?}; it has this launch's {request:?}, and this one ends here");
      log::logger().flush();
      std::process::exit(0);
    }
    Launch::First(held) => {
      let exiting = Arc::new(AtomicBool::new(false));
      let handle = app.handle().clone();
      match held.listen(exiting.clone(), move |request| requested(&handle, request)) {
        Ok(listening) => {
          app.resources_table().add(Held { _listening: listening });
          app.manage(Exiting(exiting));
        }
        // The lock goes with `held`, so a later launch runs beside this one
        // at once rather than after waiting out PATIENCE.
        Err(e) => log::warn!("[single-instance] couldn't listen for another launch on {dir:?}: {e}"),
      }
    }
    Launch::Unchecked(why) => log::warn!("[single-instance] running without checking for another Legato on {dir:?}: {why}"),
  }
}

/// A later launch's request, on lock.rs's thread.
fn requested(app: &AppHandle, request: Request) {
  match request {
    Request::Show => {
      log::info!("[single-instance] Legato was opened again, so the window shows");
      // The main thread runs it, after setup if this app is still starting,
      // so the window is there by then.
      let handle = app.clone();
      if let Err(e) = app.run_on_main_thread(move || tray::show_main_window(&handle)) {
        log::warn!("[single-instance] couldn't show the window: {e}");
      }
    }
    Request::StayHidden => log::info!("[single-instance] Legato was started at login again while it was running"),
  }
}

/// lib.rs's RunEvent::Exit, before the server stops: a launch from here on
/// waits for this app to finish, and its server for the port.
pub fn exiting(app: &AppHandle) {
  if let Some(exiting) = app.try_state::<Exiting>() {
    exiting.0.store(true, Ordering::SeqCst);
  }
}
