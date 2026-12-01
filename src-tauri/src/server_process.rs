use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;

use tauri::{AppHandle, Manager};

use crate::instance::Instance;
use crate::serving::{self, ShellSettings};

pub struct ServerProcess(pub Mutex<Option<Child>>);

// Matches the directory layout the media binaries are staged in
// (src-tauri/binaries/<target-triple>/, by scripts/fetch-media-binaries.mjs
// for a local package and scripts/desktop-release.mjs for a release) and the
// Rust target triples Tauri itself uses for `externalBin`, so this needs no
// runtime platform detection: the triple is fixed at compile time for
// whichever binary is being built. None on a target no release is built
// for, which then finds ffmpeg and fpcalc on PATH.
const TARGET_TRIPLE: Option<&str> = if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
  Some("aarch64-apple-darwin")
} else if cfg!(all(target_os = "macos", target_arch = "x86_64")) {
  Some("x86_64-apple-darwin")
} else if cfg!(all(target_os = "windows", target_arch = "x86_64")) {
  Some("x86_64-pc-windows-msvc")
} else if cfg!(all(target_os = "linux", target_arch = "x86_64")) {
  Some("x86_64-unknown-linux-gnu")
} else if cfg!(all(target_os = "linux", target_arch = "aarch64")) {
  Some("aarch64-unknown-linux-gnu")
} else {
  None
};

// Dev-time only (`tauri::is_dev()` gates every call site): resolved
// relative to this crate's manifest dir, which is stable regardless of the
// process's runtime CWD. `npx tauri dev` has no bundled sidecar to run, so
// it spawns the server straight from source instead — see spawn() below
// and issue #103.
fn server_source_dir() -> PathBuf {
  PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../server")
}

// Locates the compiled server binary (scripts/build-server-sidecar.mjs, #103)
// in a packaged app. Two places, by how the bundle was made:
//
//   beside the app's own executable: where tauri.conf.json's
//   bundle.externalBin puts it (Tauri strips the target-triple suffix on
//   copy), and where a macOS release puts its signed copy through
//   bundle.macOS.files (#129, scripts/desktop-release.mjs).
//
//   <exe dir>/../libexec/<product>/ on Linux: where a Linux release puts it
//   (#129), in the .deb and the AppImage alike. linuxdeploy rewrites the
//   rpath of every dynamically linked ELF under the AppImage's usr/bin and
//   usr/lib, and that rewrite drops the segment a Bun-compiled binary keeps
//   its program in, so the server must sit where linuxdeploy doesn't look.
//   It also keeps a second legato-server off PATH beside a headless install.
//
// The real executable, not tauri::process::current_binary: inside an
// AppImage that answers with the .AppImage file itself, so the sidecar
// would be looked for beside the AppImage rather than in it.
fn resolve_sidecar_binary(app: &AppHandle) -> Result<PathBuf, String> {
  let current_exe = tauri::utils::platform::current_exe()
    .map_err(|e| format!("failed to resolve the running app's own binary path: {e}"))?;
  let dir = current_exe
    .parent()
    .ok_or_else(|| format!("running binary {current_exe:?} has no parent directory"))?;
  let candidates = sidecar_candidates(dir, &app.package_info().name);
  candidates.iter().find(|path| path.exists()).cloned().ok_or_else(|| {
    format!(
      "no legato-server sidecar at {candidates:?}. Was this app packaged with `tauri build` (not a bare `cargo build`)?"
    )
  })
}

fn sidecar_candidates(exe_dir: &Path, product_name: &str) -> Vec<PathBuf> {
  let binary_name = format!("legato-server{}", std::env::consts::EXE_SUFFIX);
  let mut candidates = vec![exe_dir.join(&binary_name)];
  if cfg!(target_os = "linux") {
    candidates.push(exe_dir.join("../libexec").join(product_name).join(&binary_name));
  }
  candidates
}

