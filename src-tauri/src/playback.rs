use std::collections::VecDeque;
use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom};
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Condvar, Mutex, MutexGuard, OnceLock, TryLockError};
use std::time::{Duration, Instant};

use rodio::cpal::traits::{DeviceTrait, HostTrait};
use rodio::cpal::StreamError;
use rodio::queue::SourcesQueueOutput;
use rodio::{ChannelCount, Decoder, DeviceSinkBuilder, DeviceSinkError, MixerDeviceSink, Player, Sample, SampleRate, Source};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};

// A larger BufReader alone isn't enough for a network-mounted library
// (confirmed live against an NFS mount over Tailscale): it only changes
// how much data one read() call asks for, and that call still happens
// synchronously on symphonia's decode path, in step with real-time
// playback. One slow NFS round trip — a retransmit, a server-side GETATTR
// revalidation, anything that stalls a couple hundred ms — still starves
// cpal's output callback and is audible as a pop, no matter how big the
// buffer is, because nothing is fetching ahead of where decode is.
//
// This instead reads the file continuously on its own background thread,
// as fast as the network/disk allows, into a growing in-memory buffer.
// Decode only ever blocks on that buffer (a Mutex + Condvar, not the
// network), and because the background thread has no obligation to keep
// pace with real-time playback — only to run flat out — it's almost
// always already well ahead of whatever byte decode actually needs next,
// absorbing exactly the kind of transient stall that a bigger BufReader
// couldn't.
//
// Issue #185: the same reader carries a track streamed from the server,
// with one difference. A file stays buffered from its first byte and a seek
// waits for the download to reach it. A stream can be asked for again from
// any offset, so a read well past what has arrived, or behind it, starts
// the download again from there instead of waiting for the whole file.
struct NetworkAheadReader {
  shared: Arc<Shared>,
  pos: u64,
}

// What a download reads: the file, or the body of a stream response.
type Body = Box<dyn Read + Send>;

// Asks for a stream again from a byte offset (a ranged GET).
type Reopen = Box<dyn Fn(u64) -> io::Result<Body> + Send + Sync>;

struct Shared {
  state: Mutex<PrefetchState>,
  ready: Condvar,
  len: u64,
  // Set when the reader is dropped: the track finished, was skipped, or its
  // session stopped. The background thread checks it between chunks and
  // gives up, so a file nobody will play stops downloading. Without it,
  // every queue_stop left one thread per opened track pulling its whole
  // file over the network. A skip or a stop can also set it before the
  // reader is dropped (ReaderHandle), and then reads fail too.
  abandoned: AtomicBool,
  // None for a file, which is only ever read from the start.
  reopen: Option<Reopen>,
  // How long a read waits on a download that has stopped arriving before
  // it fails, which ends the track rather than holding the output silent.
  // None for a file: a mount that stalls has always been waited out.
  stall_limit: Option<Duration>,
}

struct PrefetchState {
  // Where `buf` starts in the file. Always 0 for a file; a stream that
  // started again holds the bytes from that offset on.
  start: u64,
  buf: Vec<u8>,
  // None while the background thread is still reading. Some(Ok(())) once
  // it's reached EOF. Some(Err(_)) if the underlying read failed partway
  // through (the mount vanishing mid-track, say) — surfaced to the decode
  // thread as a real io::Error instead of a silent truncation that would
  // otherwise look like "the track just ended early."
  done: Option<io::Result<()>>,
  // Which download fills `buf`. Starting again bumps it, and the download
  // it replaced stops at its next chunk.
  download: u64,
}

// How far past the downloaded edge a stream's read can land and still wait
// for the download to get there. On a home network that's a fraction of a
// second of downloading; further than that, a new request is quicker.
const STREAM_REACH: u64 = 1 << 20;

// The web player's own stall limit (STALL_LIMIT_MS in playback/quality.ts).
const STREAM_STALL_LIMIT: Duration = Duration::from_secs(20);

impl NetworkAheadReader {
  fn new(file: File) -> io::Result<Self> {
    let len = file.metadata()?.len();
    Ok(Self::start(Box::new(file), len, None, None))
  }

  // `body` is the stream from its first byte, and `len` its length.
  fn stream(body: Body, len: u64, reopen: Reopen) -> Self {
    Self::start(body, len, Some(reopen), Some(STREAM_STALL_LIMIT))
  }

  fn start(body: Body, len: u64, reopen: Option<Reopen>, stall_limit: Option<Duration>) -> Self {
    // Capped, not because files here ever approach it, but so a
    // surprising metadata length can't turn into an oversized upfront
    // allocation before a single byte has actually been read.
    let initial_capacity = len.min(64 << 20) as usize;
    let shared = Arc::new(Shared {
      state: Mutex::new(PrefetchState { start: 0, buf: Vec::with_capacity(initial_capacity), done: None, download: 0 }),
      ready: Condvar::new(),
      len,
      abandoned: AtomicBool::new(false),
      reopen,
      stall_limit,
    });
    download(shared.clone(), 0, move || Ok(body));
    NetworkAheadReader { shared, pos: 0 }
  }

  // A stream's read that lands outside what this download will soon have
  // starts a new one where it landed.
  fn restart_if_out_of_reach(&self, state: &mut PrefetchState) {
    if self.shared.reopen.is_none() {
      return;
    }
    let end = state.start + state.buf.len() as u64;
    if self.pos >= state.start && self.pos <= end + STREAM_REACH {
      return;
    }
    let at = self.pos;
    state.download += 1;
    state.start = at;
    state.buf.clear();
    state.done = None;
    let shared = self.shared.clone();
    download(self.shared.clone(), state.download, move || (shared.reopen.as_ref().unwrap())(at));
  }

  fn wait<'a>(&self, state: MutexGuard<'a, PrefetchState>) -> io::Result<MutexGuard<'a, PrefetchState>> {
    let state = match self.shared.stall_limit {
      None => self.shared.ready.wait(state).unwrap(),
      Some(limit) => {
        // Every chunk that arrives wakes this, so only a download that has
        // stopped altogether runs out the limit.
        let (mut state, waited) = self.shared.ready.wait_timeout(state, limit).unwrap();
        if waited.timed_out() {
          // That download is over, so the next read fails at once instead
          // of waiting out the limit again (#387). On its way to a seek's
          // exact spot, rodio decodes sample by sample and reads again for
          // each one whatever the last read said: thousands of reads, which
          // at 20 s each held the output's callback for hours. A read out of
          // reach still starts a new download.
          state.download += 1;
          state.done = Some(Err(stream_stalled()));
          return Err(stream_stalled());
        }
        state
      }
    };
    self.unless_abandoned()?;
    Ok(state)
  }

  // Only ever checked with the state locked, the lock ReaderHandle::abandon
  // sets the flag under, so a read can't miss the wakeup.
  fn unless_abandoned(&self) -> io::Result<()> {
    if self.shared.abandoned.load(Ordering::Relaxed) {
      return Err(io::Error::other("playback moved on from this track"));
    }
    Ok(())
  }
}

fn stream_stalled() -> io::Error {
  io::Error::new(io::ErrorKind::TimedOut, "the server's stream stopped arriving")
}

// Lets the transport abandon a track's reader before rodio drops it (#387).
// A skipped track, or a stopped session's, is only dropped once the output's
// callback is done with it, and the callback can be waiting inside its
// reader: on a stalled stream, for up to the stall limit, or on a stalled
// mount, for good. Until it returns, the skip can't happen, and dropping the
// output waits for it. Abandoning the reader wakes that wait and fails every
// read after it, so the callback comes back at once.
#[derive(Clone)]
struct ReaderHandle(Arc<Shared>);

impl ReaderHandle {
  fn abandon(&self) {
    let _state = self.0.state.lock().unwrap();
    self.0.abandoned.store(true, Ordering::Relaxed);
    self.0.ready.notify_all();
  }
}

// Reads `open`'s body into the buffer on a thread of its own, as fast as it
// arrives, until it ends or fails, the reader is dropped, or a newer
// download replaces it.
fn download(shared: Arc<Shared>, id: u64, open: impl FnOnce() -> io::Result<Body> + Send + 'static) {
  std::thread::spawn(move || {
    let mut body = match open() {
      Ok(body) => body,
      Err(e) => return finish(&shared, id, Err(e)),
    };
    let mut chunk = vec![0u8; 256 * 1024];
    loop {
      if shared.abandoned.load(Ordering::Relaxed) {
        break;
      }
      let read = body.read(&mut chunk);
      let mut state = shared.state.lock().unwrap();
      if state.download != id {
        break;
      }
      match read {
        // A body that ends short of the length it started with was cut
        // off, not finished: said as an error, like a failed read.
        Ok(0) if state.start + (state.buf.len() as u64) < shared.len => {
          drop(state);
          return finish(&shared, id, Err(io::Error::new(io::ErrorKind::UnexpectedEof, "ended before its length")));
        }
        Ok(0) => {
          drop(state);
          return finish(&shared, id, Ok(()));
        }
        Ok(n) => {
          state.buf.extend_from_slice(&chunk[..n]);
          shared.ready.notify_all();
        }
        Err(e) => {
          drop(state);
          return finish(&shared, id, Err(e));
        }
      }
    }
  });
}

fn finish(shared: &Shared, id: u64, result: io::Result<()>) {
  let mut state = shared.state.lock().unwrap();
  if state.download == id {
    state.done = Some(result);
    shared.ready.notify_all();
  }
}

impl Drop for NetworkAheadReader {
  fn drop(&mut self) {
    self.shared.abandoned.store(true, Ordering::Relaxed);
  }
}

impl Read for NetworkAheadReader {
  fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
    if self.pos >= self.shared.len {
      return Ok(0);
    }
    let mut state = self.shared.state.lock().unwrap();
    self.unless_abandoned()?;
    self.restart_if_out_of_reach(&mut state);
    loop {
      let end = state.start + state.buf.len() as u64;
      if self.pos >= state.start && self.pos < end {
        let n = (end - self.pos).min(out.len() as u64) as usize;
        let from = (self.pos - state.start) as usize;
        out[..n].copy_from_slice(&state.buf[from..from + n]);
        self.pos += n as u64;
        return Ok(n);
      }
      match &state.done {
        Some(Ok(())) => return Ok(0),
        Some(Err(e)) => return Err(io::Error::new(e.kind(), e.to_string())),
        None => state = self.wait(state)?,
      }
    }
  }
}

impl Seek for NetworkAheadReader {
  // Only moves the position. The next read waits for the bytes there (or,
  // for a stream, asks for them), and says if they never come.
  fn seek(&mut self, seek: SeekFrom) -> io::Result<u64> {
    self.pos = match seek {
      SeekFrom::Start(n) => n,
      SeekFrom::End(n) => (self.shared.len as i64 + n).max(0) as u64,
      SeekFrom::Current(n) => (self.pos as i64 + n).max(0) as u64,
    };
    Ok(self.pos)
  }
}

// Desktop playback engine: native decode and gapless queue control through
// rodio/cpal. This module never talks to the server's DB directly. React
// resolves a recording node id to a file path + ReplayGain via
// POST /api/v1/queue/resolve (the same call the remote/WASM path needs)
// and hands Rust only the resolved plan — one implementation of "turn a
// node into a file" instead of two that can drift. The plan includes the
// server's stream URL for the file (#185), which is the only request this
// module ever makes, and only when the file isn't here.

#[derive(Clone, Deserialize)]
pub struct QueueTrack {
  pub file_path: String,
  pub recording_node_id: i64,
  /// ReplayGain track gain in dB, applied directly via rodio's
  /// amplify_decibel — None means "no tag, play at 0dB."
  pub replaygain_track_gain: Option<f32>,
  /// Issue #185: the server's stream of this file (quality=original, with
  /// a media ticket), asked for only when `file_path` won't open here.
  #[serde(default)]
  pub stream_url: Option<String>,
  /// Set when the track opened from `stream_url` rather than the file, for
  /// the transport to say so. Rust's own: React never sends it.
  #[serde(skip)]
  pub streaming: bool,
  // The opened track's reader, for a skip or a stop to abandon. Rust's own,
  // like `streaming`.
  #[serde(skip)]
  reader: Option<ReaderHandle>,
}

/// Issue #125: off/all/one, a persisted
/// player setting rather than per-queue state (unlike shuffle, which lives
/// entirely in the frontend's playSequence — see usePlayback.ts). Lives
/// outside `Session` in `PlaybackState`, same as volume/device_name, so it
/// survives a queue_stop and applies to whatever gets enqueued next.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RepeatMode {
  Off,
  All,
  One,
}

/// Why a track couldn't start (issue #184). Returned as the rejection value
/// of queue_enqueue, so usePlayback.ts gets a tagged object it
/// can explain on screen instead of a string that only ever reached the
/// `npx tauri dev` terminal. Three cases because each needs a different
/// fix from the person at the keyboard: reconnect a drive, replace a file,
/// or plug in an output.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PlaybackError {
  /// The file couldn't be opened at all: missing, a dropped NFS mount, a
  /// permissions problem. `nearest_folder` is the deepest ancestor of
  /// `path` that exists on this machine, and `nearest_folder_empty` says
  /// whether it has nothing in it. Together they let the frontend tell
  /// "this one file is gone" (the album folder is still there) from "the
  /// whole library isn't here" (an unmounted mount point is an empty
  /// directory, not a missing one, so existence alone can't tell them
  /// apart).
  FileUnreachable {
    path: String,
    nearest_folder: Option<String>,
    nearest_folder_empty: bool,
    detail: String,
  },
  /// The file opened, but symphonia couldn't make audio out of it:
  /// truncated, corrupt, or a format it doesn't read.
  Undecodable { path: String, detail: String },
  /// No output stream could be opened, on the chosen device or the
  /// system default. Nothing about the file is wrong.
  NoOutputDevice { detail: String },
}

// Every probe here is a plain metadata/read_dir call that treats any error
// as "not there" — a stale NFS handle answers ESTALE rather than ENOENT,
// and that mount is exactly as unusable as an absent one.
fn classify_open_error(path: &str, err: &io::Error) -> PlaybackError {
  let nearest = Path::new(path)
    .ancestors()
    .skip(1)
    .find(|dir| std::fs::metadata(dir).map(|m| m.is_dir()).unwrap_or(false));
  let nearest_folder_empty = nearest
    .and_then(|dir| std::fs::read_dir(dir).ok())
    .map(|mut entries| entries.next().is_none())
    .unwrap_or(false);
  PlaybackError::FileUnreachable {
    path: path.to_string(),
    nearest_folder: nearest.map(|dir| dir.to_string_lossy().into_owned()),
    nearest_folder_empty,
    detail: err.to_string(),
  }
}

// Issue #185: the open failures that mean the file isn't on this machine,
// so the server's copy is worth asking for. Gone, or a folder on its path
// gone (an unmounted or never-mounted library); a dead NFS handle; or not
// ours to read. Anything else that stops a local open, such as an I/O
// error from a failing disk, is reported as it always was. So is a file
// that opens but won't decode: the server would send the same bytes.
fn stream_instead(open_error: io::ErrorKind, stream_url: Option<&str>) -> Option<&str> {
  use io::ErrorKind::{NotADirectory, NotFound, PermissionDenied, StaleNetworkFileHandle};
  match open_error {
    NotFound | NotADirectory | StaleNetworkFileHandle | PermissionDenied => stream_url,
    _ => None,
  }
}

