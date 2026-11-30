//! The first close (#552). Closing the window only hides it (#130), so
//! phones and other computers can go on playing, and nothing said so:
//! someone who closed the window believed they'd quit. So the first time a
//! close is asked for on an install, the window stays, and the webview says
//! what closing does, where Legato's icon is, and offers to quit instead
//! (src/shell/CloseNoticeDialog.tsx). Once either answer is chosen,
//! shell-settings.json remembers it, and every close after that hides
//! without a word, as before.
//!
//! A close request must never do nothing. The webview can only show the
//! notice if its page is loaded and listening, so the shell asks, and if
//! nothing has acknowledged within ANSWER_WAIT, it hides the window as it
//! always did and leaves the flag unset, so the notice gets another chance
//! at the next close. A second close while the notice is up answers it the
//! way Escape does: keep running.
//!
//! Quit from the tray menu and ⌘Q never come through here: they end the app
//! without a CloseRequested for the window.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use crate::serving::ShellSettings;
use crate::tray::{self, IconPlace};

/// Shell to webview: show the notice for this request. The payload is Ask.
pub const ASK_EVENT: &str = "close-notice://ask";
/// Shell to webview: the notice was answered by a second close; put it away.
pub const DISMISS_EVENT: &str = "close-notice://dismiss";

/// How long the webview has to acknowledge an ask before the window hides
/// anyway. A loaded page answers in a few milliseconds.
const ANSWER_WAIT: Duration = Duration::from_secs(1);

/// What a close request does.
#[derive(Debug, PartialEq, Eq)]
pub enum OnClose {
  /// Hide the window, as every close did before #552.
  Hide,
  /// Keep the window, and ask the webview to show the notice as request
  /// `id`. If it hasn't acknowledged within ANSWER_WAIT, hide anyway.
  Ask(u64),
  /// A second close while the notice was up: the same answer as its keep
  /// running button. Hide, put the notice away, and it has been answered.
  KeepRunning,
}

#[derive(Debug, PartialEq, Eq, Clone, Copy)]
enum Phase {
  Idle,
  /// Asked the webview; no acknowledgement yet.
  Asking(u64),
  /// The webview acknowledged, so the notice is on screen.
  Showing(u64),
}

/// The decision, kept apart from Tauri so it can be tested.
#[derive(Debug)]
pub struct CloseNotice {
  answered: bool,
  phase: Phase,
  last_id: u64,
  /// Where `answered` is remembered. None in tests that don't care.
  settings_file: Option<PathBuf>,
}

impl CloseNotice {
  /// As this install left it: answered or not, from shell-settings.json.
  pub fn load(settings_file: PathBuf) -> Self {
    let answered = ShellSettings::load(&settings_file).close_notice_answered;
    Self { answered, phase: Phase::Idle, last_id: 0, settings_file: Some(settings_file) }
  }

  pub fn close_requested(&mut self) -> OnClose {
    if self.answered {
      return OnClose::Hide;
    }
    match self.phase {
      Phase::Idle => {
        self.last_id += 1;
        self.phase = Phase::Asking(self.last_id);
        OnClose::Ask(self.last_id)
      }
      // Closed again before the webview said it had the notice: nobody has
      // seen it, so hide without remembering anything. A late
      // acknowledgement finds the ask gone and shows nothing.
      Phase::Asking(_) => {
        self.phase = Phase::Idle;
        OnClose::Hide
      }
      Phase::Showing(_) => {
        self.remember();
        OnClose::KeepRunning
      }
    }
  }

  /// The webview has ask `id` and is about to show it. False when it's too
  /// late: the wait ran out, or the window was closed again, and then the
  /// webview shows nothing, since the window may already be hidden.
  pub fn shown(&mut self, id: u64) -> bool {
    if self.phase == Phase::Asking(id) {
      self.phase = Phase::Showing(id);
      true
    } else {
      false
    }
  }

  /// The wait for ask `id` ran out. True when the window should hide now.
  pub fn wait_ran_out(&mut self, id: u64) -> bool {
    if self.phase == Phase::Asking(id) {
      self.phase = Phase::Idle;
      true
    } else {
      false
    }
  }

  /// The page is loading again, and a notice it was showing went with it.
  /// True when the window should hide: the close that asked for it still
  /// wants doing, and nobody answered, so nothing is remembered. An ask
  /// still waiting is left to its wait, since the new page never heard it.
  pub fn page_loading(&mut self) -> bool {
    if let Phase::Showing(_) = self.phase {
      self.phase = Phase::Idle;
      true
    } else {
      false
    }
  }

