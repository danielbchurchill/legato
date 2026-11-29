//! Adding music from the desktop app (#530): reading the folders someone
//! chose (their files, sizes and tags) and sending the planned files to the
//! server, one PUT each, with progress. The server plans and writes
//! (server/src/routes/import.ts); this side only reads local files, so the
//! webview never holds a file's bytes.

use std::fs::{self, File};
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, UNIX_EPOCH};

use lofty::config::ParseOptions;
use lofty::prelude::*;
use lofty::probe::Probe;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};

/// The scanner's audio formats (server/src/scan/walk.ts), so the app reads
/// tags from exactly the files the server will count as tracks.
const AUDIO_EXTENSIONS: &[&str] = &["flac", "mp3", "m4a", "ogg", "wav", "ape"];
/// Audio the server doesn't read yet. A folder of only these isn't an album
/// to the planner, so the panel says they were left out rather than letting
/// them vanish.
const UNSUPPORTED_AUDIO: &[&str] = &["aif", "aiff", "aifc", "wma", "m4p", "opus", "dsf", "dff", "wv", "mpc", "caf", "mka", "m4b"];
const ARCHIVES: &[&str] = &["zip", "rar", "7z"];

pub const READING_EVENT: &str = "import://reading";
pub const PROGRESS_EVENT: &str = "import://progress";

/// Never sent: what the server's planner drops (server/src/import/plan.ts's
/// isJunk) plus the scanner's junk list (server/src/scan/junk.ts).
fn is_junk(name: &str) -> bool {
  let lower = name.to_lowercase();
  name.starts_with('.')
    || lower == "thumbs.db"
    || lower == "desktop.ini"
    || name.starts_with("Torrent_downloaded_from_")
    || matches!(name, "lost+found" | "System Volume Information" | "@eaDir" | "#recycle" | "#snapshot")
}

fn extension(path: &Path) -> String {
  path.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase()
}

#[derive(Serialize, Default, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FileTags {
  #[serde(skip_serializing_if = "Option::is_none")]
  pub artist: Option<String>,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub album_artist: Option<String>,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub album: Option<String>,
}

#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ChosenFile {
  /// Relative to the chosen folder, with forward slashes.
  pub path: String,
  pub size: u64,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub mtime_ms: Option<u64>,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub tags: Option<FileTags>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ChosenFolder {
  pub name: String,
  /// The folder on this computer, which uploads read files from.
  pub root: String,
  pub files: Vec<ChosenFile>,
  /// Relative paths of archives, which have to be unpacked before their
  /// music can be added.
  pub archives: Vec<String>,
  /// Relative paths of audio files in formats the server doesn't read.
  pub unsupported: Vec<String>,
}

/// Drops a folder that's the same as, or inside, another chosen one, so no
/// file is listed twice.
fn outermost(mut paths: Vec<PathBuf>) -> Vec<PathBuf> {
  paths.sort();
  paths.dedup();
  let all = paths.clone();
  paths.into_iter().filter(|p| !all.iter().any(|other| other != p && p.starts_with(other))).collect()
}

/// Every file under `root` worth sending, without following symlinked
/// folders (a link back up the tree would never end).
fn walk(root: &Path) -> io::Result<Vec<(String, PathBuf, fs::Metadata)>> {
  let mut found = Vec::new();
  let mut stack = vec![(root.to_path_buf(), String::new())];
  while let Some((dir, prefix)) = stack.pop() {
    let mut entries: Vec<_> = fs::read_dir(&dir)?.filter_map(Result::ok).collect();
    entries.sort_by_key(|e| e.file_name());
    for entry in entries {
      let Some(name) = entry.file_name().to_str().map(str::to_owned) else { continue };
      if is_junk(&name) {
        continue;
      }
      let relative = if prefix.is_empty() { name.clone() } else { format!("{prefix}/{name}") };
      let Ok(file_type) = entry.file_type() else { continue };
      if file_type.is_dir() {
        stack.push((entry.path(), relative));
      } else if let Ok(metadata) = fs::metadata(entry.path()) {
        if metadata.is_file() {
          found.push((relative, entry.path(), metadata));
        }
      }
    }
  }
  found.sort_by(|a, b| a.0.cmp(&b.0));
  Ok(found)
}