// A stream that couldn't be had is reported as the local failure that sent
// playback to it, so the transport's account of a missing drive (#184)
// still holds, with what the server said added to its detail.
fn with_stream_failure(local: PlaybackError, stream_failure: &str) -> PlaybackError {
  match local {
    PlaybackError::FileUnreachable { path, nearest_folder, nearest_folder_empty, detail } => PlaybackError::FileUnreachable {
      path,
      nearest_folder,
      nearest_folder_empty,
      detail: format!("{detail}; the server's stream failed too: {stream_failure}"),
    },
    other => other,
  }
}

#[derive(Clone, Debug, Serialize)]
pub struct PositionEvent {
  pub position_ms: u64,
  pub recording_node_id: Option<i64>,
  /// The current track is playing from the server's stream (#185).
  pub streaming: bool,
}

#[derive(Clone, Debug, Serialize)]
pub struct TrackChangedEvent {
  pub recording_node_id: Option<i64>,
  pub streaming: bool,
}

#[derive(Clone, Serialize)]
pub struct QueueStatus {
  pub playing: bool,
  pub position_ms: u64,
  pub current_recording_node_id: Option<i64>,
  pub streaming: bool,
  pub queue_len: usize,
  pub volume: f32,
}

/// What the monitor thread tells the frontend. Apart from Tauri so tests
/// can run the real monitor and read what it said.
#[derive(Clone, Debug)]
enum PlaybackEvent {
  Position(PositionEvent),
  TrackChanged(TrackChangedEvent),
  /// Issue #426: the output stopped and no other would open in its place,
  /// so the player is paused. The transport shows it as it shows a start
  /// that found no output, and its retry is queue_play.
  OutputLost(PlaybackError),
}

type Emit = Arc<dyn Fn(PlaybackEvent) + Send + Sync>;

fn emit_to(app: AppHandle) -> Emit {
  Arc::new(move |event| {
    let _ = match event {
      PlaybackEvent::Position(e) => app.emit("playback://position", e),
      PlaybackEvent::TrackChanged(e) => app.emit("playback://track-changed", e),
      PlaybackEvent::OutputLost(e) => app.emit("playback://output-lost", e),
    };
  })
}

// Issue #426: the player's mix, apart from the output that plays it. rodio
// adds a Player's mix to one device's mixer for good, so an output that
// stopped took the whole queue with it: the open tracks, where each one had
// got to, and any seek waiting on the output. Here an output only taps the
// mix, and a new one, on the same device or another, carries on from the
// same sample.
struct Feed {
  mix: Mutex<SourcesQueueOutput>,
  // Samples pulled from the mix by any output. Paused or with nothing
  // queued, an output still pulls silence, so a count that stops moving
  // means the output stopped asking. That's how the monitor notices an
  // output that stopped without a word: cpal pauses a macOS output itself
  // when its device's IsAlive property changes.
  pulled: AtomicU64,
}

// More than 5 ms of any track up to 384 kHz stereo. rodio runs a player's
// controls (pause, skip, seek, volume) once per 5 ms of its mix.
const SETTLE_SAMPLES: usize = 4096;

impl Feed {
  fn new(mix: SourcesQueueOutput) -> Self {
    Feed { mix: Mutex::new(mix), pulled: AtomicU64::new(0) }
  }

  fn mix(&self) -> MutexGuard<'_, SourcesQueueOutput> {
    self.mix.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
  }

  // An output's callback is inside the mix: decoding, or waiting on a read.
  // One held up by a stalled stream or mount pulls nothing either, but its
  // output hasn't stopped, and a new output would wait on the same read.
  fn busy(&self) -> bool {
    matches!(self.mix.try_lock(), Err(TryLockError::WouldBlock))
  }

  // Runs the player's controls with no output pulling the mix. rodio
  // carries out a skip or a seek only from inside the mix, so with nothing
  // pulling it, a seek waits for good and holds its player. Only called
  // with the player paused or its session ending, so what's pulled is
  // silence nobody hears, and a paused track doesn't move.
  fn settle(&self) {
    if let Ok(mut mix) = self.mix.try_lock() {
      for _ in 0..SETTLE_SAMPLES {
        mix.next();
      }
    }
  }
}

// One output's hold on the feed. Once that output is replaced its tap ends,
// so if the old output ever starts again it plays nothing, rather than
// taking every other sample from the new one.
struct Tap {
  feed: Arc<Feed>,
  live: Arc<AtomicBool>,
}

impl Iterator for Tap {
  type Item = Sample;

  fn next(&mut self) -> Option<Sample> {
    if !self.live.load(Ordering::Relaxed) {
      return None;
    }
    let sample = self.feed.mix().next();
    self.feed.pulled.fetch_add(1, Ordering::Relaxed);
    sample
  }
}

impl Source for Tap {
  fn current_span_len(&self) -> Option<usize> {
    self.feed.mix().current_span_len()
  }

  fn channels(&self) -> ChannelCount {
    self.feed.mix().channels()
  }

  fn sample_rate(&self) -> SampleRate {
    self.feed.mix().sample_rate()
  }

  fn total_duration(&self) -> Option<Duration> {
    None
  }
}

// Where the mix is playing. Dropping it stops that output.
struct Output {
  // The device's stream, or a test's stand-in for one.
  _device: Box<dyn Send>,
  // This output's tap, cleared once the output is replaced.
  live: Arc<AtomicBool>,
  // Set by the device's error callback when the device has gone away.
  gone: Arc<AtomicBool>,
  // The feed's count when this output opened. One that has never moved it
  // hasn't started yet, which isn't the same as having stopped.
  pulled_at_open: u64,
}

impl Drop for Output {
  fn drop(&mut self) {
    self.live.store(false, Ordering::Relaxed);
  }
}

// Opens an output that plays `tap` on the saved device, or the default one,
// and sets `gone` if that device goes away. The app's opens a real device
// (open_device_output); a test's stands in for one.
type OpenOutput = dyn Fn(&Option<String>, Tap, Arc<AtomicBool>) -> Result<Box<dyn Send>, String> + Send + Sync;

fn open_output(open: &OpenOutput, saved_device: &Option<String>, feed: &Arc<Feed>) -> Result<Output, String> {
  let live = Arc::new(AtomicBool::new(true));
  let gone = Arc::new(AtomicBool::new(false));
  let pulled_at_open = feed.pulled.load(Ordering::Relaxed);
  let device = open(saved_device, Tap { feed: feed.clone(), live: live.clone() }, gone.clone())?;
  Ok(Output { _device: device, live, gone, pulled_at_open })
}

fn open_device_output(saved_device: &Option<String>, tap: Tap, gone: Arc<AtomicBool>) -> Result<Box<dyn Send>, String> {
  // Only these two mean the output can't go on. The rest, an underrun or a
  // backend's own complaint, are logged as rodio's own callback did, and if
  // one of them did stop the output, its silence gives it away.
  let on_error = move |err: StreamError| match err {
    StreamError::DeviceNotAvailable | StreamError::StreamInvalidated => {
      log::warn!("[playback] the audio output failed: {err}");
      gone.store(true, Ordering::Relaxed);
    }
    other => log::warn!("[playback] the audio output reported: {other}"),
  };
  let mut stream = open_stream(saved_device, on_error)?;
  // Otherwise every output dropped, replaced ones included, says so on stderr.
  stream.log_on_drop(false);
  stream.mixer().add(tap);
  Ok(Box::new(stream))
}

// An output that's been replaced is dropped on a thread of its own. Its
// device may be the one that went away, and dropping a stream waits on the
// device (cpal joins the output's thread on ALSA and WASAPI), which mustn't
// hold the monitor or the session lock.
fn retire(output: Output) {
  output.live.store(false, Ordering::Relaxed);
  std::thread::spawn(move || drop(output));
}

// How often the monitor thread looks at the session.
const MONITOR_TICK: Duration = Duration::from_millis(250);

// Issue #426: an output that has been playing and pulls nothing for this
// many ticks (2 s), with no read holding it up, has stopped.
const QUIET_TICKS: u32 = 8;

// A new output gets 10 s to start pulling: a Bluetooth device can take
// seconds to wake.
const STARTING_TICKS: u32 = 40;

// Outputs replaced in a row without ever starting. After this many, no
// output is going to, and the transport is told.
const UNSTARTED_LIMIT: u32 = 3;

// How the monitor tells a stopped output from one that's playing.
#[derive(Default)]
struct OutputWatch {
  // The feed's count at the last tick, and the ticks since it last moved.
  pulled: u64,
  quiet_ticks: u32,
  unstarted_in_a_row: u32,
}

#[derive(Debug, PartialEq)]
enum OutputCheck {
  Playing,
  Replaced,
  // No output would open. The player is paused.
  Lost(String),
  // Lost earlier, and play hasn't opened another yet.
  None,
}

// Run by the monitor once a tick (#426). An output whose device went away
// says so through its error callback; one that stopped without a word is
// one that has pulled nothing for QUIET_TICKS while no read held it up.
// Either way the mix moves to a new output, on the saved device or the
// default one, and carries on from the same sample: the queue, the track's
// position and any seek waiting on the output all carry over. Where no
// output opens, the player pauses and the transport is told.
fn check_output(session: &mut Session, open: &OpenOutput, saved_device: impl FnOnce() -> Option<String>) -> OutputCheck {
  let Some(output) = &session.output else {
    session.feed.settle();
    return OutputCheck::None;
  };
  let pulled = session.feed.pulled.load(Ordering::Relaxed);
  let started = pulled > output.pulled_at_open;
  let gone = output.gone.load(Ordering::Relaxed);
  let watch = &mut session.watch;
  if pulled == watch.pulled {
    watch.quiet_ticks += 1;
  } else {
    watch.pulled = pulled;
    watch.quiet_ticks = 0;
    if started {
      watch.unstarted_in_a_row = 0;
    }
  }
  let limit = if started { QUIET_TICKS } else { STARTING_TICKS };
  if !gone && (watch.quiet_ticks < limit || session.feed.busy()) {
    return OutputCheck::Playing;
  }

  if !started {
    watch.unstarted_in_a_row += 1;
  }
  watch.quiet_ticks = 0;
  let unstarted = watch.unstarted_in_a_row;
  if let Some(old) = session.output.take() {
    retire(old);
  }
  let reopened = if unstarted >= UNSTARTED_LIMIT {
    Err(format!("{unstarted} outputs in a row opened but never started playing"))
  } else {
    open_output(open, &saved_device(), &session.feed)
  };
  match reopened {
    Ok(output) => {
      let why = if gone { "its device went away" } else { "it stopped asking for audio" };
      log::warn!("[playback] the audio output stopped ({why}), so playback carried on through a new one");
      session.output = Some(output);
      OutputCheck::Replaced
    }
    Err(detail) => {
      log::warn!("[playback] the audio output stopped, and no other would open: {detail}");
      session.sink.pause();
      session.feed.settle();
      OutputCheck::Lost(detail)
    }
  }
}

// How many tracks are open in the sink at once: the one playing and the
// one after it, which is all gapless needs. Everything behind them waits
// in Session::pending as a path and is opened by the monitor thread as
// room frees up. Opening a track starts NetworkAheadReader downloading the
// whole file, so opening the full queue up front (a shuffled library is
// 700+ tracks) meant hundreds of simultaneous downloads over NFS,
// gigabytes of buffered audio, and, while queue_enqueue still ran on the
// main thread, a window that beachballed on every click.
const OPEN_AHEAD: usize = 2;

struct Session {
  // Where the mix is playing; dropping it stops output. None once an output
  // stopped and no other would open (#426): the player is paused then,
  // until queue_play opens one.
  output: Option<Output>,
  // The player's mix, which outlives any one output.
  feed: Arc<Feed>,
  watch: OutputWatch,
  sink: Arc<Player>,
  // Which session this is. queue_stop followed straight away by a new
  // enqueue (every play and every queue edit does that) replaces the
  // session before the old monitor thread's next tick, so "is there still
  // a session?" isn't enough for that thread to know it should exit. It
  // compares this instead; before it did, each play left one more monitor
  // running, each emitting its own position events four times a second.
  generation: u64,
  // Tracks appended to the sink, in append order, front = currently
  // playing. rodio's Player doesn't expose "which source is this," so this
  // is what lets the monitor thread turn "sink.len() decreased" into
  // "here's the recording_node_id that's now playing." Never longer than
  // OPEN_AHEAD, except briefly when repeat-one re-queues a track.
  queue: VecDeque<QueueTrack>,
  // Enqueued but not opened yet, in play order, behind everything in
  // `queue`.
  pending: VecDeque<QueueTrack>,
  // True while a track taken from `pending` (or a queue_enqueue's own
  // track) is being opened with the lock released. Anything enqueued
  // meanwhile goes to `pending` so it can't overtake the one in flight.
  opening: bool,
  // The front of `queue` changed (or the session is new) and the frontend
  // hasn't been told. Set by finished tracks and queue_skip, cleared by the
  // monitor when it emits playback://track-changed.
  announce_owed: bool,
  // Every track ever enqueued this session, in original append order —
  // unlike `queue`, this never shrinks as tracks finish. It's what
  // repeat-all wraps back to at the end of the queue (reconcile_repeat
  // below) and what queue_skip's own manual-skip wraparound reuses, so
  // "the queue" repeat-all loops is exactly what was queued for this
  // session, not some absolute start of a larger frontend-side history it
  // has no way to know about (see usePlayback.ts's playSequence, which
  // this module never sees past whatever's actually been enqueued).
  full_order: Vec<QueueTrack>,
  start: StartTimes,
}

// What a session's own start took (#270), for queue_play to log with the
// steps usePlayback timed before it.
#[derive(Debug, Default)]
struct StartTimes {
  // Opening the output, saved device lookup included.
  output: Duration,
  // Opening and probing each track queue_enqueue opened itself, in order.
  // The monitor's opens come after the start, so they aren't here.
  opens: Vec<Duration>,
  // From the arrival of the queue_enqueue that made the session to the
  // first track's audio going into the player: sound, from then on.
  sound: Option<Duration>,
  // The whole of that queue_enqueue, inside Rust.
  enqueue: Option<Duration>,
}

/// How long each step of a start took in usePlayback.ts (#270), as the
/// webview timed it: the wait behind other queue operations, POST
/// /queue/resolve, the titles it looked up, queue_stop and queue_enqueue.
#[derive(Debug, Clone, Deserialize)]
pub struct StartTiming {
  tracks: usize,
  waited_ms: u64,
  resolve_ms: u64,
  titles_ms: u64,
  stop_ms: u64,
  enqueue_ms: u64,
}

fn ms(duration: Duration) -> u128 {
  duration.as_millis()
}

