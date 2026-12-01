//! The lock behind single_instance.rs: which launch on a data dir runs, and
//! the line from a later launch to the one that does. Apart from Tauri's
//! async runtime on Windows, nothing here needs the app, so the decision is
//! tested without a window.

use std::io;
use std::path::Path;
#[cfg(any(unix, test))]
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use crate::instance::fnv1a_128;

pub use platform::{Held, Listening};

/// How long a launch waits for the running app to answer, or to finish
/// exiting, before it runs anyway. Exiting stops the server first, which
/// takes about a second.
pub const PATIENCE: Duration = Duration::from_secs(10);

/// Between tries while the running app is exiting or isn't listening yet.
const RETRY: Duration = Duration::from_millis(100);

/// How long one request waits for its answer, and the running app for the
/// request once a launch has connected.
const ANSWER_WAIT: Duration = Duration::from_secs(2);

/// Longer than any request or answer, so a connection that sends something
/// else can't keep the running app reading.
const MAX_LINE: u64 = 64;

#[cfg(unix)]
const LOCK_FILE: &str = "desktop.lock";
#[cfg(any(unix, test))]
const SOCKET_FILE: &str = "desktop.sock";

/// sockaddr_un's path holds 104 bytes on macOS and 108 on Linux, its NUL
/// included, so the smaller of the two for both.
#[cfg(any(unix, test))]
const SUN_PATH_MAX: usize = 104;

/// What a launch asks of the app already running on its data dir.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Request {
  /// Show the window: unhide, unminimise, focus.
  Show,
  /// A launch at login (`--background`) found Legato already running, so
  /// there's no window to bring up.
  StayHidden,
}

impl Request {
  pub fn for_launch(background: bool) -> Self {
    if background {
      Request::StayHidden
    } else {
      Request::Show
    }
  }

  fn line(self) -> &'static str {
    match self {
      Request::Show => "show",
      Request::StayHidden => "stay-hidden",
    }
  }

  /// Anything but stay-hidden shows the window, so a request a later
  /// version adds still brings the window up in this one.
  fn parse(line: &str) -> Self {
    if line.trim() == Request::StayHidden.line() {
      Request::StayHidden
    } else {
      Request::Show
    }
  }
}

/// The running app's answer.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Answer {
  /// It has the request, so the launch that asked can end.
  Taken,
  /// It's on its way out, so the launch that asked waits and then runs.
  Exiting,
}

impl Answer {
  fn line(self) -> &'static str {
    match self {
      Answer::Taken => "taken",
      Answer::Exiting => "exiting",
    }
  }

  fn parse(line: &str) -> io::Result<Self> {
    match line.trim() {
      "taken" => Ok(Answer::Taken),
      "exiting" => Ok(Answer::Exiting),
      other => Err(io::Error::new(io::ErrorKind::InvalidData, format!("unexpected answer {other:?}"))),
    }
  }
}

/// The running app's side: what it answers a request with, and whether it
/// acts on it.
fn answer(exiting: &AtomicBool, line: &str, on_request: &(dyn Fn(Request) + Send + Sync)) -> Answer {
  if exiting.load(Ordering::SeqCst) {
    return Answer::Exiting;
  }
  on_request(Request::parse(line));
  Answer::Taken
}

/// How a launch goes.
pub enum Launch<H> {
  /// No other app runs on this data dir. This one runs, and holds H for as
  /// long as it does.
  First(H),
  /// The app already running on this data dir took the request. This one
  /// ends.
  HandedOver,
  /// It couldn't tell, so this one runs, as every launch did before #562.
  /// Why, for the log.
  Unchecked(String),
}

/// The lock and the line to whoever holds it.
trait DataDirLock {
  type Held;
  /// Takes the lock and starts listening, or None while another app holds
  /// it.
  fn try_take(&self) -> io::Result<Option<Self::Held>>;
  /// Asks the app that holds the lock.
  fn ask(&self, request: Request) -> io::Result<Answer>;
}

/// Settles this launch on `dir`.
pub fn launch_on(dir: &Path, request: Request, patience: Duration) -> Launch<Held> {
  launch(&platform::Lock::new(dir), request, patience)
}