// Resolves a bundled ffmpeg/fpcalc binary from Tauri's packaged resources
// dir (staged into src-tauri/binaries/<target-triple>/ and wired in via
// tauri.conf.json's bundle.resources): Contents/Resources in a .app, the
// install dir on Windows, /usr/lib/legato in a .deb and the AppImage's own
// usr/lib/legato (#129 ships them on Linux too). Returns None whenever that
// binary isn't there, as in a `npx tauri dev` run on a checkout where nobody
// fetched them, so server/src/mediaBinaries.ts's fallback to PATH applies.
fn resolve_media_binary(app: &AppHandle, name: &str) -> Option<PathBuf> {
  let resource_dir = app.path().resource_dir().ok()?;
  let binary_name = format!("{name}{}", std::env::consts::EXE_SUFFIX);
  let path = resource_dir.join("binaries").join(TARGET_TRIPLE?).join(binary_name);
  path.exists().then_some(path)
}

/// Where the server records the last time it streamed audio (issue #130,
/// server/src/stream/activity.ts), for keep_awake.rs to read.
pub fn stream_activity_file(app: &AppHandle) -> Result<PathBuf, String> {
  Ok(app.state::<Instance>().data_dir(app)?.join("stream-activity"))
}

pub fn spawn(app: &AppHandle) -> Result<Child, String> {
  let instance = app.state::<Instance>();
  let data_dir = instance.data_dir(app)?;

  std::fs::create_dir_all(&data_dir)
    .map_err(|e| format!("failed to create app data dir {data_dir:?}: {e}"))?;

  log::info!("[server] spawning legato-server, port = {}, data dir = {data_dir:?}", instance.server_port);

  let mut cmd = if tauri::is_dev() {
    let mut c = Command::new("npm");
    c.args(["run", "start"]).current_dir(server_source_dir());
    c
  } else {
    let sidecar = resolve_sidecar_binary(app)?;
    log::info!("[server] using bundled sidecar: {sidecar:?}");
    Command::new(sidecar)
  };

  // A server that's only just starting hasn't streamed anything yet. Left
  // in place, the previous run's timestamp would have keep-awake hold the
  // machine up on resume or relaunch for a listener who already left.
  let activity_file = stream_activity_file(app)?;
  let _ = std::fs::remove_file(&activity_file);

  cmd
    .env("LEGATO_DATA_DIR", &data_dir)
    .env("LEGATO_PORT", instance.server_port.to_string())
    .env("LEGATO_STREAM_ACTIVITY_FILE", &activity_file)
    // Issue #110: the desktop app updates through the Tauri updater (#129),
    // so the server it spawns skips the release check and shows no notice.
    .env("LEGATO_INSTALL_CHANNEL", "desktop");

  stop_with_this_app(&mut cmd);

  // Issue #117: a headless server advertises itself over mDNS so clients
  // can find it, but this server goes wherever the laptop goes, and would
  // announce the machine's name on every network it joins, café Wi-Fi
  // included. So it's off unless Settings → serving turns it on (#315), and
  // LEGATO_MDNS in the app's own environment wins over the switch, so
  // `LEGATO_MDNS=on npx tauri dev` still advertises.
  let switched_on = ShellSettings::load(&serving::settings_file(app)?).advertise_on_lan;
  if let Some(value) = mdns_value(std::env::var_os(MDNS_VAR).is_some(), switched_on) {
    cmd.env(MDNS_VAR, value);
  }

  if let Some(ffmpeg_path) = resolve_media_binary(app, "ffmpeg") {
    log::info!("[server] using bundled ffmpeg: {ffmpeg_path:?}");
    cmd.env("LEGATO_FFMPEG_PATH", ffmpeg_path);
  }
  if let Some(fpcalc_path) = resolve_media_binary(app, "fpcalc") {
    log::info!("[server] using bundled fpcalc: {fpcalc_path:?}");
    cmd.env("LEGATO_FPCALC_PATH", fpcalc_path);
  }

  // In dev, `npm run start` forks through a shell into a second bun
  // process (npm -> sh -> bun) — killing just the direct Child leaves the
  // actual listening process orphaned and still bound to the port. In a
  // packaged build it's one process, but that process still forks its own
  // ffmpeg children for transcodes, which inherit whatever process group
  // it's in. Either way, put the whole tree in its own process group
  // (pgid == this pid) so it can be torn down as one unit on exit.
  // Unix-only; Windows needs a job-object equivalent, tracked as M10
  // cross-platform work.
  #[cfg(unix)]
  {
    use std::os::unix::process::CommandExt;
    cmd.process_group(0);
  }

  cmd.spawn().map_err(|e| {
    if tauri::is_dev() {
      format!("failed to spawn legato-server via npm (is npm on PATH?): {e}")
    } else {
      format!("failed to spawn legato-server sidecar: {e}")
    }
  })
}