/// Artist, album artist and album, or None for a file whose tags can't be
/// read; the planner names those from their folder.
pub fn read_tags(path: &Path) -> Option<FileTags> {
  let tagged = Probe::open(path).ok()?.options(ParseOptions::new().read_properties(false)).read().ok()?;
  let tag = tagged.primary_tag().or_else(|| tagged.first_tag())?;
  let clean = |value: Option<String>| value.map(|v| v.trim().to_owned()).filter(|v| !v.is_empty());
  let tags = FileTags {
    artist: clean(tag.artist().map(|v| v.to_string())),
    album_artist: clean(tag.get_string(&ItemKey::AlbumArtist).map(str::to_owned)),
    album: clean(tag.album().map(|v| v.to_string())),
  };
  Some(tags)
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Reading {
  done: usize,
  total: usize,
}

pub fn read_folders(paths: Vec<String>, mut on_progress: impl FnMut(usize, usize)) -> Result<Vec<ChosenFolder>, String> {
  let roots = outermost(paths.into_iter().map(PathBuf::from).collect());
  let mut walked = Vec::new();
  for root in roots {
    if !root.is_dir() {
      return Err(format!("{} isn't a folder.", root.display()));
    }
    let files = walk(&root).map_err(|e| format!("Couldn't read {}: {e}", root.display()))?;
    walked.push((root, files));
  }
  let total: usize = walked.iter().map(|(_, files)| files.iter().filter(|f| AUDIO_EXTENSIONS.contains(&extension(&f.1).as_str())).count()).sum();
  let mut done = 0;
  let mut last = Instant::now();
  let mut folders = Vec::new();
  for (root, files) in walked {
    let mut folder = ChosenFolder {
      name: root.file_name().and_then(|n| n.to_str()).unwrap_or("Music").to_owned(),
      root: root.to_string_lossy().into_owned(),
      files: Vec::new(),
      archives: Vec::new(),
      unsupported: Vec::new(),
    };
    for (relative, path, metadata) in files {
      let ext = extension(&path);
      let tags = if AUDIO_EXTENSIONS.contains(&ext.as_str()) {
        done += 1;
        if last.elapsed() > Duration::from_millis(150) {
          on_progress(done, total);
          last = Instant::now();
        }
        read_tags(&path)
      } else {
        None
      };
      if ARCHIVES.contains(&ext.as_str()) {
        folder.archives.push(relative.clone());
      } else if UNSUPPORTED_AUDIO.contains(&ext.as_str()) {
        folder.unsupported.push(relative.clone());
      }
      let mtime_ms = metadata.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_millis() as u64);
      folder.files.push(ChosenFile { path: relative, size: metadata.len(), mtime_ms, tags });
    }
    folders.push(folder);
  }
  on_progress(done, total);
  Ok(folders)
}

/// Reads the chosen folders: every file worth sending, its size and
/// modified time, and the tags of the audio files.
#[tauri::command]
pub async fn import_read_folders(app: AppHandle, paths: Vec<String>) -> Result<Vec<ChosenFolder>, String> {
  tauri::async_runtime::spawn_blocking(move || {
    read_folders(paths, |done, total| {
      let _ = app.emit(READING_EVENT, Reading { done, total });
    })
  })
  .await
  .map_err(|e| e.to_string())?
}

/// The folders among paths dropped on the window. A drop of files (a cover
/// image onto the cover picker, an .m3u onto the playlist import) isn't
/// adding music, so it gets an empty answer and the panel stays shut.
#[tauri::command]
pub fn import_folders_only(paths: Vec<String>) -> Vec<String> {
  paths.into_iter().filter(|p| Path::new(p).is_dir()).collect()
}

// --- Sending files -----------------------------------------------------------

#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct UploadFile {
  pub n: u32,
  pub local_path: String,
  pub size: u64,
  pub mtime_ms: Option<u64>,
}

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct UploadRequest {
  /// The server's API base, as the webview uses it (…/api/v1).
  pub api_base: String,
  pub token: String,
  pub session_id: String,
  pub files: Vec<UploadFile>,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FileFailure {
  pub n: u32,
  pub reason: String,
  pub message: String,
}

#[derive(Serialize, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct UploadResult {
  pub copied: u32,
  pub already_there: u32,
  pub failed: Vec<FileFailure>,
  pub cancelled: bool,
  /// Why sending stopped before the last file, when it did: the server
  /// stopped answering, or the session ended.
  pub stopped: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
  pub n: u32,
  pub file_bytes: u64,
  pub file_size: u64,
  pub done_bytes: u64,
  pub total_bytes: u64,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub status: Option<String>,
}