/// The decision. Another app holding the lock may be starting and not
/// listening yet, exiting, or gone since, so anything but its yes means try
/// again, until `patience` runs out.
fn launch<L: DataDirLock>(lock: &L, request: Request, patience: Duration) -> Launch<L::Held> {
  let deadline = Instant::now() + patience;
  loop {
    match lock.try_take() {
      Ok(Some(held)) => return Launch::First(held),
      Ok(None) => {}
      Err(e) => return Launch::Unchecked(format!("couldn't take the lock: {e}")),
    }
    let why = match lock.ask(request) {
      Ok(Answer::Taken) => return Launch::HandedOver,
      Ok(Answer::Exiting) => "it was still exiting".to_string(),
      Err(e) => format!("it didn't answer ({e})"),
    };
    if Instant::now() >= deadline {
      return Launch::Unchecked(format!("another Legato holds this data dir, but {why} after {patience:?}"));
    }
    std::thread::sleep(RETRY);
  }
}

/// Where the socket goes: beside the lock, unless that path is too long for
/// a socket, as a dev instance's deep in a checkout can be. Then a name made
/// from the data dir in `fallback`, which every launch on that data dir
/// works out the same way.
#[cfg(any(unix, test))]
fn socket_path(dir: &Path, fallback: impl FnOnce() -> PathBuf) -> PathBuf {
  let beside = dir.join(SOCKET_FILE);
  if beside.as_os_str().len() < SUN_PATH_MAX {
    return beside;
  }
  fallback().join(format!("legato-{:016x}.sock", fnv1a_128(dir.as_os_str().as_encoded_bytes()) as u64))
}

/// The user's own runtime dir on Linux, which only they can write to, or
/// the temp dir, which on macOS is the user's own too.
#[cfg(unix)]
fn fallback_socket_dir() -> PathBuf {
  std::env::var_os("XDG_RUNTIME_DIR").map(PathBuf::from).filter(|dir| dir.is_absolute()).unwrap_or_else(std::env::temp_dir)
}

/// The Windows pipe for a data dir. Windows paths ignore case, so the name
/// does too.
#[cfg(any(windows, test))]
fn pipe_name(dir: &Path) -> String {
  let key = dir.to_string_lossy().to_lowercase();
  format!(r"\\.\pipe\legato-desktop-{:032x}", fnv1a_128(key.as_bytes()))
}

/// macOS and Linux: an flock on the data dir's desktop.lock, and a Unix
/// socket beside it that the app holding the lock listens on.
#[cfg(unix)]
mod platform {
  use std::fs::{File, OpenOptions};
  use std::io::{self, BufRead, BufReader, Read, Write};
  use std::os::unix::fs::MetadataExt;
  use std::os::unix::io::AsRawFd;
  use std::os::unix::net::{UnixListener, UnixStream};
  use std::path::{Path, PathBuf};
  use std::sync::atomic::{AtomicBool, Ordering};
  use std::sync::Arc;

  use super::{answer, Answer, DataDirLock, Request, ANSWER_WAIT, LOCK_FILE, MAX_LINE, RETRY};

  pub struct Lock {
    dir: PathBuf,
    socket: PathBuf,
  }

  impl Lock {
    pub fn new(dir: &Path) -> Self {
      Self { dir: dir.to_path_buf(), socket: super::socket_path(dir, super::fallback_socket_dir) }
    }
  }

  /// The lock, and the socket made under it, not yet served.
  pub struct Held {
    lock: File,
    listener: UnixListener,
    socket: PathBuf,
  }

  fn at(path: &Path, e: io::Error) -> io::Error {
    io::Error::new(e.kind(), format!("{}: {e}", path.display()))
  }

  impl DataDirLock for Lock {
    type Held = Held;

