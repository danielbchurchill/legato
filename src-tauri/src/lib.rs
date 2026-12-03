use std::sync::atomic::Ordering;
use std::sync::Mutex;

use tauri::Manager;

mod close_notice;
mod discovery;
mod import;
mod instance;
mod keep_awake;
mod media_controls;
mod playback;
mod probe;
mod relay_sign_in;
mod server_process;
mod serving;
mod single_instance;
mod tray;
mod updater;
use close_notice::CloseNoticeState;
use discovery::Discovery;
use import::ImportState;
use instance::Instance;
use keep_awake::KeepAwake;
use media_controls::MediaControlsState;
use playback::PlaybackState;
use relay_sign_in::SignInState;
use server_process::ServerProcess;
use serving::{ProcessRunner, Serving, ServingState};
use updater::DesktopUpdate;

// Passed by the login item (tauri-plugin-autostart) so a launch at login
// comes up in the tray only. A server starting with the session has no one
// sitting in front of it yet; a window opening on every boot would be in
// the way. Ignored when there's no tray, since then the window is the only
// way in.
const BACKGROUND_ARG: &str = "--background";

/// The main window, built here rather than from tauri.conf.json ("create":
/// false) so a dev instance's title and webview storage are in place before
/// it opens (issue #336). On the defaults it's exactly the configured window.
fn build_main_window(app: &tauri::App) -> tauri::Result<()> {
  let instance = app.state::<Instance>();
  let config = &app.config().app.windows[0];
  let mut window =
    tauri::WebviewWindowBuilder::from_config(app.handle(), config)?.title(instance.window_title(&config.title));
  if let Some(dir) = instance.webview_data_dir() {
    window = window.data_directory(dir);
  }
  // tauri 2.13 renamed data_store_identifier to profile_identifier. On macOS
  // it's the same WKWebsiteDataStore id, so an instance keeps its session.
  // On Windows it would now also add a WebView2 profile inside the data
  // directory above and start that instance's storage afresh, so it stays
  // macOS-only, as before.
  if let Some(id) = instance.webview_store_id().filter(|_| cfg!(target_os = "macos")) {
    window = window.profile_identifier(id);
  }
  window.build()?;
  Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  // Settled before anything starts, since the server, the settings file and
  // the window all depend on it. A bad value stops a dev run here, before it
  // can fall back to the default instance's database.
  let instance = Instance::from_env(tauri::is_dev(), |name| std::env::var(name).ok()).unwrap_or_else(|e| panic!("{e}"));

  tauri::Builder::default()
    .plugin(tauri_plugin_dialog::init())
    // relay_sign_in.rs opens the system browser through it. Its script also
    // sends a webview link with target="_blank" to the browser, and
    // capabilities/default.json lets that open only Library health's
    // look-up links (#469): MusicBrainz, a Discogs search, Picard's site and
    // a running Picard's /openalbum on this computer. It also opens Apple's
    // Music guide, which the Music import links to, and Legato's own release
    // pages, where the update pill sends a .deb install (#129). Anything else
    // stays shut.
    .plugin(tauri_plugin_opener::init())
    // Only Rust calls it, through serving.rs's commands; capabilities/
    // default.json grants the webview none of its own.
    .plugin(tauri_plugin_autostart::init(
      tauri_plugin_autostart::MacosLauncher::LaunchAgent,
      Some(vec![BACKGROUND_ARG]),
    ))
    .manage(instance)
    .manage(ServerProcess(Mutex::new(None)))
    .manage(PlaybackState::new())
    .manage(MediaControlsState::default())
    .manage(SignInState::default())
    .manage(Discovery::default())
    .manage(ImportState::default())
    // The app's own updates (#129). updater.rs drives it from Rust, and
    // capabilities/default.json grants the webview none of its commands.
    .plugin(tauri_plugin_updater::Builder::new().build())
    .manage(DesktopUpdate::default())
    .setup(|app| {
      let background = std::env::args().any(|arg| arg == BACKGROUND_ARG);
      if cfg!(debug_assertions) {
        use tauri_plugin_log::{Target, TargetKind};
        // The plugin's own default targets, stdout and the app log dir,
        // except that an instance with its own data dir logs there (#344).
        let file = match app.state::<Instance>().log_dir() {
          Some(path) => TargetKind::Folder { path, file_name: None },
          None => TargetKind::LogDir { file_name: None },
        };
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .targets([Target::new(TargetKind::Stdout), Target::new(file)])
            .build(),
        )?;
      }

      // Before anything starts: a second launch on this data dir hands over
      // to the app already running and ends here (#562). After the log, so
      // a dev build's log says which.
      single_instance::claim(app, background);

      build_main_window(app)?;
      // After the window: on Windows, SMTC belongs to one.
      media_controls::install(app.handle());

      // Embed the server by default — it must start invisibly with the app,
      // not require a manually-launched second process. A look at Feishin,
      // a client that needs a separately run server, found the lack of this
      // exact behavior to be the load-bearing UX cost of a client-server
      // split.
      //
      // Installed whether or not the first start succeeds: a resume from the
      // tray can start the server later, and it must die with the app too.
      server_process::install_signal_handler(app.handle());
      let serving = Serving::start(ProcessRunner(app.handle().clone()));
      let settings_file = serving::settings_file(app.handle())?;
      app.manage(CloseNoticeState::new(&settings_file));
      app.manage(ServingState::new(serving, settings_file));

      match server_process::stream_activity_file(app.handle()) {
        Ok(activity_file) => {
          let handle = app.handle().clone();
          app.manage(keep_awake::spawn_worker(activity_file, move || {
            let state = handle.state::<ServingState>();
            (state.keep_awake.load(Ordering::Relaxed), state.is_serving())
          }));
        }
        Err(e) => log::error!("[keep-awake] {e}"),
      }

      // After the server: the first check runs on its own thread, and an
      // update it finds is only installed when someone asks.
      updater::start(app.handle());

      // The window starts hidden (tauri.conf.json, visible: false) so a
      // background launch never flashes it on screen.
      let has_tray = tray::install(app.handle());
      if !(background && has_tray) {
        tray::show_main_window(app.handle());
      }

      Ok(())
    })
    // Closing the window hides it; the server keeps serving, and the tray
    // brings the window back. Only with a tray, though: without one a
    // hidden window would leave no way back in, so close quits as before.
    // The first close on an install says so first (#552, close_notice.rs).
    .on_window_event(|window, event| {
      if let tauri::WindowEvent::CloseRequested { api, .. } = event {
        if window.app_handle().try_state::<tray::Tray>().is_some() {
          api.prevent_close();
          close_notice::close_requested(window.app_handle());
        }
      }
    })
    // A page that reloads takes a first-close notice it was showing with it.
    .on_page_load(|webview, payload| {
      if webview.label() == "main" && payload.event() == tauri::webview::PageLoadEvent::Started {
        close_notice::page_loading(webview.app_handle());
      }
    })
    .invoke_handler(tauri::generate_handler![
      playback::queue_enqueue,
      playback::queue_play,
      playback::queue_pause,
      playback::queue_stop,
      playback::queue_seek,
      playback::queue_skip,
      playback::queue_set_repeat,
      playback::queue_status,
      playback::queue_set_volume,
      playback::list_audio_devices,
      playback::queue_set_device,
      media_controls::media_controls_set_track,
      media_controls::media_controls_set_playback,
      media_controls::media_controls_clear,
      relay_sign_in::relay_sign_in,
      relay_sign_in::relay_sign_in_cancel,
      discovery::discovered_servers,
      probe::probe_server,
      serving::serving_settings,
      serving::set_launch_at_login,
      serving::set_keep_awake,
      serving::set_advertise_on_lan,
      close_notice::close_notice_shown,
      close_notice::close_notice_answer,
      updater::desktop_update,
      updater::desktop_update_restart,
      updater::update_check_settings,
      updater::set_update_check,
      import::import_read_folders,
      import::import_folders_only,
      import::import_upload,
      import::import_cancel,
    ])
    .build(tauri::generate_context!())
    .expect("error while building tauri application")
    .run(|app_handle, event| match event {
      tauri::RunEvent::Exit => {
        // First, so a launch from here on waits for the server to stop.
        single_instance::exiting(app_handle);
        if let Some(keep_awake) = app_handle.try_state::<KeepAwake>() {
          keep_awake.shutdown();
        }
        server_process::kill(&app_handle.state::<ServerProcess>());
      }
      // Clicking the Dock icon while the window is hidden.
      #[cfg(target_os = "macos")]
      tauri::RunEvent::Reopen { .. } => tray::show_main_window(app_handle),
      _ => {}
    });
}