  /// Either of the notice's answers was chosen.
  pub fn answer(&mut self) {
    self.remember();
  }

  /// Once answered, every close after this one hides, in this run and the
  /// next. A file that can't be written costs only the next run's notice
  /// asking again.
  fn remember(&mut self) {
    self.answered = true;
    self.phase = Phase::Idle;
    if let Some(file) = &self.settings_file {
      if let Err(e) = ShellSettings::change(file, |settings| settings.close_notice_answered = true) {
        log::error!("[close-notice] {e}");
      }
    }
  }
}

/// Managed state.
pub struct CloseNoticeState(Mutex<CloseNotice>);

impl CloseNoticeState {
  pub fn new(settings_file: &Path) -> Self {
    Self(Mutex::new(CloseNotice::load(settings_file.to_path_buf())))
  }

  /// A poisoned lock counts as answered: hiding is what a close did before.
  fn with<T>(&self, fallback: T, f: impl FnOnce(&mut CloseNotice) -> T) -> T {
    self.0.lock().map(|mut notice| f(&mut notice)).unwrap_or(fallback)
  }
}

/// ASK_EVENT's payload. closeNotice.ts's Ask.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Ask {
  id: u64,
  place: IconPlace,
}

fn hide_main_window(app: &AppHandle) {
  if let Some(window) = app.get_webview_window("main") {
    let _ = window.hide();
  }
}

/// lib.rs's CloseRequested, once it has kept the window from closing. Only
/// called with a tray to come back through: without one, close quits.
pub fn close_requested(app: &AppHandle) {
  let Some(state) = app.try_state::<CloseNoticeState>() else {
    hide_main_window(app);
    return;
  };
  match state.with(OnClose::Hide, CloseNotice::close_requested) {
    OnClose::Hide => hide_main_window(app),
    OnClose::KeepRunning => {
      hide_main_window(app);
      let _ = app.emit_to("main", DISMISS_EVENT, ());
    }
    OnClose::Ask(id) => ask(app, id),
  }
}

fn ask(app: &AppHandle, id: u64) {
  // The wait has a thread of its own, so nothing the ask does, such as a
  // slow D-Bus on Linux, can hold the hide up.
  let waiting = app.clone();
  std::thread::spawn(move || {
    std::thread::sleep(ANSWER_WAIT);
    if waiting.state::<CloseNoticeState>().with(true, |notice| notice.wait_ran_out(id)) {
      log::warn!("[close-notice] the window didn't answer, so it was hidden without the notice; the next close asks again");
      hide_main_window(&waiting);
    }
  });

  let app = app.clone();
  std::thread::spawn(move || {
    let ask = Ask { id, place: tray::icon_place() };
    if let Err(e) = app.emit_to("main", ASK_EVENT, ask) {
      log::warn!("[close-notice] {e}");
    }
  });
}

/// The main window's page started loading.
pub fn page_loading(app: &AppHandle) {
  if let Some(state) = app.try_state::<CloseNoticeState>() {
    if state.with(false, CloseNotice::page_loading) {
      hide_main_window(app);
    }
  }
}

/// The webview has ask `id` in hand. It shows the notice only when this
/// says yes.
#[tauri::command]
pub fn close_notice_shown(state: tauri::State<'_, CloseNoticeState>, id: u64) -> bool {
  state.with(false, |notice| notice.shown(id))
}