    fn try_take(&self) -> io::Result<Option<Held>> {
      std::fs::create_dir_all(&self.dir).map_err(|e| at(&self.dir, e))?;
      let path = self.dir.join(LOCK_FILE);
      let lock =
        OpenOptions::new().read(true).write(true).create(true).truncate(false).open(&path).map_err(|e| at(&path, e))?;
      // The kernel lets go of it when the process ends, however it ends.
      // SAFETY: flock only reads the descriptor, which `lock` keeps open.
      if unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
        let e = io::Error::last_os_error();
        return if e.kind() == io::ErrorKind::WouldBlock { Ok(None) } else { Err(at(&path, e)) };
      }
      // With the lock held nothing else listens here, so a socket file is
      // one an app left behind when it didn't exit cleanly. An error drops
      // `lock`, which lets it go.
      match std::fs::remove_file(&self.socket) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(at(&self.socket, e)),
        _ => {}
      }
      let listener = UnixListener::bind(&self.socket).map_err(|e| at(&self.socket, e))?;
      Ok(Some(Held { lock, listener, socket: self.socket.clone() }))
    }

    fn ask(&self, request: Request) -> io::Result<Answer> {
      // Only a socket this user made: in the temp dir, another user could
      // have made one by the same name.
      // SAFETY: getuid has no preconditions and can't fail.
      if std::fs::metadata(&self.socket)?.uid() != unsafe { libc::getuid() } {
        return Err(io::Error::new(io::ErrorKind::PermissionDenied, "the socket belongs to another user"));
      }
      let mut stream = UnixStream::connect(&self.socket)?;
      stream.set_read_timeout(Some(ANSWER_WAIT))?;
      stream.set_write_timeout(Some(ANSWER_WAIT))?;
      writeln!(stream, "{}", request.line())?;
      let mut line = String::new();
      BufReader::new(stream.take(MAX_LINE)).read_line(&mut line)?;
      Answer::parse(&line)
    }
  }

  /// Serving the socket, with the lock held, until dropped.
  pub struct Listening {
    exiting: Arc<AtomicBool>,
    stop: Arc<AtomicBool>,
    socket: PathBuf,
    _lock: File,
  }

  impl Held {
    /// Answers on a thread of its own, so a launch hears back even while the
    /// app's main thread is busy.
    pub fn listen(
      self,
      exiting: Arc<AtomicBool>,
      on_request: impl Fn(Request) + Send + Sync + 'static,
    ) -> io::Result<Listening> {
      let Held { lock, listener, socket } = self;
      let stop = Arc::new(AtomicBool::new(false));
      let (thread_stop, thread_exiting) = (stop.clone(), exiting.clone());
      std::thread::Builder::new().name("single-instance".into()).spawn(move || {
        for stream in listener.incoming() {
          if thread_stop.load(Ordering::SeqCst) {
            break;
          }
          match stream {
            Ok(stream) => serve(stream, &thread_exiting, &on_request),
            // Out of descriptors, say. Not a reason to spin.
            Err(_) => std::thread::sleep(RETRY),
          }
        }
      })?;
      Ok(Listening { exiting, stop, socket, _lock: lock })
    }
  }

  fn serve(stream: UnixStream, exiting: &AtomicBool, on_request: &(dyn Fn(Request) + Send + Sync)) {
    let _ = stream.set_read_timeout(Some(ANSWER_WAIT));
    let _ = stream.set_write_timeout(Some(ANSWER_WAIT));
    let mut line = String::new();
    if BufReader::new((&stream).take(MAX_LINE)).read_line(&mut line).is_err() {
      return;
    }
    let reply = answer(exiting, &line, on_request);
    let _ = writeln!(&mut &stream, "{}", reply.line());
  }

  impl Drop for Listening {
    fn drop(&mut self) {
      // Anyone who asks from here on hears that this app is exiting.
      self.exiting.store(true, Ordering::SeqCst);
      // Wakes the thread so it stops, which closes the socket.
      self.stop.store(true, Ordering::SeqCst);
      let _ = UnixStream::connect(&self.socket);
      let _ = std::fs::remove_file(&self.socket);
      // `_lock` goes last, and the flock with it.
    }
  }
}

/// Windows: the first instance of a named pipe named after the data dir.
/// Creating it fails while another app holds it, and it goes with that
/// app's process however it ends.
#[cfg(windows)]
mod platform {
  use std::io;
  use std::path::Path;
  use std::sync::atomic::{AtomicBool, Ordering};
  use std::sync::Arc;
  use std::time::Duration;

  use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
  use tokio::net::windows::named_pipe::{ClientOptions, NamedPipeServer, ServerOptions};

  use super::{answer, Answer, DataDirLock, Request, ANSWER_WAIT, MAX_LINE};