/// One import's cancel switch at a time.
#[derive(Default)]
pub struct ImportState(Mutex<Option<Arc<AtomicBool>>>);

/// Counts what's read through it, for progress, and stops when cancelled.
struct Counting<'a, R: Read> {
  inner: R,
  read: u64,
  cancel: &'a AtomicBool,
  on_read: &'a mut dyn FnMut(u64),
}

impl<R: Read> Read for Counting<'_, R> {
  fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
    if self.cancel.load(Ordering::SeqCst) {
      return Err(io::Error::new(io::ErrorKind::Interrupted, "cancelled"));
    }
    let n = self.inner.read(buf)?;
    self.read += n as u64;
    (self.on_read)(self.read);
    Ok(n)
  }
}

fn agent() -> ureq::Agent {
  let tls = ureq::tls::TlsConfig::builder().root_certs(ureq::tls::RootCerts::PlatformVerifier).build();
  ureq::Agent::config_builder()
    .tls_config(tls)
    .http_status_as_error(false)
    .timeout_connect(Some(Duration::from_secs(10)))
    // After the last byte the server flushes the file to disk before it
    // answers, which a slow USB drive can take a while over.
    .timeout_recv_response(Some(Duration::from_secs(120)))
    .build()
    .into()
}

enum Sent {
  Done(String),
  Refused { status: u16, reason: String, message: String },
  /// The request didn't get an answer: the network, or the server stopping.
  Failed(String),
  Cancelled,
}

fn send_one(agent: &ureq::Agent, request: &UploadRequest, file: &UploadFile, cancel: &AtomicBool, on_read: &mut dyn FnMut(u64)) -> Sent {
  let url = format!("{}/import/sessions/{}/files/{}", request.api_base.trim_end_matches('/'), request.session_id, file.n);
  let handle = match File::open(&file.local_path) {
    Ok(h) => h,
    Err(e) => return Sent::Refused { status: 0, reason: "unreadable".into(), message: format!("Couldn't open it here: {e}") },
  };
  match handle.metadata() {
    Ok(m) if m.len() == file.size => {}
    _ => return Sent::Refused { status: 0, reason: "changed".into(), message: "It changed since the import was planned; plan again to include it.".into() },
  }
  let mut body = Counting { inner: handle, read: 0, cancel, on_read };
  let mut builder = agent
    .put(&url)
    .header("Authorization", &format!("Bearer {}", request.token))
    .header("Content-Type", "application/octet-stream")
    .header("Content-Length", &file.size.to_string());
  if let Some(mtime) = file.mtime_ms {
    builder = builder.header("X-Legato-Mtime", &mtime.to_string());
  }
  let response = builder.send(ureq::SendBody::from_reader(&mut body));
  if cancel.load(Ordering::SeqCst) {
    return Sent::Cancelled;
  }
  let mut response = match response {
    Ok(r) => r,
    Err(e) => return Sent::Failed(e.to_string()),
  };
  let status = response.status().as_u16();
  let body = response.body_mut().read_to_string().unwrap_or_default();
  let json: serde_json::Value = serde_json::from_str(&body).unwrap_or(serde_json::Value::Null);
  let text = |key: &str| json.get(key).and_then(|v| v.as_str()).unwrap_or("").to_owned();
  if (200..300).contains(&status) {
    Sent::Done(text("status"))
  } else {
    let message = text("error");
    Sent::Refused { status, reason: text("reason"), message: if message.is_empty() { format!("The server answered {status}.") } else { message } }
  }
}