/// The notice's answer: keep running, which hides the window, or quit.
/// Either way it's remembered, and closing never asks again.
#[tauri::command]
pub fn close_notice_answer(app: AppHandle, state: tauri::State<'_, CloseNoticeState>, quit: bool) {
  state.with((), CloseNotice::answer);
  if quit {
    // RunEvent::Exit's teardown, as the tray's Quit: the server's process
    // group stopped, keep-awake released.
    app.exit(0);
  } else {
    hide_main_window(&app);
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  fn unsaved() -> CloseNotice {
    CloseNotice { answered: false, phase: Phase::Idle, last_id: 0, settings_file: None }
  }

  fn temp_settings(name: &str) -> (PathBuf, PathBuf) {
    let dir = std::env::temp_dir().join(format!("legato-close-notice-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    (dir.clone(), dir.join("shell-settings.json"))
  }

  #[test]
  fn the_first_close_asks_and_every_close_after_an_answer_hides() {
    let mut notice = unsaved();
    let OnClose::Ask(id) = notice.close_requested() else { panic!("the first close didn't ask") };
    assert!(notice.shown(id));
    notice.answer();
    assert_eq!(notice.close_requested(), OnClose::Hide);
    assert_eq!(notice.close_requested(), OnClose::Hide);
  }

  #[test]
  fn a_second_close_while_the_notice_is_up_keeps_running_and_is_remembered() {
    let mut notice = unsaved();
    let OnClose::Ask(id) = notice.close_requested() else { panic!() };
    assert!(notice.shown(id));
    assert_eq!(notice.close_requested(), OnClose::KeepRunning);
    assert_eq!(notice.close_requested(), OnClose::Hide);
  }

  #[test]
  fn a_webview_that_never_answers_gets_the_window_hidden_and_another_chance() {
    let mut notice = unsaved();
    let OnClose::Ask(first) = notice.close_requested() else { panic!() };
    assert!(notice.wait_ran_out(first), "the window stayed open: the close did nothing");

    // Too late now: the window is hidden, so nothing may be shown in it.
    assert!(!notice.shown(first));

    // Nothing was remembered, so the next close asks again, as a new ask
    // that the old one's acknowledgement can't claim.
    let OnClose::Ask(second) = notice.close_requested() else { panic!("the notice didn't get another chance") };
    assert_ne!(first, second);
    assert!(!notice.shown(first));
    assert!(notice.shown(second));
    assert!(!notice.wait_ran_out(second), "the wait hid a window showing the notice");
  }

  #[test]
  fn closing_again_before_the_webview_answers_hides_without_remembering() {
    let mut notice = unsaved();
    let OnClose::Ask(id) = notice.close_requested() else { panic!() };
    assert_eq!(notice.close_requested(), OnClose::Hide);
    assert!(!notice.shown(id), "a late acknowledgement showed the notice in a hidden window");
    assert!(!notice.wait_ran_out(id), "already hidden");
    assert!(matches!(notice.close_requested(), OnClose::Ask(_)));
  }

  #[test]
  fn a_page_that_reloads_under_the_notice_hides_the_window_and_asks_next_time() {
    let mut notice = unsaved();
    assert!(!notice.page_loading(), "nothing to hide before any close");

    let OnClose::Ask(id) = notice.close_requested() else { panic!() };
    assert!(!notice.page_loading(), "an ask still waiting is left to its wait");
    assert!(notice.shown(id));
    assert!(notice.page_loading());
    assert!(matches!(notice.close_requested(), OnClose::Ask(_)));
  }

  #[test]
  fn the_answer_survives_a_relaunch() {
    let (dir, file) = temp_settings("relaunch");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(&file, r#"{ "keepAwake": true, "updateCheck": false }"#).unwrap();

    // An install that has been closing to the tray since before #552.
    let mut notice = CloseNotice::load(file.clone());
    let OnClose::Ask(id) = notice.close_requested() else { panic!("an existing install was never told") };
    assert!(notice.shown(id));
    notice.answer();

    let settings = ShellSettings::load(&file);
    assert!(settings.close_notice_answered);
    assert!(settings.keep_awake && !settings.update_check, "answering changed another setting");

    let mut relaunched = CloseNotice::load(file.clone());
    assert_eq!(relaunched.close_requested(), OnClose::Hide);
    std::fs::remove_dir_all(&dir).unwrap();
  }

  #[test]
  fn a_second_close_is_remembered_across_a_relaunch_and_a_wait_that_ran_out_is_not() {
    let (dir, file) = temp_settings("second-close");

    let mut notice = CloseNotice::load(file.clone());
    let OnClose::Ask(id) = notice.close_requested() else { panic!() };
    assert!(notice.wait_ran_out(id));
    assert!(!CloseNotice::load(file.clone()).answered, "a notice nobody saw was remembered");

    let OnClose::Ask(id) = notice.close_requested() else { panic!() };
    assert!(notice.shown(id));
    assert_eq!(notice.close_requested(), OnClose::KeepRunning);
    assert_eq!(CloseNotice::load(file.clone()).close_requested(), OnClose::Hide);
    std::fs::remove_dir_all(&dir).unwrap();
  }

  #[test]
  fn the_ask_names_the_place_for_the_webview() {
    let ask = Ask { id: 3, place: IconPlace::NotificationArea };
    assert_eq!(serde_json::to_value(ask).unwrap(), serde_json::json!({ "id": 3, "place": "notification-area" }));
  }
}