  // winerror.h
  const ERROR_ACCESS_DENIED: i32 = 5;
  const ERROR_PIPE_BUSY: i32 = 231;

  pub struct Lock {
    pipe: String,
  }

  impl Lock {
    pub fn new(dir: &Path) -> Self {
      Self { pipe: super::pipe_name(dir) }
    }
  }

  /// The pipe's first instance, not yet served.
  pub struct Held {
    server: NamedPipeServer,
    pipe: String,
  }

  impl DataDirLock for Lock {
    type Held = Held;

    fn try_take(&self) -> io::Result<Option<Held>> {
      // Inside the runtime that will serve it, which a pipe registers with.
      let created = tauri::async_runtime::block_on(async {
        ServerOptions::new().first_pipe_instance(true).reject_remote_clients(true).create(&self.pipe)
      });
      match created {
        Ok(server) => Ok(Some(Held { server, pipe: self.pipe.clone() })),
        // FILE_FLAG_FIRST_PIPE_INSTANCE: the pipe exists, so another app
        // holds it.
        Err(e) if e.raw_os_error() == Some(ERROR_ACCESS_DENIED) => Ok(None),
        Err(e) => Err(io::Error::new(e.kind(), format!("{}: {e}", self.pipe))),
      }
    }

    fn ask(&self, request: Request) -> io::Result<Answer> {
      tauri::async_runtime::block_on(async {
        let asked = tokio::time::timeout(ANSWER_WAIT, async {
          let mut client = loop {
            match ClientOptions::new().open(&self.pipe) {
              Ok(client) => break client,
              // Every instance is busy with another launch's request.
              Err(e) if e.raw_os_error() == Some(ERROR_PIPE_BUSY) => tokio::time::sleep(Duration::from_millis(20)).await,
              Err(e) => return Err(e),
            }
          };
          client.write_all(format!("{}\n", request.line()).as_bytes()).await?;
          let mut line = String::new();
          BufReader::new((&mut client).take(MAX_LINE)).read_line(&mut line).await?;
          Answer::parse(&line)
        })
        .await;
        asked.unwrap_or_else(|_| Err(io::Error::new(io::ErrorKind::TimedOut, "no answer")))
      })
    }
  }

  /// Serving the pipe, and so holding it, until dropped.
  pub struct Listening {
    exiting: Arc<AtomicBool>,
    task: tauri::async_runtime::JoinHandle<()>,
  }

  impl Held {
    /// Answers on the async runtime's threads, so a launch hears back even
    /// while the app's main thread is busy.
    pub fn listen(
      self,
      exiting: Arc<AtomicBool>,
      on_request: impl Fn(Request) + Send + Sync + 'static,
    ) -> io::Result<Listening> {
      let Held { mut server, pipe } = self;
      let task_exiting = exiting.clone();
      let task = tauri::async_runtime::spawn(async move {
        loop {
          let connected = server.connect().await;
          // The next instance before this one is served, so the pipe never
          // goes missing, and nobody else can take it, while this app runs.
          let next = match ServerOptions::new().reject_remote_clients(true).create(&pipe) {
            Ok(next) => next,
            Err(e) => {
              log::error!("[single-instance] stopped listening for another launch: {e}");
              return;
            }
          };
          let current = std::mem::replace(&mut server, next);
          if connected.is_ok() {
            serve(current, &task_exiting, &on_request).await;
          }
        }
      });
      Ok(Listening { exiting, task })
    }
  }

  async fn serve(mut pipe: NamedPipeServer, exiting: &AtomicBool, on_request: &(dyn Fn(Request) + Send + Sync)) {
    let mut line = String::new();
    let read = tokio::time::timeout(ANSWER_WAIT, BufReader::new((&mut pipe).take(MAX_LINE)).read_line(&mut line)).await;
    if !matches!(read, Ok(Ok(_))) {
      return;
    }
    let reply = answer(exiting, &line, on_request);
    if pipe.write_all(format!("{}\n", reply.line()).as_bytes()).await.is_ok() {
      // Closing a pipe can throw away what the other end hasn't read yet,
      // so wait for the launch to hang up first.
      let _ = tokio::time::timeout(ANSWER_WAIT, pipe.read(&mut [0u8; 1])).await;
    }
  }