/// Sends each file in turn. A file the server refuses (a different file
/// already at its target, say) is reported and the rest go on; a request
/// that gets no answer is tried once more, then sending stops, since the
/// server or the network is down.
pub fn upload(request: &UploadRequest, cancel: &AtomicBool, mut emit: impl FnMut(Progress)) -> UploadResult {
  let agent = agent();
  let total_bytes: u64 = request.files.iter().map(|f| f.size).sum();
  let mut done_bytes = 0;
  let mut result = UploadResult::default();
  for file in &request.files {
    let mut attempt = 0;
    loop {
      attempt += 1;
      let mut last = Instant::now();
      let base = done_bytes;
      let mut on_read = |read: u64| {
        if last.elapsed() > Duration::from_millis(200) {
          last = Instant::now();
          emit(Progress { n: file.n, file_bytes: read, file_size: file.size, done_bytes: base + read, total_bytes, status: None });
        }
      };
      let sent = send_one(&agent, request, file, cancel, &mut on_read);
      match sent {
        Sent::Done(status) => {
          if status == "already_there" {
            result.already_there += 1;
          } else {
            result.copied += 1;
          }
          done_bytes += file.size;
          emit(Progress { n: file.n, file_bytes: file.size, file_size: file.size, done_bytes, total_bytes, status: Some(status) });
        }
        Sent::Refused { status, reason, message } => {
          if status == 404 && reason == "no_such_session" {
            result.stopped = Some(message);
            return result;
          }
          done_bytes += file.size;
          emit(Progress { n: file.n, file_bytes: file.size, file_size: file.size, done_bytes, total_bytes, status: Some("failed".into()) });
          result.failed.push(FileFailure { n: file.n, reason, message });
        }
        Sent::Failed(message) => {
          if attempt < 2 && !cancel.load(Ordering::SeqCst) {
            std::thread::sleep(Duration::from_secs(2));
            continue;
          }
          result.stopped = Some(format!("The server stopped answering: {message}"));
          return result;
        }
        Sent::Cancelled => {
          result.cancelled = true;
          return result;
        }
      }
      break;
    }
    if cancel.load(Ordering::SeqCst) {
      result.cancelled = true;
      return result;
    }
  }
  result
}

#[tauri::command]
pub async fn import_upload(app: AppHandle, state: State<'_, ImportState>, request: UploadRequest) -> Result<UploadResult, String> {
  let cancel = Arc::new(AtomicBool::new(false));
  if let Some(previous) = state.0.lock().unwrap().replace(cancel.clone()) {
    previous.store(true, Ordering::SeqCst);
  }
  let flag = cancel.clone();
  let result = tauri::async_runtime::spawn_blocking(move || {
    upload(&request, &flag, |progress| {
      let _ = app.emit(PROGRESS_EVENT, progress);
    })
  })
  .await
  .map_err(|e| e.to_string());
  let mut current = state.0.lock().unwrap();
  if current.as_ref().is_some_and(|f| Arc::ptr_eq(f, &cancel)) {
    *current = None;
  }
  result
}