// The one line a start logs (#270). "Sound" is when the first track's audio
// went into the player, which is when an output starts playing it; that
// leaves out only queue_enqueue's trip into Rust. "Playing" is when
// queue_play was done, which is when the transport says so. What's left of
// queue_enqueue once Rust's part is taken out is the call's trip there and
// back, its 500 tracks' JSON included.
fn describe_start(timing: &StartTiming, start: &StartTimes, play: Duration) -> String {
  let before_enqueue = u128::from(timing.waited_ms + timing.resolve_ms + timing.titles_ms + timing.stop_ms);
  let sound = start.sound.map_or_else(|| "no sound".to_string(), |sound| format!("sound after {} ms", before_enqueue + ms(sound)));
  let playing = before_enqueue + u128::from(timing.enqueue_ms) + ms(play);
  let opened: Duration = start.opens.iter().sum();
  let in_rust = start.enqueue.unwrap_or_default();
  let opens = start.opens.iter().map(|open| format!("{} ms", ms(*open))).collect::<Vec<_>>().join(", ");
  format!(
    "[playback] started {} tracks: {sound}, playing after {playing} ms. Waiting for the queue {} ms, resolve {} ms, titles {} ms, \
     queue_stop {} ms, queue_enqueue {} ms (output {} ms, opening and probing {}, the other {} tracks {} ms, the call there and back {} ms), \
     queue_play {} ms",
    timing.tracks,
    timing.waited_ms,
    timing.resolve_ms,
    timing.titles_ms,
    timing.stop_ms,
    timing.enqueue_ms,
    ms(start.output),
    if opens.is_empty() { "nothing".to_string() } else { opens },
    timing.tracks.saturating_sub(start.opens.len()),
    ms(in_rust.saturating_sub(start.output + opened)),
    u128::from(timing.enqueue_ms).saturating_sub(ms(in_rust)),
    ms(play),
  )
}

// A session that ends abandons its open tracks' readers before its output is
// dropped, so a callback waiting inside one comes back and the drop doesn't
// wait on it (see ReaderHandle). Then it runs the player's controls once,
// so a seek still waiting on the output lands (or fails) and lets go of the
// player rather than holding it, and the tracks queued in it, for good.
impl Drop for Session {
  fn drop(&mut self) {
    for reader in self.queue.iter().filter_map(|track| track.reader.as_ref()) {
      reader.abandon();
    }
    self.feed.settle();
  }
}

pub struct PlaybackState {
  session: Arc<Mutex<Option<Session>>>,
  // Lives outside Session (and outside the Mutex<Option<_>> that gets
  // wiped to None on every queue_stop) specifically so it survives across
  // stop/restart — rodio's own Player::volume resets to 1.0 on every new
  // Player, and a user's volume choice shouldn't reset every time the queue
  // empties and refills.
  volume: Arc<Mutex<f32>>,
  // None means "system default" — the common case, and what every session
  // used before device selection existed. Also lives outside Session so a
  // chosen device survives stop/restart the same way volume does.
  device_name: Arc<Mutex<Option<String>>>,
  // See RepeatMode's own doc comment — outside Session for the same
  // survives-a-stop reason as volume/device_name above.
  repeat_mode: Arc<Mutex<RepeatMode>>,
  next_generation: AtomicU64,
  // Opens a session's output, and the one that replaces it (#426).
  open_output: Arc<OpenOutput>,
}

impl PlaybackState {
  pub fn new() -> Self {
    Self::with_outputs(Arc::new(open_device_output))
  }

  fn with_outputs(open_output: Arc<OpenOutput>) -> Self {
    PlaybackState {
      session: Arc::new(Mutex::new(None)),
      volume: Arc::new(Mutex::new(1.0)),
      device_name: Arc::new(Mutex::new(None)),
      repeat_mode: Arc::new(Mutex::new(RepeatMode::Off)),
      next_generation: AtomicU64::new(0),
      open_output,
    }
  }
}

fn gain_db(track: &QueueTrack) -> f32 {
  track.replaygain_track_gain.unwrap_or(0.0)
}

// The second half of turning a QueueTrack into a playing source, after
// open_source. The two are separate so the open, which can take seconds
// over NFS, runs without the session lock held, and only this quick part
// runs under it. Shared by queue_enqueue and the monitor thread, so
// there's one place ReplayGain is applied, to a streamed track the same as
// to a file.
fn append_opened(session: &mut Session, mut track: QueueTrack, opened: Opened) {
  session.sink.append(opened.source.amplify_decibel(gain_db(&track)));
  track.streaming = opened.streaming;
  track.reader = Some(opened.reader);
  session.queue.push_back(track);
}

// The next pending track to open, if the sink has room for it under
// OPEN_AHEAD. Free of Player and file I/O so the windowing is testable
// without an audio device.
fn take_next_to_open(queue: &VecDeque<QueueTrack>, pending: &mut VecDeque<QueueTrack>) -> Option<QueueTrack> {
  if queue.len() >= OPEN_AHEAD {
    return None;
  }
  pending.pop_front()
}

// A track's decoder, whether it came from the server's stream, and a handle
// on the reader inside it.
struct Opened {
  source: Decoder<NetworkAheadReader>,
  streaming: bool,
  reader: ReaderHandle,
}

// Testable without a Player (and so without an audio device). The file
// itself whenever it opens here. Issue #185: when it isn't here, the
// server's stream of it.
fn open_source(track: &QueueTrack) -> Result<Opened, PlaybackError> {
  let path = track.file_path.as_str();
  // See NetworkAheadReader above: confirmed live over an NFS-mounted
  // library that a plain File/BufReader pops mid-track, even with a large
  // buffer, because decode's reads are still synchronous with the
  // network. This background-prefetches instead.
  match File::open(path).and_then(NetworkAheadReader::new) {
    Ok(reader) => decode(reader, path, false),
    Err(err) => {
      let unreachable = classify_open_error(path, &err);
      let Some(url) = stream_instead(err.kind(), track.stream_url.as_deref()) else {
        return Err(unreachable);
      };
      let reader = open_server_stream(url).map_err(|failure| with_stream_failure(unreachable, &failure))?;
      decode(reader, path, true)
    }
  }
}

// One agent for every stream, so the track playing and the one opened
// behind it share connections to the server. media_controls.rs fetches the
// now-playing cover through it too.
pub(crate) fn stream_agent() -> &'static ureq::Agent {
  static AGENT: OnceLock<ureq::Agent> = OnceLock::new();
  AGENT.get_or_init(|| {
    // The OS decides which certificates to trust, as it does for the
    // webview and for the connect screen's probe (probe.rs).
    let tls = ureq::tls::TlsConfig::builder().root_certs(ureq::tls::RootCerts::PlatformVerifier).build();
    ureq::Agent::config_builder()
      .tls_config(tls)
      .timeout_connect(Some(Duration::from_secs(5)))
      .timeout_recv_response(Some(Duration::from_secs(20)))
      .build()
      .into()
  })
}

// The URL carries a media ticket, so it's never logged, and no error from
// here repeats it: a failure is described by what the server answered.
fn open_server_stream(url: &str) -> Result<NetworkAheadReader, String> {
  let response = stream_agent().get(url).call().map_err(|e| describe_stream_error(&e))?;
  // The original-quality route always sends one. Without it, the decoder
  // couldn't be told the length, and a seek back would fail again.
  let len = response.body().content_length().ok_or_else(|| "it sent no length".to_string())?;
  let body = Box::new(response.into_body().into_reader());
  let url = url.to_string();
  Ok(NetworkAheadReader::stream(body, len, Box::new(move |at| stream_from(&url, at))))
}

// The rest of the stream from byte `at`, for a read well past what has
// arrived, or behind it.
fn stream_from(url: &str, at: u64) -> io::Result<Body> {
  let response = stream_agent()
    .get(url)
    .header("Range", format!("bytes={at}-"))
    .call()
    .map_err(|e| io::Error::other(describe_stream_error(&e)))?;
  // A whole file in answer would be read as if it began at `at`.
  if response.status() != 206 {
    return Err(io::Error::other(format!("it answered {} to a range", response.status().as_u16())));
  }
  Ok(Box::new(response.into_body().into_reader()))
}

pub(crate) fn describe_stream_error(e: &ureq::Error) -> String {
  match e {
    ureq::Error::StatusCode(code) => format!("it answered {code}"),
    other => other.to_string(),
  }
}

// With the length, symphonia seeks by byte offset in either direction.
// Without it, it treats the source as forward-only: a seek back failed with
// RandomAccessNotSupported, and the scrubber only ever moved forward.
fn decode(reader: NetworkAheadReader, path: &str, streaming: bool) -> Result<Opened, PlaybackError> {
  let len = reader.shared.len;
  let handle = ReaderHandle(reader.shared.clone());
  Decoder::builder()
    .with_data(reader)
    .with_byte_len(len)
    .build()
    .map(|source| Opened { source, streaming, reader: handle })
    .map_err(|e| PlaybackError::Undecodable { path: path.to_string(), detail: e.to_string() })
}

// Pure gapless-repeat scheduling core — given how many tracks have
// actually finished playing since the last poll (a *natural* completion;
// a manual queue_skip never goes through this, see its own comment) and
// the current repeat mode, drops the finished tracks from `queue` and puts
// whatever has to play again into `pending`, where the monitor's top-up
// opens it. Kept free of Player/file I/O specifically so it's testable
// without a real audio device — same reasoning as gain_db above, see the
// tests module below.
//
// RepeatMode::One re-queues the just-finished track at the *back* of
// `pending` rather than dropping it — because rodio's Player is
// strictly FIFO by append order, this only stays correct because
// usePlayback.ts (the Tauri path) deliberately enqueues *only* the current
// track while repeat-one is active, never the rest of the tail behind it
// (see rebuildTauriQueueInPlace's comment there). If something else were
// already queued behind the looping track in the sink, it would play next
// instead of the loop — this function has no way to reorder what rodio has
// already been handed, so the frontend's enqueue policy is what actually
// keeps repeat-one's loop uninterrupted, not this reconciliation alone.
//
// RepeatMode::All only wraps once `queue` and `pending` are both empty
// after popping — i.e. the track that just finished was the last thing
// enqueued — and re-queues the whole of `full_order`, the original
// enqueued sequence, so repeat-all loops "the queue" as this session was
// given it.
fn reconcile_repeat(
  queue: &mut VecDeque<QueueTrack>,
  pending: &mut VecDeque<QueueTrack>,
  full_order: &[QueueTrack],
  finished_count: usize,
  repeat: RepeatMode,
) {
  for _ in 0..finished_count {
    let Some(finished) = queue.pop_front() else { break };
    match repeat {
      RepeatMode::One => pending.push_back(finished),
      RepeatMode::All if queue.is_empty() && pending.is_empty() => pending.extend(full_order.iter().cloned()),
      RepeatMode::All | RepeatMode::Off => {}
    }
  }
}

// Polls the sink's queue length to detect track boundaries — rodio has no
// completion callback, so this is the mechanism behind playback://
// track-changed — and keeps the next pending track opened behind the one
// playing. It also watches the output, and replaces one that stopped
// (check_output). Exits once its session is stopped or replaced; see
// Session::generation.
fn spawn_monitor(playback: &PlaybackState, emit: Emit, generation: u64) {
  let state = playback.session.clone();
  let repeat_mode = playback.repeat_mode.clone();
  let device_name = playback.device_name.clone();
  let open_output = playback.open_output.clone();
  std::thread::spawn(move || loop {
    std::thread::sleep(MONITOR_TICK);

    // Under the lock: account for finished tracks and pick the next one to
    // open. The open itself happens with the lock released, because over
    // NFS it can take seconds, and play, pause and queue_status all wait
    // on this lock.
    let (to_open, lost) = {
      let mut guard = state.lock().unwrap();
      let Some(session) = guard.as_mut().filter(|s| s.generation == generation) else {
        break;
      };
      let lost = match check_output(session, &*open_output, || device_name.lock().unwrap().clone()) {
        OutputCheck::Lost(detail) => Some(PlaybackError::NoOutputDevice { detail }),
        _ => None,
      };
      let finished_count = session.queue.len().saturating_sub(session.sink.len());
      if finished_count > 0 {
        let repeat = *repeat_mode.lock().unwrap();
        reconcile_repeat(&mut session.queue, &mut session.pending, &session.full_order, finished_count, repeat);
        session.announce_owed = true;
      }
      let to_open = if session.opening {
        None
      } else {
        let next = take_next_to_open(&session.queue, &mut session.pending);
        session.opening = next.is_some();
        next
      };
      (to_open, lost)
    };
    if let Some(err) = lost {
      emit(PlaybackEvent::OutputLost(err));
    }
    let opened = to_open.map(|track| {
      let source = open_source(&track);
      (track, source)
    });

    let mut guard = state.lock().unwrap();
    let Some(session) = guard.as_mut().filter(|s| s.generation == generation) else {
      break;
    };
    if let Some((track, source)) = opened {
      session.opening = false;
      match source {
        Ok(opened) => append_opened(session, track, opened),
        // Skipped, the same as a track queue_enqueue rejects is dropped
        // from usePlayback's queue. The next tick opens the one after it.
        Err(err) => log::warn!("[playback] skipping a track that won't open: {err:?}"),
      }
    }

    // A finished track whose successor is still pending or mid-open leaves
    // `queue` empty for a tick. That isn't the end of the queue, so say
    // nothing rather than tell the frontend nothing is playing.
    if session.queue.is_empty() && (session.opening || !session.pending.is_empty()) {
      continue;
    }
    let position_ms = session.sink.get_pos().as_millis() as u64;
    let current_node = session.queue.front().map(|t| t.recording_node_id);
    let streaming = session.queue.front().is_some_and(|t| t.streaming);
    let announce = std::mem::take(&mut session.announce_owed);
    drop(guard);

    emit(PlaybackEvent::Position(PositionEvent { position_ms, recording_node_id: current_node, streaming }));
    if announce {
      emit(PlaybackEvent::TrackChanged(TrackChangedEvent { recording_node_id: current_node, streaming }));
    }
  });
}

/// One output device as the settings screen lists it. `id` is what gets
/// saved: cpal's `DeviceId` ("host:device"), stable across reboots and
/// reconnects, where a display name isn't — two identical USB DACs share a
/// name, and since cpal 0.17 an ALSA device's name is its description
/// ("Default ALSA Output (currently PipeWire Media Server)"), not the PCM
/// id ("pipewire") 0.16 reported.
#[derive(Debug, Clone, Serialize)]
pub struct AudioDevice {
  pub id: String,
  pub label: String,
}

// Whether a saved device preference refers to this device. A preference
// saved before the switch to ids is the name cpal 0.16 reported: on macOS
// and Windows that's the same string as today's label, and on Linux it's
// the ALSA PCM id, which is the device half of today's id. Accepting all
// three means nobody's chosen output silently resets on upgrade.
fn matches_saved_device(saved: &str, id: &str, id_device_part: &str, label: &str) -> bool {
  saved == id || saved == id_device_part || saved == label
}