pub const MDNS_VAR: &str = "LEGATO_MDNS";

/// What the server is given for LEGATO_MDNS: nothing when the app's own
/// environment sets it, which the server then inherits, or the switch.
fn mdns_value(set_by_environment: bool, switched_on: bool) -> Option<&'static str> {
  if set_by_environment {
    None
  } else if switched_on {
    Some("on")
  } else {
    Some("off")
  }
}

/// LEGATO_MDNS as the app's environment has it, for Settings to say the
/// switch can't change it. The server reads any value but "off" as on.
pub fn mdns_environment() -> Option<String> {
  std::env::var_os(MDNS_VAR).map(|value| value.to_string_lossy().trim().to_string())
}

/// Issue #315: a line down the running server's stdin, the pipe
/// stop_with_this_app() gives it, which server/src/stdinLifeline.ts reads.
/// Ok(false) when no server is running, which reads the settings file when
/// it next starts.
pub fn tell(state: &ServerProcess, line: &str) -> Result<bool, String> {
  let mut guard = state.0.lock().map_err(|_| "the server's state lock is poisoned".to_string())?;
  let Some(stdin) = guard.as_mut().and_then(|child| child.stdin.as_mut()) else {
    return Ok(false);
  };
  writeln!(stdin, "{line}")
    .and_then(|()| stdin.flush())
    .map_err(|e| format!("couldn't tell the server \"{line}\": {e}"))?;
  Ok(true)
}

/// Issue #373: the server stops once this app is gone, however it goes
/// (server/src/stdinLifeline.ts). Its stdin is a pipe of its own whose other
/// end stays in the Child that ServerProcess holds until kill() has stopped
/// it, so the kernel closes that end when this process dies, SIGKILL
/// included. `tauri dev` kills the app that way to rebuild, and a crash or a
/// force-quit never reaches kill() either. Without this the server would
/// keep its port, in a process group that nothing else signals.
fn stop_with_this_app(cmd: &mut Command) {
  cmd.stdin(Stdio::piped()).env("LEGATO_EXIT_ON_STDIN_CLOSE", "1");
}

/// `tauri::RunEvent::Exit` only fires on a Tauri-driven graceful shutdown
/// (last window closed, `app.exit()`), not on an external SIGTERM/SIGINT
/// delivered straight to the OS process (force-quit, `killall`, a shutdown
/// script) — that default-terminates the process before Tauri's own event
/// loop gets a chance to run any cleanup. Install a real signal handler so
/// the embedded server dies with the app either way.
pub fn install_signal_handler(app: &AppHandle) {
  let handle = app.clone();
  let _ = ctrlc::set_handler(move || {
    log::info!("[server] received termination signal, cleaning up");
    kill(&handle.state::<ServerProcess>());
    std::process::exit(0);
  });
}