#[tauri::command]
pub fn import_cancel(state: State<'_, ImportState>) {
  if let Some(flag) = state.0.lock().unwrap().take() {
    flag.store(true, Ordering::SeqCst);
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::io::{BufRead, BufReader, Write};
  use std::net::TcpListener;
  use std::sync::mpsc;

  fn temp_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("legato-import-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
  }

  fn touch(path: &Path, bytes: &[u8]) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, bytes).unwrap();
  }

  /// A WAV with a RIFF INFO list naming the artist (IART) and album (IPRD),
  /// built by hand so the test needs no audio tools.
  fn tagged_wav(artist: &str, album: &str) -> Vec<u8> {
    fn chunk(id: &[u8; 4], data: &[u8]) -> Vec<u8> {
      let mut out = id.to_vec();
      out.extend_from_slice(&(data.len() as u32).to_le_bytes());
      out.extend_from_slice(data);
      if data.len() % 2 == 1 {
        out.push(0);
      }
      out
    }
    let text = |s: &str| {
      let mut v = s.as_bytes().to_vec();
      v.push(0);
      v
    };
    let mut fmt = Vec::new();
    fmt.extend_from_slice(&1u16.to_le_bytes()); // PCM
    fmt.extend_from_slice(&1u16.to_le_bytes()); // mono
    fmt.extend_from_slice(&8000u32.to_le_bytes());
    fmt.extend_from_slice(&16000u32.to_le_bytes());
    fmt.extend_from_slice(&2u16.to_le_bytes());
    fmt.extend_from_slice(&16u16.to_le_bytes());
    let mut info = b"INFO".to_vec();
    info.extend(chunk(b"IART", &text(artist)));
    info.extend(chunk(b"IPRD", &text(album)));
    let mut body = b"WAVE".to_vec();
    body.extend(chunk(b"fmt ", &fmt));
    body.extend(chunk(b"data", &[0u8; 64]));
    body.extend(chunk(b"LIST", &info));
    chunk(b"RIFF", &body)
  }

  #[test]
  fn reads_a_folder_leaving_out_junk_and_noting_archives_and_unsupported_audio() {
    let root = temp_dir("walk");
    touch(&root.join("Album/01 Song.wav"), &tagged_wav("Fiona Apple", "Tidal"));
    touch(&root.join("Album/cover.jpg"), b"jpg");
    touch(&root.join("Album/Disc 2/01.flac"), b"not really flac");
    touch(&root.join("Album/.DS_Store"), b"x");
    touch(&root.join("Album/Thumbs.db"), b"x");
    touch(&root.join("Album/@eaDir/01.flac/thumb.jpg"), b"x");
    touch(&root.join("Album/old.aiff"), b"x");
    touch(&root.join("Another One.zip"), b"zip");
    let folders = read_folders(vec![root.to_string_lossy().into_owned(), root.join("Album").to_string_lossy().into_owned()], |_, _| {}).unwrap();
    assert_eq!(folders.len(), 1, "a folder inside another chosen one isn't listed twice");
    let folder = &folders[0];
    let paths: Vec<_> = folder.files.iter().map(|f| f.path.as_str()).collect();
    assert_eq!(paths, ["Album/01 Song.wav", "Album/Disc 2/01.flac", "Album/cover.jpg", "Album/old.aiff", "Another One.zip"]);
    assert_eq!(folder.archives, ["Another One.zip"]);
    assert_eq!(folder.unsupported, ["Album/old.aiff"]);
    let song = &folder.files[0];
    assert_eq!(song.tags, Some(FileTags { artist: Some("Fiona Apple".into()), album_artist: None, album: Some("Tidal".into()) }));
    assert!(song.mtime_ms.unwrap() > 1_500_000_000_000);
    assert_eq!(folder.files[1].tags, None, "an unreadable file has no tags, and the planner names it from its folder");
    let _ = fs::remove_dir_all(&root);
  }

  #[test]
  fn refuses_a_path_that_isnt_a_folder() {
    assert!(read_folders(vec!["/no/such/folder/anywhere".into()], |_, _| {}).is_err());
  }

  type Seen = (String, Vec<(String, String)>, Vec<u8>);

  /// A one-thread HTTP server that answers each PUT with `answer(n)`, and
  /// reports what it was sent.
  fn fake_server(answer: impl Fn(u32) -> (u16, String) + Send + 'static) -> (String, mpsc::Receiver<Seen>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}/api/v1", listener.local_addr().unwrap());
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
      for stream in listener.incoming() {
        let Ok(mut stream) = stream else { break };
        let mut reader = BufReader::new(stream.try_clone().unwrap());
        let mut line = String::new();
        reader.read_line(&mut line).unwrap();
        let target = line.split_whitespace().nth(1).unwrap_or("").to_owned();
        let mut headers = Vec::new();
        loop {
          let mut h = String::new();
          reader.read_line(&mut h).unwrap();
          let h = h.trim_end().to_owned();
          if h.is_empty() {
            break;
          }
          let (k, v) = h.split_once(':').unwrap();
          headers.push((k.trim().to_lowercase(), v.trim().to_owned()));
        }
        let length: usize = headers.iter().find(|(k, _)| k == "content-length").map(|(_, v)| v.parse().unwrap()).unwrap_or(0);
        let mut body = vec![0u8; length];
        reader.read_exact(&mut body).unwrap();
        let n: u32 = target.rsplit('/').next().unwrap().parse().unwrap_or(0);
        let (status, json) = answer(n);
        let _ = write!(stream, "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{json}", json.len());
        let _ = tx.send((target, headers, body));
      }
    });
    (base, rx)
  }

  fn request(base: &str, root: &Path, sizes: &[(&str, &[u8])]) -> UploadRequest {
    let files = sizes
      .iter()
      .enumerate()
      .map(|(n, (name, bytes))| {
        let path = root.join(name);
        touch(&path, bytes);
        UploadFile { n: n as u32, local_path: path.to_string_lossy().into_owned(), size: bytes.len() as u64, mtime_ms: Some(1_390_305_600_000) }
      })
      .collect();
    UploadRequest { api_base: base.into(), token: "session-token".into(), session_id: "abc".into(), files }
  }

  #[test]
  fn sends_each_file_with_its_length_token_and_time_and_reports_refusals() {
    let root = temp_dir("upload");
    let (base, seen) = fake_server(|n| {
      if n == 1 {
        (409, r#"{"error":"A different file is already there.","reason":"different_file_there"}"#.into())
      } else {
        (200, r#"{"status":"copied"}"#.into())
      }
    });
    let req = request(&base, &root, &[("a.flac", b"first file"), ("b.flac", b"second"), ("c.jpg", &[7u8; 70_000])]);
    let mut events = Vec::new();
    let result = upload(&req, &AtomicBool::new(false), |p| events.push(p));
    assert_eq!(result.copied, 2);
    assert_eq!(result.failed, vec![FileFailure { n: 1, reason: "different_file_there".into(), message: "A different file is already there.".into() }]);
    assert!(!result.cancelled && result.stopped.is_none());
    let first = seen.recv().unwrap();
    assert_eq!(first.0, "/api/v1/import/sessions/abc/files/0");
    let header = |name: &str| first.1.iter().find(|(k, _)| k == name).map(|(_, v)| v.clone());
    assert_eq!(header("content-length").as_deref(), Some("10"));
    assert_eq!(header("transfer-encoding"), None);
    assert_eq!(header("authorization").as_deref(), Some("Bearer session-token"));
    assert_eq!(header("x-legato-mtime").as_deref(), Some("1390305600000"));
    assert_eq!(first.2, b"first file");
    let _ = seen.recv().unwrap();
    assert_eq!(seen.recv().unwrap().2.len(), 70_000);
    let last = events.last().unwrap();
    assert_eq!((last.done_bytes, last.total_bytes, last.status.as_deref()), (70_016, 70_016, Some("copied")));
    let _ = fs::remove_dir_all(&root);
  }

  #[test]
  fn stops_when_the_session_is_gone() {
    let root = temp_dir("gone");
    let (base, _seen) = fake_server(|_| (404, r#"{"error":"That import session has ended.","reason":"no_such_session"}"#.into()));
    let result = upload(&request(&base, &root, &[("a.flac", b"x"), ("b.flac", b"y")]), &AtomicBool::new(false), |_| {});
    assert_eq!(result.stopped.as_deref(), Some("That import session has ended."));
    assert_eq!(result.copied + result.failed.len() as u32, 0);
    let _ = fs::remove_dir_all(&root);
  }

  #[test]
  fn notices_a_file_that_changed_since_the_plan() {
    let root = temp_dir("changed");
    let (base, _seen) = fake_server(|_| (200, r#"{"status":"copied"}"#.into()));
    let mut req = request(&base, &root, &[("a.flac", b"12345")]);
    req.files[0].size = 4;
    let result = upload(&req, &AtomicBool::new(false), |_| {});
    assert_eq!(result.failed[0].reason, "changed");
    let _ = fs::remove_dir_all(&root);
  }

  #[test]
  fn sends_nothing_once_cancelled() {
    let root = temp_dir("cancel");
    let (base, _seen) = fake_server(|_| (200, r#"{"status":"copied"}"#.into()));
    let result = upload(&request(&base, &root, &[("a.flac", b"x")]), &AtomicBool::new(true), |_| {});
    assert!(result.cancelled);
    assert_eq!(result.copied, 0);
    let _ = fs::remove_dir_all(&root);
  }

  #[test]
  fn stops_when_the_server_doesnt_answer() {
    let root = temp_dir("down");
    let port = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    let base = format!("http://127.0.0.1:{port}/api/v1");
    let result = upload(&request(&base, &root, &[("a.flac", b"x")]), &AtomicBool::new(false), |_| {});
    assert!(result.stopped.unwrap().starts_with("The server stopped answering"));
    let _ = fs::remove_dir_all(&root);
  }
}