// Falls back to the system default if the configured device is gone
// (unplugged, renamed), or won't open, rather than erroring — a stale
// device preference should degrade to "plays somewhere," not "doesn't
// play." `on_error` hears what goes wrong with the output once it's open.
fn open_stream<E>(saved_device: &Option<String>, on_error: E) -> Result<MixerDeviceSink, String>
where
  E: FnMut(StreamError) + Clone + Send + 'static,
{
  if let Some(saved) = saved_device {
    let host = rodio::cpal::default_host();
    if let Ok(mut devices) = host.output_devices() {
      let found = devices.find(|d| {
        let Ok(id) = d.id() else { return false };
        let label = d.description().map(|desc| desc.name().to_string()).unwrap_or_default();
        matches_saved_device(saved, &id.to_string(), &id.1, &label)
      });
      if let Some(device) = found {
        match DeviceSinkBuilder::from_device(device).and_then(|builder| builder.with_error_callback(on_error.clone()).open_stream()) {
          Ok(stream) => return Ok(stream),
          Err(e) => log::warn!("[playback] the chosen output wouldn't open, so the default instead: {e}"),
        }
      }
    }
  }
  open_default_stream(on_error).map_err(|e| e.to_string())
}

// rodio's DeviceSinkBuilder::open_default_sink with an error callback of our
// own: the default device, or failing that, the first other real one that
// opens.
fn open_default_stream<E>(on_error: E) -> Result<MixerDeviceSink, DeviceSinkError>
where
  E: FnMut(StreamError) + Clone + Send + 'static,
{
  DeviceSinkBuilder::from_default_device()
    .and_then(|builder| builder.with_error_callback(on_error.clone()).open_stream())
    .or_else(|original| {
      let Ok(devices) = rodio::cpal::default_host().output_devices() else {
        return Err(original);
      };
      devices
        .filter(|d| d.description().map(|desc| desc.driver().is_some_and(|driver| driver != "null")).unwrap_or(false))
        .find_map(|d| DeviceSinkBuilder::from_device(d).ok()?.with_error_callback(on_error.clone()).open_sink_or_fallback().ok())
        .ok_or(original)
    })
}

// `emit` is how the session's monitor tells the frontend what's playing:
// the app's events, or a test's recorder.
fn ensure_session<'a>(state: &'a PlaybackState, emit: &Emit) -> Result<MutexGuard<'a, Option<Session>>, PlaybackError> {
  let mut guard = state.session.lock().unwrap();
  if guard.is_none() {
    let device_name = state.device_name.lock().unwrap().clone();
    let (sink, mix) = Player::new();
    let feed = Arc::new(Feed::new(mix));
    // open_stream already fell back to the system default, so a failure
    // here means there is nowhere at all to send audio.
    let opening = Instant::now();
    let output =
      open_output(&*state.open_output, &device_name, &feed).map_err(|detail| PlaybackError::NoOutputDevice { detail })?;
    let start = StartTimes { output: opening.elapsed(), ..StartTimes::default() };
    sink.set_volume(*state.volume.lock().unwrap());
    let generation = state.next_generation.fetch_add(1, Ordering::Relaxed);
    *guard = Some(Session {
      output: Some(output),
      feed,
      watch: OutputWatch::default(),
      sink: Arc::new(sink),
      generation,
      queue: VecDeque::new(),
      pending: VecDeque::new(),
      opening: false,
      // A new session announces its first track, which is also how a
      // rebuild re-announces the track that was already playing.
      announce_owed: true,
      full_order: Vec::new(),
      start,
    });
    spawn_monitor(state, emit.clone(), generation);
  }
  Ok(guard)
}

#[tauri::command]
pub fn list_audio_devices() -> Result<Vec<AudioDevice>, String> {
  let host = rodio::cpal::default_host();
  let devices = host.output_devices().map_err(|e| e.to_string())?;
  Ok(
    devices
      .filter_map(|d| {
        let id = d.id().ok()?;
        // A device with no readable description still gets listed, under
        // its id, rather than vanishing from the picker.
        let label = d.description().map(|desc| desc.name().to_string()).unwrap_or_else(|_| id.1.clone());
        Some(AudioDevice { id: id.to_string(), label })
      })
      .collect(),
  )
}

/// Selecting a device tears down any live session (same effect as
/// queue_stop) so the next enqueue reopens on the new device.
#[tauri::command]
pub fn queue_set_device(state: State<PlaybackState>, name: Option<String>) -> Result<(), String> {
  *state.device_name.lock().unwrap() = name;
  state.stop();
  Ok(())
}

/// Hands a queue's tracks to the player in order, making the session if
/// there's none. One call for the whole queue (#270): a call per track had a
/// 500-track shuffle wait on 500 round trips into Rust before queue_play.
/// The first OPEN_AHEAD tracks are opened now. The rest go to `pending`, and
/// the monitor thread opens each when it's next up, and skips one that won't
/// open.
///
/// The first track is the one about to play. If it can't open, nothing
/// started, so nothing after it is enqueued and its error is this call's,
/// for usePlayback's showStartFailure. A later one that won't open is left
/// out, and its recording id comes back for usePlayback to drop from up
/// next.
///
/// `async` so it runs off the main thread: Tauri runs a plain sync command
/// on the main thread, and an open over NFS that takes a second froze the
/// whole window for that second.
#[tauri::command(async)]
pub fn queue_enqueue(app: AppHandle, state: State<PlaybackState>, tracks: Vec<QueueTrack>) -> Result<Vec<i64>, PlaybackError> {
  state.enqueue(tracks, &emit_to(app))
}

/// #125's persisted player setting (see RepeatMode's doc comment) — applies
/// immediately to the monitor thread's own gapless reconciliation
/// (reconcile_repeat) and to the next queue_skip. Setting this alone
/// doesn't retroactively change what's already been enqueued into a live
/// sink; usePlayback.ts pairs every mode change with a rebuild for that.
#[tauri::command]
pub fn queue_set_repeat(state: State<PlaybackState>, mode: RepeatMode) -> Result<(), String> {
  *state.repeat_mode.lock().unwrap() = mode;
  Ok(())
}

/// After an output that stopped couldn't be replaced (#426), play opens one
/// first, and says NoOutputDevice if there's still none.
///
/// `timing` comes with the play that starts a new queue (#270): how long
/// each step before it took, which this logs in one line with what the
/// session's own start took. The shell installs a logger only in debug
/// builds, so a release build prints the line on stderr, which is where a
/// packaged app started from a terminal shows it.
#[tauri::command]
pub fn queue_play(state: State<PlaybackState>, timing: Option<StartTiming>) -> Result<(), PlaybackError> {
  let began = Instant::now();
  state.play()?;
  let Some(timing) = timing else { return Ok(()) };
  let Some(line) = state.session.lock().unwrap().as_ref().map(|session| describe_start(&timing, &session.start, began.elapsed())) else {
    return Ok(());
  };
  if log::log_enabled!(log::Level::Info) {
    log::info!("{line}");
  } else {
    // Not eprintln!, which panics when the write fails, here on the main
    // thread: stderr piped to a program that has exited (EPIPE, since Rust
    // ignores SIGPIPE), or a journal socket whose journald restarted. A
    // diagnostic line must never be what stops playback.
    use io::Write;
    let _ = writeln!(io::stderr(), "{line}");
  }
  Ok(())
}

#[tauri::command]
pub fn queue_pause(state: State<PlaybackState>) -> Result<(), String> {
  state.pause();
  Ok(())
}

/// Drops the whole session — stops output, frees the audio device, and
/// (via spawn_monitor's exit condition) ends the polling thread. volume is
/// untouched — it lives outside the session precisely so it survives this.
#[tauri::command]
pub fn queue_stop(state: State<PlaybackState>) -> Result<(), String> {
  state.stop();
  Ok(())
}

/// `async` for the same reason as queue_enqueue: rodio's try_seek waits for
/// the decoder to land, and on a streamed track (#185) that can wait on the
/// network, which on the main thread would freeze the window. Fails if the
/// output doesn't carry the seek out within SEEK_LIMIT.
#[tauri::command(async)]
pub fn queue_seek(state: State<PlaybackState>, position_ms: u64) -> Result<(), String> {
  state.seek(position_ms)
}

/// Skips the currently playing track. Gapless scheduling only guarantees
/// zero-gap transitions at natural track boundaries — a manual skip is
/// necessarily an audible cut, same as any player.
///
/// Under repeat-all, skipping past the last enqueued track wraps back to
/// `full_order`'s start rather than emptying the queue — reusing the same
/// wraparound data reconcile_repeat's natural-completion path already
/// relies on, so a manual skip at the boundary behaves the same as letting
/// the last track play out. Repeat-one intentionally gets no equivalent
/// here: usePlayback.ts's next() special-cases that mode with its own
/// rebuild rather than calling queue_skip at all, because Rust only ever
/// holds the single looping track while repeat-one is active — this
/// command has nothing real behind it to skip to in that case.
#[tauri::command]
pub fn queue_skip(state: State<PlaybackState>) -> Result<(), String> {
  state.skip();
  Ok(())
}

// How long a seek waits for the output to carry it out (#426). Longer than
// the monitor takes to notice an output that stopped and replace it, so a
// seek made as the output stopped still lands on the new one.
const SEEK_LIMIT: Duration = Duration::from_secs(5);

// The transport commands' bodies, apart from Tauri so tests can drive them.
impl PlaybackState {
  // queue_enqueue's body. Each open runs with the session lock released, so
  // play, pause and the monitor don't wait on a slow mount.
  fn enqueue(&self, tracks: Vec<QueueTrack>, emit: &Emit) -> Result<Vec<i64>, PlaybackError> {
    let arrived = Instant::now();
    // The session these tracks go to, once the first has found or made it.
    let mut generation = None;
    let mut left_out = Vec::new();
    for track in tracks {
      let first = generation.is_none();
      let mut guard = if first { ensure_session(self, emit)? } else { self.session.lock().unwrap() };
      // Stopped or replaced partway through: whoever did that has moved on
      // from these tracks, and the rest mustn't start a session of their own.
      let Some(session) = guard.as_mut().filter(|s| !generation.is_some_and(|g| g != s.generation)) else {
        break;
      };
      generation = Some(session.generation);

      if session.opening || !session.pending.is_empty() || session.queue.len() >= OPEN_AHEAD {
        session.full_order.push(track.clone());
        session.pending.push_back(track);
        continue;
      }

      session.opening = true;
      drop(guard);
      let opening = Instant::now();
      let opened = open_source(&track);
      let open_took = opening.elapsed();
      let mut guard = self.session.lock().unwrap();
      // Dropping `opened` here cancels its download.
      let Some(session) = guard.as_mut().filter(|s| Some(s.generation) == generation) else {
        break;
      };
      session.opening = false;

      match opened {
        Ok(opened) => {
          session.full_order.push(track.clone());
          append_opened(session, track, opened);
          session.start.opens.push(open_took);
          session.start.sound.get_or_insert(arrived.elapsed());
        }
        Err(err) if first => {
          // A session that never got a playable track would otherwise hold
          // the output device open, and its monitor thread would announce
          // track-changed(null) on its first tick, wiping the error
          // usePlayback is about to show. Drop it, same as queue_stop.
          if session.queue.is_empty() && session.pending.is_empty() {
            *guard = None;
          }
          return Err(err);
        }
        Err(err) => {
          log::warn!("[playback] leaving out a track that won't open: {err:?}");
          left_out.push(track.recording_node_id);
        }
      }
    }
    if let Some(session) = self.session.lock().unwrap().as_mut().filter(|s| Some(s.generation) == generation) {
      session.start.enqueue.get_or_insert(arrived.elapsed());
    }
    Ok(left_out)
  }

  fn play(&self) -> Result<(), PlaybackError> {
    let mut guard = self.session.lock().unwrap();
    let Some(session) = guard.as_mut() else { return Ok(()) };
    if session.output.is_none() {
      let device_name = self.device_name.lock().unwrap().clone();
      let output = open_output(&*self.open_output, &device_name, &session.feed)
        .map_err(|detail| PlaybackError::NoOutputDevice { detail })?;
      session.output = Some(output);
      session.watch = OutputWatch::default();
    }
    session.sink.play();
    Ok(())
  }

  fn pause(&self) {
    if let Some(session) = self.session.lock().unwrap().as_ref() {
      session.sink.pause();
    }
  }

  // The session is dropped after the lock is released. Dropping its output
  // waits for a callback in progress to return: cpal joins the output's
  // thread on ALSA and WASAPI, and CoreAudio's stop waits for the render in
  // flight.
  fn stop(&self) {
    let session = self.session.lock().unwrap().take();
    drop(session);
  }

  // Without the session lock (#387). rodio's try_seek waits for the output's
  // callback to carry the seek out. On a streamed track that can mean
  // waiting on the network, and if the output has stopped it waits for
  // good. queue_seek used to hold the lock through that, so pause, next,
  // stop and the monitor's position updates all waited behind it.
  //
  // And never for longer than SEEK_LIMIT (#426). rodio's wait has no limit,
  // so it runs on a thread of its own, which this stops waiting for. That
  // thread comes back once the output carries the seek out (a replacement
  // output does), a later seek replaces it, or its session ends
  // (Session's drop).
  fn seek(&self, position_ms: u64) -> Result<(), String> {
    let Some(sink) = self.session.lock().unwrap().as_ref().map(|session| session.sink.clone()) else {
      return Ok(());
    };
    let (done, landed) = mpsc::channel();
    std::thread::spawn(move || {
      let _ = done.send(sink.try_seek(Duration::from_millis(position_ms)));
    });
    match landed.recv_timeout(SEEK_LIMIT) {
      Ok(result) => result.map_err(|e| e.to_string()),
      Err(_) => Err(format!("the audio output didn't carry out the seek within {} s", SEEK_LIMIT.as_secs())),
    }
  }

  fn skip(&self) {
    if let Some(session) = self.session.lock().unwrap().as_mut() {
      session.sink.skip_one();
      // The output's callback may be waiting inside this track's reader, and
      // it carries the skip out only once it's back (see ReaderHandle).
      if let Some(reader) = session.queue.pop_front().and_then(|skipped| skipped.reader) {
        reader.abandon();
      }
      session.announce_owed = true;
      let nothing_left = session.queue.is_empty() && session.pending.is_empty() && !session.opening;
      if nothing_left && *self.repeat_mode.lock().unwrap() == RepeatMode::All {
        session.pending.extend(session.full_order.iter().cloned());
      }
    }
  }
}

#[tauri::command]
pub fn queue_status(state: State<PlaybackState>) -> QueueStatus {
  let volume = *state.volume.lock().unwrap();
  match state.session.lock().unwrap().as_ref() {
    Some(session) => QueueStatus {
      playing: !session.sink.is_paused() && !session.sink.empty(),
      position_ms: session.sink.get_pos().as_millis() as u64,
      current_recording_node_id: session.queue.front().map(|t| t.recording_node_id),
      streaming: session.queue.front().is_some_and(|t| t.streaming),
      queue_len: session.queue.len(),
      volume,
    },
    None => QueueStatus {
      playing: false,
      position_ms: 0,
      current_recording_node_id: None,
      streaming: false,
      queue_len: 0,
      volume,
    },
  }
}