pub fn kill(state: &ServerProcess) {
  if let Ok(mut guard) = state.0.lock() {
    if let Some(mut child) = guard.take() {
      log::info!("[server] terminating legato-server process group");

      #[cfg(unix)]
      {
        // SIGTERM the whole process group first (the server and any
        // ffmpeg children it spawns all share it, see spawn() above), then
        // fall back to SIGKILL if anything's still alive after a short
        // grace period.
        let pgid = child.id() as i32;
        let _ = Command::new("kill").args(["-TERM", "--", &format!("-{pgid}")]).status();
        std::thread::sleep(std::time::Duration::from_millis(500));
        let _ = Command::new("kill").args(["-KILL", "--", &format!("-{pgid}")]).status();
      }
      #[cfg(not(unix))]
      {
        let _ = child.kill();
      }

      let _ = child.wait();
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn the_sidecar_is_looked_for_beside_the_app_first() {
    let candidates = sidecar_candidates(Path::new("/opt/legato/usr/bin"), "legato");
    let beside = format!("/opt/legato/usr/bin/legato-server{}", std::env::consts::EXE_SUFFIX);
    assert_eq!(candidates[0], PathBuf::from(beside));
  }

  #[test]
  fn a_linux_release_keeps_it_in_libexec() {
    let candidates = sidecar_candidates(Path::new("/tmp/.mount_legato/usr/bin"), "legato");
    if cfg!(target_os = "linux") {
      assert_eq!(candidates.len(), 2);
      assert_eq!(candidates[1], PathBuf::from("/tmp/.mount_legato/usr/bin/../libexec/legato/legato-server"));
    } else {
      assert_eq!(candidates.len(), 1);
    }
  }

  #[test]
  fn the_server_advertises_only_when_switched_on_unless_the_environment_says() {
    assert_eq!(mdns_value(false, false), Some("off"));
    assert_eq!(mdns_value(false, true), Some("on"));
    // Inherited as it's set, whatever the switch says.
    assert_eq!(mdns_value(true, false), None);
    assert_eq!(mdns_value(true, true), None);
  }

  // #315: the switch reaches a running server down its stdin, a line at a
  // time, without closing the pipe the lifeline watches.
  #[cfg(unix)]
  #[test]
  fn a_running_server_is_told_down_its_stdin() {
    use std::io::{BufRead, BufReader};
    let state = ServerProcess(Mutex::new(None));
    assert_eq!(tell(&state, "mdns on"), Ok(false), "no server to tell");

    let mut cmd = Command::new("sh");
    cmd.args(["-c", r#"while read -r line; do echo "got $line"; done; echo ended"#]);
    cmd.stdout(Stdio::piped());
    stop_with_this_app(&mut cmd);
    let mut child = cmd.spawn().unwrap();
    let mut out = BufReader::new(child.stdout.take().unwrap());
    *state.0.lock().unwrap() = Some(child);

    assert_eq!(tell(&state, "mdns on"), Ok(true));
    assert_eq!(tell(&state, "mdns off"), Ok(true));
    let mut said = String::new();
    out.read_line(&mut said).unwrap();
    out.read_line(&mut said).unwrap();
    assert_eq!(said, "got mdns on\ngot mdns off\n");

    let mut child = state.0.lock().unwrap().take().unwrap();
    drop(child.stdin.take());
    said.clear();
    out.read_line(&mut said).unwrap();
    assert_eq!(said, "ended\n");
    assert!(child.wait().unwrap().success());
  }

  // The shell's half of #373's lifeline: each server gets the variable and a
  // pipe of its own, which closes only when its Child lets go of it.
  #[cfg(unix)]
  #[test]
  fn each_server_gets_a_stdin_of_its_own_that_ends_with_its_child() {
    use std::io::Read;
    let spawn = || {
      let mut cmd = Command::new("sh");
      cmd.args(["-c", r#"echo "$LEGATO_EXIT_ON_STDIN_CLOSE"; cat >/dev/null; echo ended"#]);
      cmd.stdout(Stdio::piped());
      stop_with_this_app(&mut cmd);
      cmd.spawn().unwrap()
    };
    let mut first = spawn();
    let mut second = spawn();

    // What the kernel does to a killed app's end of the pipe.
    drop(first.stdin.take());
    let mut said = String::new();
    first.stdout.take().unwrap().read_to_string(&mut said).unwrap();
    assert_eq!(said, "1\nended\n");
    assert!(first.wait().unwrap().success());

    // The other server's pipe is still open: it hasn't seen an end.
    std::thread::sleep(std::time::Duration::from_millis(200));
    assert!(second.try_wait().unwrap().is_none(), "the second server's stdin ended with the first's");
    drop(second.stdin.take());
    assert!(second.wait().unwrap().success());
  }
}