  impl Drop for Listening {
    fn drop(&mut self) {
      // Anyone who asks from here on hears that this app is exiting.
      self.exiting.store(true, Ordering::SeqCst);
      // Closes the pipe, which lets the next launch take it.
      self.task.abort();
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::cell::RefCell;
  use std::collections::VecDeque;

  #[derive(Clone, Copy)]
  enum LockIs {
    Free,
    Busy,
    Broken,
  }

  #[derive(Clone, Copy)]
  enum Reply {
    Taken,
    Exiting,
    /// Nothing listening.
    Gone,
    /// Connected, and no answer came.
    Silent,
  }

  /// A lock whose every answer is scripted. Past the end of a script, the
  /// last entry repeats.
  struct Scripted {
    takes: RefCell<VecDeque<LockIs>>,
    replies: RefCell<VecDeque<Reply>>,
    asked: RefCell<Vec<Request>>,
  }

  impl Scripted {
    fn new(takes: &[LockIs], replies: &[Reply]) -> Self {
      Self { takes: script(takes), replies: script(replies), asked: RefCell::new(vec![]) }
    }
  }

  fn script<T: Copy>(entries: &[T]) -> RefCell<VecDeque<T>> {
    RefCell::new(entries.iter().copied().collect())
  }

  fn next<T: Copy>(script: &RefCell<VecDeque<T>>) -> T {
    let mut script = script.borrow_mut();
    if script.len() > 1 {
      script.pop_front().unwrap()
    } else {
      *script.front().expect("nothing scripted")
    }
  }

  impl DataDirLock for Scripted {
    type Held = ();

    fn try_take(&self) -> io::Result<Option<()>> {
      match next(&self.takes) {
        LockIs::Free => Ok(Some(())),
        LockIs::Busy => Ok(None),
        LockIs::Broken => Err(io::ErrorKind::PermissionDenied.into()),
      }
    }

    fn ask(&self, request: Request) -> io::Result<Answer> {
      self.asked.borrow_mut().push(request);
      match next(&self.replies) {
        Reply::Taken => Ok(Answer::Taken),
        Reply::Exiting => Ok(Answer::Exiting),
        Reply::Gone => Err(io::ErrorKind::NotFound.into()),
        Reply::Silent => Err(io::ErrorKind::TimedOut.into()),
      }
    }
  }

  const SOON: Duration = Duration::from_secs(5);

  #[test]
  fn with_nothing_running_this_launch_runs() {
    let lock = Scripted::new(&[LockIs::Free], &[Reply::Gone]);
    assert!(matches!(launch(&lock, Request::Show, SOON), Launch::First(())));
    assert!(lock.asked.borrow().is_empty(), "asked when nobody was there");
  }

  #[test]
  fn beside_a_running_app_this_launch_hands_over_and_ends() {
    let lock = Scripted::new(&[LockIs::Busy], &[Reply::Taken]);
    assert!(matches!(launch(&lock, Request::Show, SOON), Launch::HandedOver));
    assert_eq!(*lock.asked.borrow(), vec![Request::Show]);
  }

  #[test]
  fn a_launch_at_login_hands_over_without_asking_for_the_window() {
    assert_eq!(Request::for_launch(true), Request::StayHidden);
    assert_eq!(Request::for_launch(false), Request::Show);
    let lock = Scripted::new(&[LockIs::Busy], &[Reply::Taken]);
    assert!(matches!(launch(&lock, Request::StayHidden, SOON), Launch::HandedOver));
    assert_eq!(*lock.asked.borrow(), vec![Request::StayHidden]);
  }

  #[test]
  fn a_launch_while_the_app_exits_waits_for_it_and_then_runs() {
    // Exiting; then its socket gone but the lock not yet; then free.
    let lock = Scripted::new(&[LockIs::Busy, LockIs::Busy, LockIs::Free], &[Reply::Exiting, Reply::Gone]);
    assert!(matches!(launch(&lock, Request::Show, SOON), Launch::First(())));
    assert_eq!(lock.asked.borrow().len(), 2);
  }

  #[test]
  fn a_launch_beside_an_app_still_starting_hands_over_once_it_listens() {
    let lock = Scripted::new(&[LockIs::Busy], &[Reply::Gone, Reply::Gone, Reply::Taken]);
    assert!(matches!(launch(&lock, Request::Show, SOON), Launch::HandedOver));
  }

  #[test]
  fn an_app_that_never_answers_doesnt_keep_this_launch_from_running() {
    let patience = Duration::from_millis(300);
    let started = Instant::now();
    let lock = Scripted::new(&[LockIs::Busy], &[Reply::Silent]);
    let Launch::Unchecked(why) = launch(&lock, Request::Show, patience) else {
      panic!("this launch was refused, or handed over to an app that never answered")
    };
    assert!(started.elapsed() < SOON, "waited {:?}", started.elapsed());
    assert!(why.contains("didn't answer"), "{why}");

    let lock = Scripted::new(&[LockIs::Busy], &[Reply::Exiting]);
    let Launch::Unchecked(why) = launch(&lock, Request::Show, patience) else {
      panic!("an app that never finished exiting kept this launch from running")
    };
    assert!(why.contains("exiting"), "{why}");
  }

  #[test]
  fn a_lock_that_cant_be_taken_runs_as_before() {
    let lock = Scripted::new(&[LockIs::Broken], &[Reply::Gone]);
    assert!(matches!(launch(&lock, Request::Show, SOON), Launch::Unchecked(_)));
    assert!(lock.asked.borrow().is_empty());
  }

  #[test]
  fn the_running_app_takes_a_request_unless_its_exiting() {
    let seen = std::sync::Mutex::new(vec![]);
    let record = |request| seen.lock().unwrap().push(request);
    let running = AtomicBool::new(false);
    assert_eq!(answer(&running, "show\n", &record), Answer::Taken);
    assert_eq!(answer(&running, "stay-hidden\n", &record), Answer::Taken);
    // A request from a later version still shows the window.
    assert_eq!(answer(&running, "show-and-play\n", &record), Answer::Taken);
    assert_eq!(*seen.lock().unwrap(), vec![Request::Show, Request::StayHidden, Request::Show]);

    let exiting = AtomicBool::new(true);
    assert_eq!(answer(&exiting, "show\n", &record), Answer::Exiting);
    assert_eq!(seen.lock().unwrap().len(), 3, "an app on its way out acted on a request");
  }

  #[test]
  fn requests_and_answers_read_back() {
    for request in [Request::Show, Request::StayHidden] {
      assert_eq!(Request::parse(&format!("{}\n", request.line())), request);
    }
    for reply in [Answer::Taken, Answer::Exiting] {
      assert_eq!(Answer::parse(&format!("{}\n", reply.line())).unwrap(), reply);
    }
    assert!(Answer::parse("").is_err(), "a connection closed without an answer counted as one");
  }

  #[test]
  fn a_socket_path_too_long_for_a_socket_goes_elsewhere() {
    let fallback = || PathBuf::from("/run/user/1000");
    let short = Path::new("/home/someone/.local/share/fm.legato.app");
    assert_eq!(socket_path(short, fallback), short.join(SOCKET_FILE));

    let long = PathBuf::from(format!("/home/someone/{}/scratch.local/instance", "a".repeat(80)));
    let moved = socket_path(&long, fallback);
    assert_eq!(moved.parent(), Some(Path::new("/run/user/1000")));
    assert!(moved.to_string_lossy().contains("/legato-"), "{moved:?}");
    assert!(moved.as_os_str().len() < SUN_PATH_MAX);
    assert_eq!(moved, socket_path(&long, fallback), "two launches on one data dir looked in different places");
    let other = PathBuf::from(format!("/home/someone/{}/scratch.local/other", "a".repeat(80)));
    assert_ne!(socket_path(&other, fallback), moved);
  }

  #[test]
  fn each_data_dir_gets_a_pipe_of_its_own() {
    let default = pipe_name(Path::new(r"C:\Users\someone\AppData\Roaming\fm.legato.app"));
    assert!(default.starts_with(r"\\.\pipe\legato-desktop-"), "{default}");
    assert_eq!(default, pipe_name(Path::new(r"c:\users\someone\appdata\roaming\fm.legato.app")));
    assert_ne!(default, pipe_name(Path::new(r"C:\src\legato\scratch.local\instance")));
  }

  /// This platform's real lock, with two launches in one test process. An
  /// flock belongs to an open of the lock file and a pipe's first instance
  /// to its handle, so a second launch in the same process is refused as one
  /// in another process would be.
  mod real_lock {
    use super::super::*;
    use super::SOON;
    use std::sync::mpsc;
    use std::sync::Arc;

    fn data_dir(name: &str) -> PathBuf {
      let dir = std::env::temp_dir().join(format!("legato-single-instance-{name}-{}", std::process::id()));
      let _ = std::fs::remove_dir_all(&dir);
      dir
    }

    fn run(dir: &Path) -> (Listening, mpsc::Receiver<Request>, Arc<AtomicBool>) {
      let Launch::First(held) = launch_on(dir, Request::Show, SOON) else {
        panic!("the first launch on {dir:?} didn't run")
      };
      let (tx, rx) = mpsc::channel();
      let exiting = Arc::new(AtomicBool::new(false));
      let listening = held.listen(exiting.clone(), move |request| tx.send(request).unwrap()).unwrap();
      (listening, rx, exiting)
    }

    #[test]
    fn a_second_launch_on_the_same_data_dir_hands_over() {
      let dir = data_dir("same");
      let (_running, requests, _) = run(&dir);

      assert!(matches!(launch_on(&dir, Request::Show, SOON), Launch::HandedOver));
      assert_eq!(requests.recv_timeout(SOON).unwrap(), Request::Show);
      assert!(matches!(launch_on(&dir, Request::StayHidden, SOON), Launch::HandedOver));
      assert_eq!(requests.recv_timeout(SOON).unwrap(), Request::StayHidden);
      let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn launches_on_different_data_dirs_both_run() {
      let (one, two) = (data_dir("one"), data_dir("two"));
      let (_first, first_requests, _) = run(&one);
      let (_second, _, _) = run(&two);
      assert!(first_requests.try_recv().is_err(), "the other data dir's launch was handed over");
      let _ = std::fs::remove_dir_all(&one);
      let _ = std::fs::remove_dir_all(&two);
    }

    #[test]
    fn a_launch_while_the_app_exits_runs_once_it_has_gone() {
      let dir = data_dir("exiting");
      let (running, requests, exiting) = run(&dir);
      // What lib.rs's RunEvent::Exit does, before the server stops.
      exiting.store(true, Ordering::SeqCst);

      let relaunch = {
        let dir = dir.clone();
        std::thread::spawn(move || {
          let started = Instant::now();
          let ran = matches!(launch_on(&dir, Request::Show, SOON), Launch::First(_));
          (ran, started.elapsed())
        })
      };
      // The server stopping, then Tauri clearing the resource table.
      std::thread::sleep(Duration::from_millis(400));
      drop(running);

      let (ran, waited) = relaunch.join().unwrap();
      assert!(ran, "the launch was handed over to an app on its way out, or refused");
      assert!(waited >= Duration::from_millis(300), "it didn't wait for the app to finish: {waited:?}");
      assert!(requests.try_recv().is_err(), "the exiting app acted on the request");
      let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_app_that_has_gone_leaves_the_data_dir_free() {
      let dir = data_dir("gone");
      let (running, _, _) = run(&dir);
      drop(running);
      #[cfg(unix)]
      assert!(!socket_path(&dir, fallback_socket_dir).exists(), "the socket outlived the app");
      // On Windows the pipe closes as the runtime drops the aborted task.
      let (_again, _, _) = run(&dir);
      let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn a_socket_a_crash_left_behind_doesnt_lock_the_next_launch_out() {
      let dir = data_dir("crash");
      std::fs::create_dir_all(&dir).unwrap();
      // A socket file with nothing listening, as a killed app leaves it.
      let socket = socket_path(&dir, fallback_socket_dir);
      drop(std::os::unix::net::UnixListener::bind(&socket).unwrap());
      assert!(socket.exists());

      let (_running, requests, _) = run(&dir);
      assert!(matches!(launch_on(&dir, Request::Show, SOON), Launch::HandedOver));
      assert_eq!(requests.recv_timeout(SOON).unwrap(), Request::Show);
      let _ = std::fs::remove_dir_all(&dir);
    }
  }
}