/// value is a linear 0.0-1.0 multiplier (rodio's own Player::set_volume
/// scale, passed straight through) — clamped here rather than trusted from
/// the frontend, since an out-of-range value would otherwise silently
/// distort or invert the signal deep inside rodio rather than fail loudly.
#[tauri::command]
pub fn queue_set_volume(state: State<PlaybackState>, value: f32) -> Result<(), String> {
  let clamped = value.clamp(0.0, 1.0);
  *state.volume.lock().unwrap() = clamped;
  if let Some(session) = state.session.lock().unwrap().as_ref() {
    session.sink.set_volume(clamped);
  }
  Ok(())
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn gain_db_defaults_to_zero_when_no_tag() {
    assert_eq!(gain_db(&track(0)), 0.0);
  }

  #[test]
  fn gain_db_passes_through_the_tag_value() {
    let track = QueueTrack { replaygain_track_gain: Some(-6.5), ..track(0) };
    assert_eq!(gain_db(&track), -6.5);
  }

  // file_path is irrelevant to reconcile_repeat — it's pure queue/id
  // bookkeeping, never touches the filesystem — so an empty path plus a
  // distinguishing id is enough to tell tracks apart by assertion.
  fn track(id: i64) -> QueueTrack {
    QueueTrack { file_path: String::new(), recording_node_id: id, replaygain_track_gain: None, stream_url: None, streaming: false, reader: None }
  }

  fn at_path(path: &Path) -> QueueTrack {
    QueueTrack { file_path: path.to_str().unwrap().to_string(), ..track(0) }
  }

  fn ids(tracks: &[QueueTrack]) -> Vec<i64> {
    tracks.iter().map(|t| t.recording_node_id).collect()
  }

  fn pending_of(tracks: &[QueueTrack]) -> VecDeque<QueueTrack> {
    tracks.iter().cloned().collect()
  }

  #[test]
  fn reconcile_repeat_off_just_drains_finished_tracks() {
    let mut queue = VecDeque::from([track(1), track(2)]);
    let mut pending = pending_of(&[track(3)]);
    let full_order = [track(1), track(2), track(3)];

    reconcile_repeat(&mut queue, &mut pending, &full_order, 1, RepeatMode::Off);

    assert_eq!(ids(&Vec::from(queue)), vec![2]);
    assert_eq!(ids(&Vec::from(pending)), vec![3]);
  }

  // The common repeat-one shape: usePlayback.ts only ever hands Rust the
  // single looping track while repeat-one is active (see this module's own
  // reconcile_repeat doc comment), so `queue` holds nothing else.
  #[test]
  fn reconcile_repeat_one_requeues_the_finished_track() {
    let mut queue = VecDeque::from([track(7)]);
    let mut pending = VecDeque::new();
    let full_order = [track(7)];

    reconcile_repeat(&mut queue, &mut pending, &full_order, 1, RepeatMode::One);

    assert!(queue.is_empty());
    assert_eq!(ids(&Vec::from(pending)), vec![7]);
  }

  // Documents the FIFO caveat reconcile_repeat's doc comment calls out:
  // if something else were already sitting behind the looping track (which
  // shouldn't happen via the real frontend policy, but this function alone
  // can't enforce that), the repeated copy lands *behind* it, not ahead —
  // rodio's Player is strictly append-order, so this reconciliation has no
  // way to jump the line.
  #[test]
  fn reconcile_repeat_one_cannot_reorder_what_is_already_queued_behind_it() {
    let mut queue = VecDeque::from([track(1), track(2)]);
    let mut pending = VecDeque::new();
    let full_order = [track(1), track(2)];

    reconcile_repeat(&mut queue, &mut pending, &full_order, 1, RepeatMode::One);

    assert_eq!(ids(&Vec::from(queue)), vec![2]);
    assert_eq!(ids(&Vec::from(pending)), vec![1]);
  }

  // Only the queue is re-queued, never opened: the monitor's top-up opens
  // the first OPEN_AHEAD of it, so a 700-track repeat-all wraps without
  // opening 700 files.
  #[test]
  fn reconcile_repeat_all_wraps_to_the_start_once_everything_has_played() {
    let mut queue = VecDeque::from([track(3)]);
    let mut pending = VecDeque::new();
    let full_order = [track(1), track(2), track(3)];

    reconcile_repeat(&mut queue, &mut pending, &full_order, 1, RepeatMode::All);

    assert!(queue.is_empty());
    assert_eq!(ids(&Vec::from(pending)), vec![1, 2, 3]);
  }

  #[test]
  fn reconcile_repeat_all_does_nothing_while_tracks_remain_in_the_queue() {
    let mut queue = VecDeque::from([track(2), track(3)]);
    let mut pending = VecDeque::new();
    let full_order = [track(1), track(2), track(3)];

    reconcile_repeat(&mut queue, &mut pending, &full_order, 1, RepeatMode::All);

    assert_eq!(ids(&Vec::from(queue)), vec![3]);
    assert!(pending.is_empty());
  }

  // The sink can run dry with tracks still unopened (one that wouldn't
  // open, or a top-up still in flight). That isn't the end of the queue,
  // so repeat-all mustn't wrap yet.
  #[test]
  fn reconcile_repeat_all_does_not_wrap_while_tracks_are_still_pending() {
    let mut queue = VecDeque::from([track(1)]);
    let mut pending = pending_of(&[track(2), track(3)]);
    let full_order = [track(1), track(2), track(3)];

    reconcile_repeat(&mut queue, &mut pending, &full_order, 1, RepeatMode::All);

    assert!(queue.is_empty());
    assert_eq!(ids(&Vec::from(pending)), vec![2, 3]);
  }

  // Two natural completions landing in the same 250ms poll (spawn_monitor
  // missed a tick, or the deck's short enough that two tracks finished
  // between polls) — repeat-one has to loop *each* one, not just the last.
  #[test]
  fn reconcile_repeat_one_handles_multiple_finishes_in_one_tick() {
    let mut queue = VecDeque::from([track(9), track(9)]);
    let mut pending = VecDeque::new();
    let full_order = [track(9)];

    reconcile_repeat(&mut queue, &mut pending, &full_order, 2, RepeatMode::One);

    assert!(queue.is_empty());
    assert_eq!(ids(&Vec::from(pending)), vec![9, 9]);
  }

  // An empty full_order (the degenerate "nothing was ever really enqueued"
  // case) shouldn't panic — it just means there's nothing to wrap back to.
  #[test]
  fn reconcile_repeat_all_with_empty_full_order_wraps_to_nothing() {
    let mut queue = VecDeque::from([track(1)]);
    let mut pending = VecDeque::new();
    let full_order: [QueueTrack; 0] = [];

    reconcile_repeat(&mut queue, &mut pending, &full_order, 1, RepeatMode::All);

    assert!(queue.is_empty());
    assert!(pending.is_empty());
  }

  #[test]
  fn take_next_to_open_fills_the_sink_up_to_open_ahead() {
    let mut queue = VecDeque::from([track(1)]);
    let mut pending = pending_of(&[track(2), track(3)]);

    let next = take_next_to_open(&queue, &mut pending).expect("room for one more");
    assert_eq!(next.recording_node_id, 2);
    queue.push_back(next);

    assert!(take_next_to_open(&queue, &mut pending).is_none(), "the sink already holds OPEN_AHEAD tracks");
    assert_eq!(ids(&Vec::from(pending)), vec![3]);
  }

  #[test]
  fn take_next_to_open_with_nothing_pending_opens_nothing() {
    let queue = VecDeque::new();
    let mut pending = VecDeque::new();

    assert!(take_next_to_open(&queue, &mut pending).is_none());
  }

  // A throwaway directory per test under the OS temp dir. The suffix keeps
  // parallel tests (and parallel worktrees running cargo test) apart.
  fn scratch_dir(name: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("legato-playback-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
  }

  fn unreachable_parts(err: PlaybackError) -> (Option<String>, bool) {
    match err {
      PlaybackError::FileUnreachable { nearest_folder, nearest_folder_empty, .. } => (nearest_folder, nearest_folder_empty),
      other => panic!("expected FileUnreachable, got {other:?}"),
    }
  }

  // A client whose NFS library mount never came up: /mnt/music exists as an
  // empty mount point, so every path under it is missing
  // and the nearest folder that exists has nothing in it.
  #[test]
  fn open_source_reports_an_empty_mount_point_for_an_unmounted_library() {
    let mount_point = scratch_dir("unmounted");
    let path = mount_point.join("Music/Artist/Album/01.flac");

    let err = open_source(&at_path(&path)).err().unwrap();

    let (nearest, empty) = unreachable_parts(err);
    assert_eq!(nearest.as_deref(), mount_point.to_str());
    assert!(empty);
    std::fs::remove_dir_all(&mount_point).unwrap();
  }

  // One file deleted from an album folder that is otherwise intact.
  #[test]
  fn open_source_reports_the_intact_album_folder_for_a_single_missing_file() {
    let root = scratch_dir("one-missing");
    let album = root.join("Artist/Album");
    std::fs::create_dir_all(&album).unwrap();
    std::fs::write(album.join("02.flac"), b"still here").unwrap();

    let err = open_source(&at_path(&album.join("01.flac"))).err().unwrap();

    let (nearest, empty) = unreachable_parts(err);
    assert_eq!(nearest.as_deref(), album.to_str());
    assert!(!empty);
    std::fs::remove_dir_all(&root).unwrap();
  }

  #[test]
  fn open_source_reports_a_file_that_opens_but_is_not_audio_as_undecodable() {
    let dir = scratch_dir("garbage");
    let path = dir.join("01.flac");
    std::fs::write(&path, vec![0x5au8; 4096]).unwrap();

    let err = open_source(&at_path(&path)).err().unwrap();

    assert!(matches!(err, PlaybackError::Undecodable { .. }), "got {err:?}");
    std::fs::remove_dir_all(&dir).unwrap();
  }

  // A 16-bit stereo PCM WAV of `seconds` of silence: the smallest real audio
  // file symphonia decodes, written without an encoder.
  fn wav_bytes(seconds: u32) -> Vec<u8> {
    let (rate, channels, bytes_per_sample) = (44_100u32, 2u16, 2u16);
    let data_len = rate * seconds * u32::from(channels * bytes_per_sample);
    let mut wav = Vec::with_capacity(44 + data_len as usize);
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&(36 + data_len).to_le_bytes());
    wav.extend_from_slice(b"WAVEfmt ");
    wav.extend_from_slice(&16u32.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes());
    wav.extend_from_slice(&channels.to_le_bytes());
    wav.extend_from_slice(&rate.to_le_bytes());
    wav.extend_from_slice(&(rate * u32::from(channels * bytes_per_sample)).to_le_bytes());
    wav.extend_from_slice(&(channels * bytes_per_sample).to_le_bytes());
    wav.extend_from_slice(&(bytes_per_sample * 8).to_le_bytes());
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&data_len.to_le_bytes());
    wav.resize(44 + data_len as usize, 0);
    wav
  }

  #[test]
  fn open_source_seeks_back_as_well_as_forward() {
    let dir = scratch_dir("seek");
    let path = dir.join("01.wav");
    std::fs::write(&path, wav_bytes(10)).unwrap();

    let mut source = open_source(&at_path(&path)).unwrap().source;

    source.try_seek(Duration::from_secs(8)).expect("seek forward");
    source.try_seek(Duration::from_secs(2)).expect("seek back");
    std::fs::remove_dir_all(&dir).unwrap();
  }

  // Issue #185's decision: the open failures that mean the file isn't here
  // stream, nothing else does, and nothing streams without a URL.
  #[test]
  fn stream_instead_only_when_the_file_is_not_here() {
    use io::ErrorKind::{Interrupted, InvalidData, NotADirectory, NotFound, Other, PermissionDenied, StaleNetworkFileHandle, TimedOut};
    let url = Some("http://musicbox:8899/api/v1/files/7/stream?quality=original&t=ticket");
    for kind in [NotFound, NotADirectory, StaleNetworkFileHandle, PermissionDenied] {
      assert_eq!(stream_instead(kind, url), url, "{kind:?}");
      assert_eq!(stream_instead(kind, None), None, "{kind:?} with no stream to ask for");
    }
    for kind in [Other, TimedOut, Interrupted, InvalidData] {
      assert_eq!(stream_instead(kind, url), None, "{kind:?}");
    }
  }

  // A response body that hands over its first `head` bytes, then nothing
  // more until the test drops `hold`'s sender, as a stalled connection would.
  struct Trickle {
    data: Vec<u8>,
    head: usize,
    hold: std::sync::mpsc::Receiver<()>,
  }

  impl Read for Trickle {
    fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
      if self.head == 0 {
        let _ = self.hold.recv();
        return Err(io::Error::from(io::ErrorKind::ConnectionAborted));
      }
      let n = self.head.min(out.len());
      let from = self.data.len() - self.head;
      out[..n].copy_from_slice(&self.data[from..from + n]);
      self.head -= n;
      Ok(n)
    }
  }

  // Bytes that say where they came from, so a read at the wrong offset shows.
  fn numbered(len: usize) -> Vec<u8> {
    (0..len).map(|i| (i % 251) as u8).collect()
  }

  // A stream body whose first 1000 bytes arrive, and a reopen that records
  // each offset it's asked for and serves the rest from there at once.
  fn stalled_stream(data: &[u8], stall_limit: Duration) -> (NetworkAheadReader, Arc<Mutex<Vec<u64>>>, std::sync::mpsc::Sender<()>) {
    let (release, hold) = std::sync::mpsc::channel();
    let asked = Arc::new(Mutex::new(Vec::new()));
    let reopen: Reopen = {
      let (data, asked) = (data.to_vec(), asked.clone());
      Box::new(move |at| {
        asked.lock().unwrap().push(at);
        Ok(Box::new(io::Cursor::new(data[at as usize..].to_vec())) as Body)
      })
    };
    let body = Box::new(Trickle { data: data[..1000].to_vec(), head: 1000, hold });
    let reader = NetworkAheadReader::start(body, data.len() as u64, Some(reopen), Some(stall_limit));
    (reader, asked, release)
  }

  #[test]
  fn a_stream_read_far_from_what_has_arrived_asks_from_there() {
    let data = numbered(4 << 20);
    let (mut reader, asked, _release) = stalled_stream(&data, STREAM_STALL_LIMIT);
    let mut buf = [0u8; 16];

    reader.read_exact(&mut buf).unwrap();
    assert_eq!(buf, data[..16]);

    let far = 3 << 20;
    reader.seek(SeekFrom::Start(far)).unwrap();
    reader.read_exact(&mut buf).unwrap();
    assert_eq!(buf, data[far as usize..far as usize + 16]);

    // Behind where that download started.
    reader.seek(SeekFrom::Start(100)).unwrap();
    reader.read_exact(&mut buf).unwrap();
    assert_eq!(buf, data[100..116]);

    assert_eq!(*asked.lock().unwrap(), vec![far, 100]);
  }

  #[test]
  fn a_stream_read_within_reach_waits_and_gives_up_once_nothing_arrives() {
    let data = numbered(4 << 20);
    let (mut reader, asked, _release) = stalled_stream(&data, Duration::from_millis(200));

    reader.seek(SeekFrom::Start(1000 + 4096)).unwrap();
    let err = reader.read(&mut [0u8; 16]).unwrap_err();

    assert_eq!(err.kind(), io::ErrorKind::TimedOut);
    assert!(asked.lock().unwrap().is_empty(), "waited for this download rather than starting another");
  }

  #[test]
  fn a_stream_cut_off_short_of_its_length_is_an_error() {
    let body = Box::new(io::Cursor::new(vec![1u8; 1000]));
    let mut reader = NetworkAheadReader::stream(body, 2000, Box::new(|_| Err(io::Error::other("not asked"))));

    let err = reader.read_to_end(&mut Vec::new()).unwrap_err();

    assert_eq!(err.kind(), io::ErrorKind::UnexpectedEof);
  }

  // #387: one wait for a stalled stream, not one per read. The decoder can
  // read thousands of times on its way to a seek's exact spot.
  #[test]
  fn a_stream_that_stalled_fails_the_reads_after_it_at_once() {
    let data = numbered(4 << 20);
    let (mut reader, _asked, _release) = stalled_stream(&data, Duration::from_millis(300));
    reader.seek(SeekFrom::Start(1000 + 4096)).unwrap();
    assert_eq!(reader.read(&mut [0u8; 16]).unwrap_err().kind(), io::ErrorKind::TimedOut);

    let start = std::time::Instant::now();
    let err = reader.read(&mut [0u8; 16]).unwrap_err();

    assert_eq!(err.kind(), io::ErrorKind::TimedOut);
    assert!(start.elapsed() < Duration::from_millis(100), "waited {:?} again", start.elapsed());
  }

  // A seek elsewhere still gets a stream of its own.
  #[test]
  fn a_stream_that_stalled_asks_again_for_a_read_out_of_reach() {
    let data = numbered(4 << 20);
    let (mut reader, asked, _release) = stalled_stream(&data, Duration::from_millis(200));
    reader.seek(SeekFrom::Start(1000 + 4096)).unwrap();
    assert!(reader.read(&mut [0u8; 16]).is_err());

    let far = 3 << 20;
    reader.seek(SeekFrom::Start(far)).unwrap();
    let mut buf = [0u8; 16];
    reader.read_exact(&mut buf).unwrap();

    assert_eq!(buf, data[far as usize..far as usize + 16]);
    assert_eq!(*asked.lock().unwrap(), vec![far]);
  }

  #[test]
  fn abandoning_a_stream_ends_the_read_waiting_on_it_and_asks_for_nothing_more() {
    let data = numbered(4 << 20);
    let (mut reader, asked, _release) = stalled_stream(&data, STREAM_STALL_LIMIT);
    let handle = ReaderHandle(reader.shared.clone());
    reader.seek(SeekFrom::Start(1000 + 4096)).unwrap();
    let (done, result) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
      let read = reader.read(&mut [0u8; 16]).map(|_| ());
      let _ = done.send((reader, read));
    });
    std::thread::sleep(Duration::from_millis(100));

    handle.abandon();

    let (mut reader, read) = result.recv_timeout(Duration::from_secs(1)).expect("the read still waited");
    assert!(read.is_err());
    reader.seek(SeekFrom::Start(3 << 20)).unwrap();
    assert!(reader.read(&mut [0u8; 16]).is_err());
    assert!(asked.lock().unwrap().is_empty());
  }

  // A stand-in for the server's GET /files/:id/stream at original quality:
  // `body` with its length, honouring a `bytes=N-` range with a 206, or a
  // 404 when there's no body. Each connection gets one answer and is
  // closed. `requests` records each request line, and the range if any.
  struct StreamServer {
    url: String,
    requests: Arc<Mutex<Vec<String>>>,
  }

  fn stream_server(body: Option<Vec<u8>>) -> StreamServer {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/api/v1/files/7/stream?quality=original&t=secret-ticket", listener.local_addr().unwrap());
    let requests = Arc::new(Mutex::new(Vec::new()));
    let seen = requests.clone();
    std::thread::spawn(move || {
      for conn in listener.incoming().flatten() {
        let (body, seen) = (body.clone(), seen.clone());
        std::thread::spawn(move || answer(conn, body.as_deref(), &seen));
      }
    });
    StreamServer { url, requests }
  }

  fn answer(mut conn: std::net::TcpStream, body: Option<&[u8]>, seen: &Mutex<Vec<String>>) {
    use std::io::{BufRead, Write};
    let mut lines = io::BufReader::new(conn.try_clone().unwrap()).lines();
    let request = lines.next().unwrap().unwrap();
    let mut from = None;
    for line in lines.map_while(Result::ok).take_while(|line| !line.is_empty()) {
      if let Some(range) = line.to_ascii_lowercase().strip_prefix("range: bytes=") {
        from = range.trim().trim_end_matches('-').parse::<usize>().ok();
      }
    }
    seen.lock().unwrap().push(match from {
      Some(at) => format!("{request} from {at}"),
      None => request,
    });
    let response = match (body, from) {
      (None, _) => b"HTTP/1.1 404 Not Found\r\ncontent-length: 0\r\nconnection: close\r\n\r\n".to_vec(),
      (Some(body), Some(at)) => {
        let head = format!(
          "HTTP/1.1 206 Partial Content\r\ncontent-range: bytes {at}-{}/{}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n",
          body.len() - 1,
          body.len(),
          body.len() - at,
        );
        [head.as_bytes(), &body[at..]].concat()
      }
      (Some(body), None) => {
        let head = format!("HTTP/1.1 200 OK\r\ncontent-length: {}\r\nconnection: close\r\n\r\n", body.len());
        [head.as_bytes(), body].concat()
      }
    };
    // A reader that started again elsewhere hangs up mid-body.
    let _ = conn.write_all(&response);
  }

  fn streamed(path: &Path, url: &str) -> QueueTrack {
    QueueTrack { stream_url: Some(url.to_string()), ..at_path(path) }
  }

  // The real check, short of a server: a client with no mount plays, and
  // seeks both ways in, a track it can only get from the server.
  #[test]
  fn a_track_whose_file_is_not_here_plays_from_the_server() {
    let server = stream_server(Some(wav_bytes(10)));
    let dir = scratch_dir("streamed");

    let opened = open_source(&streamed(&dir.join("gone/01.wav"), &server.url)).unwrap();

    assert!(opened.streaming);
    let mut source = opened.source;
    assert_eq!((&mut source).take(44_100).count(), 44_100);
    source.try_seek(Duration::from_secs(8)).expect("seek forward");
    source.try_seek(Duration::from_secs(2)).expect("seek back");
    assert_eq!(
      server.requests.lock().unwrap()[0],
      "GET /api/v1/files/7/stream?quality=original&t=secret-ticket HTTP/1.1"
    );
    std::fs::remove_dir_all(&dir).unwrap();
  }

  #[test]
  fn a_file_that_is_here_is_never_streamed() {
    let server = stream_server(Some(wav_bytes(1)));
    let dir = scratch_dir("local-first");
    let path = dir.join("01.wav");
    std::fs::write(&path, wav_bytes(1)).unwrap();

    let opened = open_source(&streamed(&path, &server.url)).unwrap();

    assert!(!opened.streaming);
    assert!(server.requests.lock().unwrap().is_empty());
    std::fs::remove_dir_all(&dir).unwrap();
  }

  // It opened, so it's here: the server would send the same bytes.
  #[test]
  fn a_file_that_is_here_but_will_not_decode_is_not_streamed() {
    let server = stream_server(Some(wav_bytes(1)));
    let dir = scratch_dir("local-garbage");
    let path = dir.join("01.flac");
    std::fs::write(&path, vec![0x5au8; 4096]).unwrap();

    let err = open_source(&streamed(&path, &server.url)).err().unwrap();

    assert!(matches!(err, PlaybackError::Undecodable { .. }), "got {err:?}");
    assert!(server.requests.lock().unwrap().is_empty());
    std::fs::remove_dir_all(&dir).unwrap();
  }

  #[test]
  fn a_stream_the_server_does_not_have_reports_the_file_as_unreachable_here() {
    let server = stream_server(None);
    let dir = scratch_dir("stream-404");
    let path = dir.join("01.flac");

    let err = open_source(&streamed(&path, &server.url)).err().unwrap();

    let PlaybackError::FileUnreachable { path: reported, nearest_folder, detail, .. } = err else {
      panic!("expected FileUnreachable, got {err:?}");
    };
    assert_eq!(reported, path.to_str().unwrap());
    assert_eq!(nearest_folder.as_deref(), dir.to_str());
    assert!(detail.ends_with("; the server's stream failed too: it answered 404"), "{detail}");
    std::fs::remove_dir_all(&dir).unwrap();
  }

  #[test]
  fn a_server_that_is_not_there_is_reported_without_the_media_ticket() {
    // Bound and closed again, so nothing is listening there.
    let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    let url = format!("http://127.0.0.1:{port}/api/v1/files/7/stream?quality=original&t=secret-ticket");
    let dir = scratch_dir("stream-refused");

    let err = open_source(&streamed(&dir.join("01.flac"), &url)).err().unwrap();

    let PlaybackError::FileUnreachable { detail, .. } = err else { panic!("expected FileUnreachable, got {err:?}") };
    assert!(detail.contains("; the server's stream failed too: "), "{detail}");
    assert!(!detail.contains("secret-ticket"), "{detail}");
    std::fs::remove_dir_all(&dir).unwrap();
  }

  #[test]
  fn a_stream_that_is_not_audio_is_undecodable() {
    let server = stream_server(Some(vec![0x5au8; 4096]));
    let dir = scratch_dir("stream-garbage");
    let path = dir.join("01.flac");

    let err = open_source(&streamed(&path, &server.url)).err().unwrap();

    let PlaybackError::Undecodable { path: reported, .. } = err else { panic!("expected Undecodable, got {err:?}") };
    assert_eq!(reported, path.to_str().unwrap());
    std::fs::remove_dir_all(&dir).unwrap();
  }

  #[test]
  fn stream_from_asks_the_server_for_the_rest_from_an_offset() {
    let data = numbered(10_000);
    let server = stream_server(Some(data.clone()));

    let mut rest = Vec::new();
    stream_from(&server.url, 1000).unwrap().read_to_end(&mut rest).unwrap();

    assert_eq!(rest, data[1000..]);
    assert!(server.requests.lock().unwrap()[0].ends_with(" from 1000"));
  }

  // Stands in for the output device: pulls the player's mix at the pace
  // cpal's callback would (44.1 kHz stereo) until stopped. `pulled` counts
  // the samples it got, so a test can tell a callback that's running from
  // one stuck inside a track. `gone` is what the device's error callback
  // would set.
  #[derive(Clone)]
  struct FakeOutput {
    pulled: Arc<AtomicU64>,
    done: Arc<AtomicBool>,
    gone: Arc<AtomicBool>,
    // Set once its thread has come back out of the mix for good.
    exited: Arc<AtomicBool>,
  }

  impl FakeOutput {
    // The device stops asking for audio, as a macOS output that cpal paused
    // does, with nothing said. Returns only once the output has finished the
    // pull it was in, if any, and come out of the mix for good (#563). rodio
    // carries out a player's controls from inside a pull, so without the
    // wait, a seek made during that last pull landed on an output the test
    // had stopped.
    fn stop(&self) {
      self.let_go();
      let exited = self.exited.clone();
      assert!(wait_until(Duration::from_secs(5), move || exited.load(Ordering::Acquire)), "the output never came out of the mix");
    }

    // Stops the output without waiting for it, as dropping its stream does
    // here: a pull held up inside a stalled read ends only once the session
    // abandons that read.
    fn let_go(&self) {
      self.done.store(true, Ordering::Relaxed);
    }

    fn stuck(&self) -> bool {
      let before = self.pulled.load(Ordering::Relaxed);
      std::thread::sleep(Duration::from_millis(100));
      self.pulled.load(Ordering::Relaxed) == before
    }

    // Still inside the mix: not pulling, and not come back out of it.
    fn waiting(&self) -> bool {
      self.stuck() && !self.exited.load(Ordering::Acquire)
    }
  }

  // What a session holds for a FakeOutput. Dropping it stops the output, as
  // dropping a device's stream does.
  struct FakeDevice(FakeOutput);

  impl Drop for FakeDevice {
    fn drop(&mut self) {
      self.0.let_go();
    }
  }

  // An output that never starts pulls nothing at all.
  fn fake_output(mut mix: impl Iterator<Item = Sample> + Send + 'static, gone: Arc<AtomicBool>, starts: bool) -> FakeOutput {
    let output = FakeOutput {
      pulled: Arc::new(AtomicU64::new(0)),
      done: Arc::new(AtomicBool::new(!starts)),
      gone,
      exited: Arc::new(AtomicBool::new(false)),
    };
    let (pulled, done, exited) = (output.pulled.clone(), output.done.clone(), output.exited.clone());
    std::thread::spawn(move || {
      while !done.load(Ordering::Relaxed) {
        // 10 ms of it.
        for _ in 0..882 {
          mix.next();
        }
        pulled.fetch_add(882, Ordering::Relaxed);
        std::thread::sleep(Duration::from_millis(10));
      }
      exited.store(true, Ordering::Release);
    });
    output
  }

  // Stand-in devices for a PlaybackState: every output opened is a
  // FakeOutput, kept here for the test to stop. While `refuse` is set none
  // opens, as on a machine with no output at all; while `silent` is set
  // they open but never start.
  #[derive(Default)]
  struct FakeDevices {
    opened: Mutex<Vec<FakeOutput>>,
    refuse: AtomicBool,
    silent: AtomicBool,
  }

  impl FakeDevices {
    fn opener(self: &Arc<Self>) -> Arc<OpenOutput> {
      let devices = self.clone();
      Arc::new(move |_saved: &Option<String>, tap: Tap, gone: Arc<AtomicBool>| {
        if devices.refuse.load(Ordering::Relaxed) {
          return Err("no output device".to_string());
        }
        let output = fake_output(tap, gone, !devices.silent.load(Ordering::Relaxed));
        devices.opened.lock().unwrap().push(output.clone());
        Ok(Box::new(FakeDevice(output)) as Box<dyn Send>)
      })
    }

    fn count(&self) -> usize {
      self.opened.lock().unwrap().len()
    }

    fn output(&self, index: usize) -> FakeOutput {
      self.opened.lock().unwrap()[index].clone()
    }
  }

  // A session with nothing queued yet, on its first output, as
  // ensure_session leaves it.
  fn new_session(state: &PlaybackState) -> Session {
    let (sink, mix) = Player::new();
    let feed = Arc::new(Feed::new(mix));
    let output = open_output(&*state.open_output, &None, &feed).unwrap();
    Session {
      output: Some(output),
      feed,
      watch: OutputWatch::default(),
      sink: Arc::new(sink),
      generation: 0,
      queue: VecDeque::new(),
      pending: VecDeque::new(),
      opening: false,
      announce_owed: false,
      full_order: Vec::new(),
      start: StartTimes::default(),
    }
  }

  // A session playing one track through a FakeOutput, as queue_enqueue
  // leaves it, and the track's player. Dropping it stops the session.
  struct Playing {
    state: Arc<PlaybackState>,
    sink: Arc<Player>,
    output: FakeOutput,
    devices: Arc<FakeDevices>,
  }

  impl Drop for Playing {
    fn drop(&mut self) {
      self.state.stop();
    }
  }

  fn playing(reader: NetworkAheadReader) -> Playing {
    let devices = Arc::new(FakeDevices::default());
    let state = Arc::new(PlaybackState::with_outputs(devices.opener()));
    let mut session = new_session(&state);
    let sink = session.sink.clone();
    append_opened(&mut session, track(1), decode(reader, "01.wav", true).unwrap());
    *state.session.lock().unwrap() = Some(session);
    Playing { state, sink, output: devices.output(0), devices }
  }

  // Runs the real monitor thread on a Playing session, and records what it
  // tells the frontend.
  fn monitored(playing: &Playing) -> Arc<Mutex<Vec<PlaybackEvent>>> {
    let events = Arc::new(Mutex::new(Vec::new()));
    let recorded = events.clone();
    spawn_monitor(&playing.state, Arc::new(move |event| recorded.lock().unwrap().push(event)), 0);
    events
  }

  fn outputs_lost(events: &Mutex<Vec<PlaybackEvent>>) -> usize {
    events.lock().unwrap().iter().filter(|event| matches!(event, PlaybackEvent::OutputLost(_))).count()
  }

  fn local_wav(name: &str, seconds: u32) -> (std::path::PathBuf, NetworkAheadReader) {
    let dir = scratch_dir(name);
    let path = dir.join("01.wav");
    std::fs::write(&path, wav_bytes(seconds)).unwrap();
    let reader = NetworkAheadReader::new(File::open(&path).unwrap()).unwrap();
    (dir, reader)
  }

  // `seconds` of WAV as a stream whose first `head` bytes arrive and then
  // nothing more, its connection held open until the returned sender is
  // dropped. `asked` records each offset it's asked for again from.
  fn stalled_wav(seconds: u32, head: usize, stall_limit: Duration) -> (NetworkAheadReader, Arc<Mutex<Vec<u64>>>, std::sync::mpsc::Sender<()>) {
    let wav = wav_bytes(seconds);
    let (release, hold) = std::sync::mpsc::channel();
    let asked = Arc::new(Mutex::new(Vec::new()));
    let reopen: Reopen = {
      let asked = asked.clone();
      Box::new(move |at| {
        asked.lock().unwrap().push(at);
        Err(io::Error::other("the server is stalled"))
      })
    };
    let body = Box::new(Trickle { data: wav[..head].to_vec(), head, hold });
    (NetworkAheadReader::start(body, wav.len() as u64, Some(reopen), Some(stall_limit)), asked, release)
  }

  // Runs `f` on a thread of its own and gives it `limit` to finish. None if
  // it hasn't, in which case it's left running.
  fn within<T: Send + 'static>(limit: Duration, f: impl FnOnce() -> T + Send + 'static) -> Option<T> {
    let (done, result) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
      let _ = done.send(f());
    });
    result.recv_timeout(limit).ok()
  }

  // The controls a waiting seek mustn't hold up, by name.
  type Control = (&'static str, fn(&PlaybackState));
  const PAUSE_SKIP_STOP: [Control; 3] = [("pause", PlaybackState::pause), ("skip", PlaybackState::skip), ("stop", PlaybackState::stop)];

  fn wait_until(limit: Duration, mut ready: impl FnMut() -> bool) -> bool {
    let start = std::time::Instant::now();
    while start.elapsed() < limit {
      if ready() {
        return true;
      }
      std::thread::sleep(Duration::from_millis(10));
    }
    ready()
  }

  // Issue #387. A seek lands past the edge of a stream that stopped
  // arriving, close enough to wait for it rather than ask the server again.
  // 6.5 s isn't on one of the decoder's packet boundaries, so rodio decodes
  // its way there from the boundary before it, one sample at a time, and the
  // read for every one of those samples waited out the stall limit afresh.
  // At 20 s a sample, that's hours inside the output's callback: no sound,
  // a frozen position, and no new request to the server.
  #[test]
  fn a_seek_past_where_a_stalled_stream_got_to_ends_the_track_within_the_stall_limit() {
    // 1 MiB of a 30 s WAV is 5.9 s of it, and 6.5 s is 1.15 MB in.
    let (reader, asked, _connection) = stalled_wav(30, 1 << 20, Duration::from_millis(200));
    let playing = playing(reader);
    std::thread::sleep(Duration::from_millis(300));

    let state = playing.state.clone();
    let seeked = within(Duration::from_secs(3), move || state.seek(6_500));

    assert!(seeked.is_some(), "the seek was still waiting on the stalled stream after 3 s");
    assert!(wait_until(Duration::from_secs(2), || playing.sink.empty()), "the track never ended");
    assert!(asked.lock().unwrap().is_empty(), "asked the server again from {:?}", asked.lock().unwrap());
  }

  // The rest of #387: while that seek waited, so did every other control,
  // because queue_seek held the session lock they all take.
  #[test]
  fn pause_skip_and_stop_answer_while_a_seek_waits_on_a_stalled_stream() {
    let (reader, _asked, _connection) = stalled_wav(30, 1 << 20, Duration::from_secs(30));
    let playing = playing(reader);
    std::thread::sleep(Duration::from_millis(300));

    let state = playing.state.clone();
    let seeking = std::thread::spawn(move || state.seek(6_500));
    assert!(wait_until(Duration::from_secs(2), || playing.output.stuck()), "the seek never reached the stalled edge");
    assert!(!seeking.is_finished());

    for (control, run) in PAUSE_SKIP_STOP {
      let state = playing.state.clone();
      assert!(within(Duration::from_millis(500), move || run(&state)).is_some(), "{control} waited for the seek");
    }
  }

  // The likelier way into #387's own freeze. Its output had stopped:
  // coreaudiod held no audio-out assertion, and it keeps one for a callback
  // that's only stuck. Nothing ran the seek, try_seek waits for that with no
  // limit, and queue_seek held the session lock meanwhile. No network is
  // needed: this track is a local file.
  #[test]
  fn pause_skip_and_stop_answer_while_a_seek_waits_on_an_output_that_stopped() {
    let dir = scratch_dir("stopped-output");
    let path = dir.join("01.wav");
    std::fs::write(&path, wav_bytes(10)).unwrap();
    let playing = playing(NetworkAheadReader::new(File::open(&path).unwrap()).unwrap());
    std::thread::sleep(Duration::from_millis(100));
    playing.output.stop();

    let state = playing.state.clone();
    let seeking = std::thread::spawn(move || state.seek(5_000));
    std::thread::sleep(Duration::from_millis(300));
    assert!(!seeking.is_finished());

    for (control, run) in PAUSE_SKIP_STOP {
      let state = playing.state.clone();
      assert!(within(Duration::from_millis(500), move || run(&state)).is_some(), "{control} waited for the seek");
    }
    std::fs::remove_dir_all(&dir).unwrap();
  }

  // Issue #426: with nothing to replace the output that stopped, the seek
  // waiting on it gives up within the limit, and says why.
  #[test]
  fn a_seek_on_an_output_that_stopped_gives_up_within_the_limit_and_says_so() {
    let (dir, reader) = local_wav("seek-limit", 10);
    let playing = playing(reader);
    std::thread::sleep(Duration::from_millis(100));
    playing.output.stop();

    let state = playing.state.clone();
    let start = std::time::Instant::now();
    let seeked = within(SEEK_LIMIT + Duration::from_secs(2), move || state.seek(5_000));

    let err = seeked.expect("the seek was still waiting past the limit").unwrap_err();
    assert!(err.contains("didn't carry out the seek"), "{err}");
    assert!(start.elapsed() >= SEEK_LIMIT - Duration::from_millis(100), "gave up after {:?}", start.elapsed());
    std::fs::remove_dir_all(&dir).unwrap();
  }

  // The rest of #426, and what was most likely #387's 2026-10-12 freeze: the
  // output stops without a word. Within a few seconds the monitor opens
  // another, and the track carries on from where it was, not from its start.
  #[test]
  fn an_output_that_stops_is_replaced_and_the_track_carries_on_from_where_it_was() {
    let (dir, reader) = local_wav("output-stops", 30);
    let playing = playing(reader);
    let events = monitored(&playing);
    std::thread::sleep(Duration::from_millis(600));

    playing.output.stop();
    let start = std::time::Instant::now();
    std::thread::sleep(Duration::from_millis(50));
    let stopped_at = playing.sink.get_pos();
    assert!(stopped_at >= Duration::from_millis(300), "it never played: {stopped_at:?}");

    assert!(wait_until(Duration::from_secs(4), || playing.devices.count() == 2), "the stopped output was never replaced");
    assert!(start.elapsed() < Duration::from_millis(3500), "noticed only after {:?}", start.elapsed());
    assert!(!playing.devices.output(1).stuck(), "the new output isn't playing");
    let carried_on = playing.sink.get_pos();
    assert!(carried_on > stopped_at, "{carried_on:?} isn't past {stopped_at:?}");
    assert!(carried_on < stopped_at + Duration::from_secs(1), "{carried_on:?} skipped ahead of {stopped_at:?}");
    assert!(!playing.sink.is_paused());
    assert_eq!(outputs_lost(&events), 0);
    std::fs::remove_dir_all(&dir).unwrap();
  }

  // An output whose device's error callback says it has gone (cpal's
  // DeviceNotAvailable) is replaced on the next tick, without waiting for
  // its silence to add up.
  #[test]
  fn an_output_whose_device_went_away_is_replaced_at_once() {
    let (dir, reader) = local_wav("device-gone", 10);
    let playing = playing(reader);
    let _events = monitored(&playing);
    std::thread::sleep(Duration::from_millis(300));

    playing.output.gone.store(true, Ordering::Relaxed);
    playing.output.stop();

    assert!(wait_until(Duration::from_millis(700), || playing.devices.count() == 2), "the output wasn't replaced at once");
    assert!(!playing.devices.output(1).stuck(), "the new output isn't playing");
    std::fs::remove_dir_all(&dir).unwrap();
  }

  // #387's exact report: a seek made just as the output stopped. It lands on
  // the replacement output, inside the seek limit.
  #[test]
  fn a_seek_waiting_on_an_output_that_stopped_lands_on_its_replacement() {
    let (dir, reader) = local_wav("seek-replaced", 10);
    let playing = playing(reader);
    let _events = monitored(&playing);
    std::thread::sleep(Duration::from_millis(300));
    playing.output.stop();

    let state = playing.state.clone();
    let seeked = within(SEEK_LIMIT + Duration::from_secs(1), move || state.seek(5_000));

    assert_eq!(seeked, Some(Ok(())));
    assert!(wait_until(Duration::from_secs(1), || playing.sink.get_pos() >= Duration::from_secs(5)), "at {:?}", playing.sink.get_pos());
    std::fs::remove_dir_all(&dir).unwrap();
  }

  // Where no output opens in place of the one that stopped, the player
  // pauses and the transport is told, once. Controls still land without an
  // output, and play opens one as soon as there is one, carrying on from
  // where the track was.
  #[test]
  fn when_no_output_opens_in_place_of_one_that_stopped_the_transport_is_told() {
    let (dir, reader) = local_wav("no-output", 30);
    let playing = playing(reader);
    let events = monitored(&playing);
    std::thread::sleep(Duration::from_millis(300));

    playing.devices.refuse.store(true, Ordering::Relaxed);
    playing.output.stop();

    assert!(wait_until(Duration::from_secs(4), || outputs_lost(&events) == 1), "the transport was never told");
    let lost = events.lock().unwrap().iter().find(|event| matches!(event, PlaybackEvent::OutputLost(_))).cloned();
    assert!(matches!(lost, Some(PlaybackEvent::OutputLost(PlaybackError::NoOutputDevice { .. }))), "{lost:?}");
    assert!(playing.sink.is_paused());
    std::thread::sleep(Duration::from_millis(600));
    assert_eq!(outputs_lost(&events), 1, "told more than once");

    let state = playing.state.clone();
    assert_eq!(within(Duration::from_secs(2), move || state.seek(5_000)), Some(Ok(())), "a seek with no output didn't land");
    assert!(matches!(playing.state.play(), Err(PlaybackError::NoOutputDevice { .. })));

    playing.devices.refuse.store(false, Ordering::Relaxed);
    playing.state.play().expect("play opened no output");

    assert!(!playing.sink.is_paused());
    assert!(!playing.devices.output(playing.devices.count() - 1).stuck(), "the new output isn't playing");
    let position = playing.sink.get_pos();
    assert!(position > Duration::from_secs(5) && position < Duration::from_secs(6), "at {position:?}");
    std::fs::remove_dir_all(&dir).unwrap();
  }

  // A callback waiting inside a stalled read pulls nothing either, but its
  // output hasn't stopped, and a new one would wait on the same read. The
  // stall limit (or a skip) deals with that one.
  #[test]
  fn an_output_held_up_by_a_stalled_read_is_left_alone() {
    let (reader, _asked, _connection) = stalled_wav(30, 1 << 20, Duration::from_secs(30));
    let playing = playing(reader);
    let events = monitored(&playing);
    std::thread::sleep(Duration::from_millis(300));
    let state = playing.state.clone();
    std::thread::spawn(move || state.seek(6_500));
    assert!(wait_until(Duration::from_secs(2), || playing.output.stuck()), "the seek never reached the stalled edge");

    std::thread::sleep(Duration::from_secs(3));

    assert_eq!(playing.devices.count(), 1, "replaced an output that was waiting on a read");
    assert_eq!(outputs_lost(&events), 0);
  }

  // Outputs that open but never start get STARTING_TICKS each, a few in a
  // row, and then the transport is told rather than the monitor trying
  // forever. Run tick by tick, without the monitor's sleeps.
  #[test]
  fn outputs_that_never_start_are_given_up_on() {
    let devices = Arc::new(FakeDevices::default());
    devices.silent.store(true, Ordering::Relaxed);
    let state = PlaybackState::with_outputs(devices.opener());
    let mut session = new_session(&state);

    let mut checks = Vec::new();
    for _ in 0..(STARTING_TICKS * UNSTARTED_LIMIT) {
      checks.push(check_output(&mut session, &*state.open_output, || None));
    }

    let replaced = checks.iter().filter(|check| **check == OutputCheck::Replaced).count();
    assert_eq!(replaced as u32, UNSTARTED_LIMIT - 1);
    assert!(matches!(checks.last(), Some(OutputCheck::Lost(_))), "{:?}", checks.last());
    assert_eq!(devices.count() as u32, UNSTARTED_LIMIT);
    assert!(session.output.is_none());
    assert_eq!(check_output(&mut session, &*state.open_output, || None), OutputCheck::None);
  }

  // Answering isn't enough: until the output's callback comes back from the
  // stalled stream, a skip doesn't happen, and a stop's drop of the output
  // waits for it. Abandoning the track's reader brings it straight back:
  // after a skip it carries on pulling, and after a stop, whose dropped
  // output stops asking, its thread ends.
  #[test]
  fn skip_and_stop_let_go_of_a_seek_waiting_on_a_stalled_stream() {
    let controls: [Control; 2] = [("skip", PlaybackState::skip), ("stop", PlaybackState::stop)];
    for (control, run) in controls {
      let (reader, _asked, _connection) = stalled_wav(30, 1 << 20, STREAM_STALL_LIMIT);
      let playing = playing(reader);
      std::thread::sleep(Duration::from_millis(300));
      let state = playing.state.clone();
      let seeking = std::thread::spawn(move || state.seek(6_500));
      assert!(wait_until(Duration::from_secs(2), || playing.output.stuck()), "the seek never reached the stalled edge");

      run(&playing.state);

      assert!(wait_until(Duration::from_secs(1), || seeking.is_finished()), "the seek still waited after {control}");
      assert!(wait_until(Duration::from_secs(1), || !playing.output.waiting()), "the output's callback still waited after {control}");
    }
  }

  // Without a seek, too: a stream that stops arriving ends its track once
  // the stall limit runs out, the same way a dropped one does, and the
  // player moves on to the next.
  #[test]
  fn a_stream_that_stops_arriving_mid_track_ends_it_within_the_stall_limit() {
    // 64 KiB is the track's first 0.37 s.
    let (reader, _asked, _connection) = stalled_wav(30, 64 << 10, Duration::from_millis(200));
    let playing = playing(reader);

    assert!(wait_until(Duration::from_secs(2), || playing.sink.empty()), "the track never ended");
  }

  // usePlayback.ts switches on `kind` and reads these field names; this
  // pins the wire shape so a rename on either side fails here first.
  #[test]
  fn playback_error_serializes_as_a_kind_tagged_object() {
    let unreachable = PlaybackError::FileUnreachable {
      path: "/mnt/music/a.flac".into(),
      nearest_folder: Some("/mnt/music".into()),
      nearest_folder_empty: true,
      detail: "No such file or directory".into(),
    };
    assert_eq!(
      serde_json::to_value(&unreachable).unwrap(),
      serde_json::json!({
        "kind": "file_unreachable",
        "path": "/mnt/music/a.flac",
        "nearest_folder": "/mnt/music",
        "nearest_folder_empty": true,
        "detail": "No such file or directory",
      })
    );
    assert_eq!(
      serde_json::to_value(PlaybackError::Undecodable { path: "/a.flac".into(), detail: "bad".into() }).unwrap(),
      serde_json::json!({ "kind": "undecodable", "path": "/a.flac", "detail": "bad" })
    );
    assert_eq!(
      serde_json::to_value(PlaybackError::NoOutputDevice { detail: "none".into() }).unwrap(),
      serde_json::json!({ "kind": "no_output_device", "detail": "none" })
    );
  }

  // #270: the line a start logs adds the webview's steps to the session's
  // own, so it says when sound began and when the transport said playing.
  #[test]
  fn a_start_is_logged_step_by_step() {
    let timing = StartTiming { tracks: 500, waited_ms: 3, resolve_ms: 40, titles_ms: 0, stop_ms: 2, enqueue_ms: 130 };
    let start = StartTimes {
      output: Duration::from_millis(80),
      opens: vec![Duration::from_millis(30), Duration::from_millis(5)],
      sound: Some(Duration::from_millis(115)),
      enqueue: Some(Duration::from_millis(120)),
    };

    let line = describe_start(&timing, &start, Duration::from_millis(1));

    assert_eq!(
      line,
      "[playback] started 500 tracks: sound after 160 ms, playing after 176 ms. Waiting for the queue 3 ms, resolve 40 ms, \
       titles 0 ms, queue_stop 2 ms, queue_enqueue 130 ms (output 80 ms, opening and probing 30 ms, 5 ms, the other 498 tracks \
       5 ms, the call there and back 10 ms), queue_play 1 ms"
    );
  }

  // A PlaybackState on FakeDevices, and the folder its tracks are in.
  fn enqueueing(name: &str) -> (Arc<PlaybackState>, std::path::PathBuf) {
    let devices = Arc::new(FakeDevices::default());
    let dir = scratch_dir(name);
    std::fs::write(dir.join("01.wav"), wav_bytes(30)).unwrap();
    (Arc::new(PlaybackState::with_outputs(devices.opener())), dir)
  }

  fn numbered_track(id: i64, path: &Path) -> QueueTrack {
    QueueTrack { recording_node_id: id, ..at_path(path) }
  }

  fn quiet() -> Emit {
    Arc::new(|_| {})
  }

  // #270: a 500-track shuffle used to make 500 queue_enqueue calls before
  // queue_play. One call hands the whole queue over: the first OPEN_AHEAD
  // opened and playing, the rest pending in order, and repeat-all's
  // full_order the queue as it was given.
  #[test]
  fn a_whole_queue_is_handed_over_in_one_call() {
    let (state, dir) = enqueueing("enqueue-all");
    let path = dir.join("01.wav");
    let tracks: Vec<QueueTrack> = (1..=500).map(|id| numbered_track(id, &path)).collect();

    let left_out = state.enqueue(tracks, &quiet());

    assert_eq!(left_out, Ok(vec![]));
    {
      let guard = state.session.lock().unwrap();
      let session = guard.as_ref().expect("no session");
      assert_eq!(ids(&Vec::from(session.queue.clone())), vec![1, 2]);
      assert_eq!(ids(&Vec::from(session.pending.clone())), (3..=500).collect::<Vec<_>>());
      assert_eq!(ids(&session.full_order), (1..=500).collect::<Vec<_>>());
      assert_eq!(session.sink.len(), OPEN_AHEAD);
      assert_eq!(session.start.opens.len(), OPEN_AHEAD);
      assert!(session.start.sound.is_some() && session.start.enqueue.is_some());
    }
    state.stop();
    std::fs::remove_dir_all(&dir).unwrap();
  }

  // The first track is the one about to play: if it won't open, nothing
  // after it is enqueued, the call fails with why, and no session is left
  // holding the output.
  #[test]
  fn a_first_track_that_wont_open_fails_the_call_and_enqueues_nothing() {
    let (state, dir) = enqueueing("enqueue-first-missing");
    let tracks = vec![numbered_track(1, &dir.join("gone.wav")), numbered_track(2, &dir.join("01.wav")), numbered_track(3, &dir.join("01.wav"))];

    let err = state.enqueue(tracks, &quiet()).unwrap_err();

    assert!(matches!(err, PlaybackError::FileUnreachable { .. }), "{err:?}");
    assert!(state.session.lock().unwrap().is_none());
    std::fs::remove_dir_all(&dir).unwrap();
  }

  // A later track that won't open is left out and said by id, for up next
  // to drop, and the next one opens in its place.
  #[test]
  fn a_later_track_that_wont_open_is_left_out_and_said() {
    let (state, dir) = enqueueing("enqueue-later-missing");
    let path = dir.join("01.wav");
    let tracks = vec![numbered_track(1, &path), numbered_track(2, &dir.join("gone.wav")), numbered_track(3, &path), numbered_track(4, &path)];

    let left_out = state.enqueue(tracks, &quiet());

    assert_eq!(left_out, Ok(vec![2]));
    {
      let guard = state.session.lock().unwrap();
      let session = guard.as_ref().expect("no session");
      assert_eq!(ids(&Vec::from(session.queue.clone())), vec![1, 3]);
      assert_eq!(ids(&Vec::from(session.pending.clone())), vec![4]);
      assert_eq!(ids(&session.full_order), vec![1, 3, 4]);
    }
    state.stop();
    std::fs::remove_dir_all(&dir).unwrap();
  }

  #[test]
  fn playback_state_defaults_to_repeat_off() {
    let state = PlaybackState::new();
    assert_eq!(*state.repeat_mode.lock().unwrap(), RepeatMode::Off);
  }

  // Only enumeration — no stream is opened, so this is safe to run in a
  // headless environment with no real output device (an empty Vec is a
  // legitimate result there, not a failure); a real device list is what
  // this was actually checked against in a normal desktop session.
  #[test]
  fn list_audio_devices_does_not_panic() {
    let result = list_audio_devices();
    assert!(result.is_ok());
  }

  #[test]
  fn listed_device_ids_are_unique_and_labelled() {
    let devices = list_audio_devices().expect("list devices");
    let mut ids: Vec<&str> = devices.iter().map(|d| d.id.as_str()).collect();
    ids.sort_unstable();
    ids.dedup();
    assert_eq!(ids.len(), devices.len(), "two devices share an id: {devices:?}");
    assert!(devices.iter().all(|d| !d.label.is_empty() && d.id.contains(':')), "{devices:?}");
  }

  #[test]
  fn saved_device_matches_by_id() {
    assert!(matches_saved_device("coreaudio:BuiltInSpeakerDevice", "coreaudio:BuiltInSpeakerDevice", "BuiltInSpeakerDevice", "MacBook Pro Speakers"));
  }

  // A preference saved under cpal 0.16 is a name, not an id. macOS and
  // Windows reported the same string as today's label; ALSA reported the
  // PCM id, today's id minus its "alsa:" host prefix.
  #[test]
  fn saved_device_from_before_ids_still_matches() {
    assert!(matches_saved_device("MacBook Pro Speakers", "coreaudio:BuiltInSpeakerDevice", "BuiltInSpeakerDevice", "MacBook Pro Speakers"));
    assert!(matches_saved_device("pipewire", "alsa:pipewire", "pipewire", "PipeWire Sound Server"));
  }

  #[test]
  fn saved_device_does_not_match_a_different_device() {
    assert!(!matches_saved_device("alsa:pulse", "alsa:pipewire", "pipewire", "PipeWire Sound Server"));
    assert!(!matches_saved_device("", "alsa:pipewire", "pipewire", "PipeWire Sound Server"));
  }

  // Exercises the real audio engine against real hardware and a real file
  // — not run by default `cargo test` (needs a working audio device and
  // LEGATO_TEST_FILE pointed at a real audio file), but this is how
  // amplify_decibel/try_seek/get_pos were actually verified,
  // rather than just compiled and trusted.
  #[test]
  #[ignore]
  fn real_playback_smoke_test() {
    let path = std::env::var("LEGATO_TEST_FILE").expect("set LEGATO_TEST_FILE to a real audio file");
    let stream = DeviceSinkBuilder::open_default_sink().expect("open audio device");
    let sink = Player::connect_new(stream.mixer());

    let file = File::open(&path).expect("open test file");
    let reader = NetworkAheadReader::new(file).expect("start prefetching test file");
    let source = Decoder::new(reader).expect("decode test file");
    sink.append(source.amplify_decibel(-6.0)); // ReplayGain-style attenuation

    std::thread::sleep(Duration::from_millis(800));
    let pos_before = sink.get_pos();
    assert!(pos_before.as_millis() > 0, "playback should have advanced: {pos_before:?}");

    sink.try_seek(Duration::from_secs(30)).expect("seek should succeed mid-playback");
    std::thread::sleep(Duration::from_millis(300));
    let pos_after = sink.get_pos();
    assert!(pos_after.as_secs() >= 30, "seek should have jumped forward: {pos_after:?}");

    sink.stop();
  }

  // The same, for #426: a track playing silently through the real output
  // device, whose output is replaced as if the device had gone away. The
  // track carries on through a new real output from where it was, and a
  // seek still lands. Not run by default either: it needs an output device.
  #[test]
  #[ignore]
  fn real_output_replacement_smoke_test() {
    let (dir, reader) = local_wav("real-replace", 30);
    let state = Arc::new(PlaybackState::new());
    let mut session = new_session(&state);
    session.sink.set_volume(0.0);
    let sink = session.sink.clone();
    append_opened(&mut session, track(1), decode(reader, "01.wav", false).unwrap());
    let first = session.output.as_ref().unwrap().live.clone();
    let gone = session.output.as_ref().unwrap().gone.clone();
    *state.session.lock().unwrap() = Some(session);
    let events = Arc::new(Mutex::new(Vec::new()));
    let recorded = events.clone();
    spawn_monitor(&state, Arc::new(move |event| recorded.lock().unwrap().push(event)), 0);
    std::thread::sleep(Duration::from_secs(1));
    let before = sink.get_pos();
    eprintln!("on the first output after 1 s: {before:?}");
    assert!(before >= Duration::from_millis(500), "it never played: {before:?}");

    // What the device's error callback does on DeviceNotAvailable.
    gone.store(true, Ordering::Relaxed);
    let replaced = |state: &PlaybackState| {
      state.session.lock().unwrap().as_ref().and_then(|s| s.output.as_ref()).is_some_and(|o| !Arc::ptr_eq(&o.live, &first))
    };
    let start = std::time::Instant::now();
    assert!(wait_until(Duration::from_secs(1), || replaced(&state)), "the output was never replaced");
    eprintln!("replaced after {:?}", start.elapsed());
    assert!(!first.load(Ordering::Relaxed), "the old output's tap still runs");

    std::thread::sleep(Duration::from_secs(1));
    let after = sink.get_pos();
    eprintln!("on the new output 1 s later: {after:?}");
    assert!(after > before + Duration::from_millis(500) && after < before + Duration::from_secs(3), "{before:?} -> {after:?}");

    let started = std::time::Instant::now();
    assert_eq!(state.seek(20_000), Ok(()));
    eprintln!("seek to 20 s landed in {:?}, at {:?}", started.elapsed(), sink.get_pos());
    assert!(sink.get_pos() >= Duration::from_secs(20));
    assert!(events.lock().unwrap().iter().all(|event| !matches!(event, PlaybackEvent::OutputLost(_))));
    state.stop();
    std::fs::remove_dir_all(&dir).unwrap();
  }

  // The same, for #185: a track whose file isn't on this machine, played
  // from a real Legato server's stream through the real output device.
  // Not run by default either: set LEGATO_TEST_STREAM_URL to a track's
  // GET /api/v1/files/:id/stream?quality=original&t=<media ticket>, a track
  // at least 40 s long.
  #[test]
  #[ignore]
  fn real_stream_smoke_test() {
    let url = std::env::var("LEGATO_TEST_STREAM_URL").expect("set LEGATO_TEST_STREAM_URL to a server's stream URL");
    let missing = std::env::temp_dir().join(format!("legato-not-mounted-{}/01.flac", std::process::id()));

    let opened = open_source(&streamed(&missing, &url)).expect("stream the track");
    assert!(opened.streaming);

    let stream = DeviceSinkBuilder::open_default_sink().expect("open audio device");
    let sink = Player::connect_new(stream.mixer());
    sink.set_volume(0.2);
    sink.append(opened.source.amplify_decibel(-6.0));

    std::thread::sleep(Duration::from_millis(800));
    assert!(sink.get_pos().as_millis() > 0, "playback should have advanced: {:?}", sink.get_pos());

    sink.try_seek(Duration::from_secs(30)).expect("seek forward");
    std::thread::sleep(Duration::from_millis(300));
    assert!(sink.get_pos().as_secs() >= 30, "seek should have jumped forward: {:?}", sink.get_pos());

    sink.try_seek(Duration::from_secs(5)).expect("seek back");
    std::thread::sleep(Duration::from_millis(300));
    let back = sink.get_pos();
    assert!(back.as_secs() >= 5 && back.as_secs() < 30, "seek should have jumped back: {back:?}");

    sink.stop();
  }
}
