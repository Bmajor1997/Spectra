//! Local Relay decision log: what the developer decided about each Relay
//! request, kept on this device so Mission Control can show earlier launches.
//!
//! Only the decision record is stored: who asked whom, the purpose and the
//! developer's objective, the outcome and its times. The quoted agent response
//! and the generated prompt are never written, so a saved entry cannot be
//! replayed or dispatched again. Credential-like text is withheld before it is
//! written. Saved entries are read-only evidence.
//!
//! Layout: one file per repository, `<dir>/<repo id>.json`, holding a list of
//! entries, newest first. Files are written atomically and, on Unix, created
//! readable by the owner only.

use crate::guardian::sensitive;
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// An operating-system lock on `<repo id>.json.lock`, held while one process
/// reads, merges and rewrites a history file. The system releases it when the
/// holder closes the file or exits, even after a crash, so a lock is never
/// judged stale and removed (which two processes could otherwise both do, one
/// removing the other's new lock). The lock file itself stays, empty.
struct FileLock {
    _held: fs::File,
}

impl FileLock {
    fn acquire(path: PathBuf) -> Result<Self, String> {
        let mut options = fs::OpenOptions::new();
        options.read(true).write(true).create(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600).custom_flags(libc::O_NOFOLLOW);
        }
        let file = options
            .open(&path)
            .map_err(|_| "Cannot lock saved Relay history")?;
        let start = Instant::now();
        loop {
            match try_lock(&file) {
                Ok(true) => return Ok(Self { _held: file }),
                Ok(false) if start.elapsed() < LOCK_WAIT => {
                    std::thread::sleep(Duration::from_millis(20))
                }
                Ok(false) => {
                    return Err("Saved Relay history is busy in another Spectra window".into())
                }
                Err(_) => return Err("Cannot lock saved Relay history".into()),
            }
        }
    }
}

/// Take an exclusive lock on the whole file without waiting: false while another holds it.
#[cfg(unix)]
fn try_lock(file: &fs::File) -> std::io::Result<bool> {
    use std::os::unix::io::AsRawFd;
    // SAFETY: `flock` only reads the descriptor, which `file` keeps open for the call.
    if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } == 0 {
        return Ok(true);
    }
    let e = std::io::Error::last_os_error();
    if e.raw_os_error() == Some(libc::EWOULDBLOCK) {
        Ok(false)
    } else {
        Err(e)
    }
}

/// Take an exclusive lock on the whole file without waiting: false while another holds it.
#[cfg(windows)]
fn try_lock(file: &fs::File) -> std::io::Result<bool> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Foundation::ERROR_LOCK_VIOLATION;
    use windows_sys::Win32::Storage::FileSystem::{
        LockFileEx, LOCKFILE_EXCLUSIVE_LOCK, LOCKFILE_FAIL_IMMEDIATELY,
    };
    use windows_sys::Win32::System::IO::OVERLAPPED;
    // SAFETY: an all-zero OVERLAPPED is valid (offset 0, no event), and the
    // handle stays open for the call; the lock covers the whole file.
    let ok = unsafe {
        let mut overlapped: OVERLAPPED = std::mem::zeroed();
        LockFileEx(
            file.as_raw_handle(),
            LOCKFILE_EXCLUSIVE_LOCK | LOCKFILE_FAIL_IMMEDIATELY,
            0,
            u32::MAX,
            u32::MAX,
            &mut overlapped,
        )
    };
    if ok != 0 {
        return Ok(true);
    }
    let e = std::io::Error::last_os_error();
    if e.raw_os_error() == Some(ERROR_LOCK_VIOLATION as i32) {
        Ok(false)
    } else {
        Err(e)
    }
}

/// Writes run one at a time: each reads, merges and rewrites the file. Within
/// this process by this lock, and across processes by a lock file.
static WRITES: Mutex<()> = Mutex::new(());
/// How long to wait for another Spectra process to finish its write.
const LOCK_WAIT: Duration = Duration::from_secs(5);
static TMP_SEQ: AtomicU64 = AtomicU64::new(0);

/// Guardian's check plus the stricter patterns the Relay renderer refuses:
/// an `sk-` key anywhere and a URL carrying user information. Saved text is
/// evidence, so anything doubtful is withheld.
fn secret_like(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    sensitive(text)
        || assigns_credential(&lower)
        || lower.contains("sk-")
        || lower.split("://").skip(1).any(|rest| {
            rest.split(|c: char| c == '/' || c.is_whitespace() || c == '"' || c == '\'')
                .next()
                .is_some_and(|authority| authority.contains('@'))
        })
}

/// A credential assignment anywhere in the text, not only before a line's first
/// `:` or `=`: `dispatch failed: token=abc` or `{"access_token": "abc"}`.
/// The key word may be part of a longer name; what follows it (after the rest of
/// that name, quotes and spaces) must be `=` or `:`. Expects lowercase text.
fn assigns_credential(lower: &str) -> bool {
    const KEYS: [&str; 6] = [
        "password", "token", "secret", "api_key", "apikey", "api-key",
    ];
    KEYS.iter().any(|key| {
        lower.match_indices(key).any(|(at, k)| {
            lower[at + k.len()..]
                .trim_start_matches(|c: char| c.is_ascii_alphanumeric() || c == '_' || c == '-')
                .trim_start_matches(|c: char| c == '"' || c == '\'' || c.is_whitespace())
                .starts_with(['=', ':'])
        })
    })
}

/// Most decisions kept per repository; the oldest are dropped.
pub const MAX_ENTRIES: usize = 300;
/// Refuse to read a repository file larger than this.
pub const MAX_FILE_BYTES: u64 = 1024 * 1024;
const MAX_REASON: usize = 160;
const MAX_FAILURE: usize = 300;
const WITHHELD: &str = "[Withheld from saved Relay history: possible credential]";

const AGENTS: [&str; 2] = ["claude-code", "codex"];
const PURPOSES: [&str; 5] = [
    "Independent review",
    "Clarification",
    "Diagnostics",
    "Handoff",
    "Coordination",
];
/// Decided outcomes only: a pending request is never saved.
const STATUSES: [&str; 5] = ["denied", "expired", "submitted", "blocked", "started"];

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub id: String,
    pub at: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub decided: Option<u64>,
    pub from: String,
    pub slot: u32,
    pub target: String,
    pub destination: u32,
    pub purpose: String,
    pub reason: String,
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub failure: Option<String>,
    /// True when some text was replaced because it looked like a credential.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub withheld: bool,
}

/// Repository ids are opaque `r` + 16 hex digits; anything else could name another file.
pub fn valid_repo(repo: &str) -> bool {
    repo.len() == 17 && repo.starts_with('r') && repo[1..].bytes().all(|b| b.is_ascii_hexdigit())
}

fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
}

fn truncate(text: &str, max: usize) -> String {
    match text.char_indices().nth(max) {
        Some((i, _)) => format!("{}…", &text[..i]),
        None => text.to_owned(),
    }
}

/// Validate one entry; `None` drops it. Credential-like text is replaced.
fn clean(mut e: Entry) -> Option<Entry> {
    let known = valid_id(&e.id)
        && AGENTS.contains(&e.from.as_str())
        && AGENTS.contains(&e.target.as_str())
        && PURPOSES.contains(&e.purpose.as_str())
        && STATUSES.contains(&e.status.as_str())
        && (1..=999).contains(&e.slot)
        && (1..=999).contains(&e.destination);
    if !known {
        return None;
    }
    if secret_like(&e.reason) {
        e.reason = WITHHELD.to_owned();
        e.withheld = true;
    } else {
        e.reason = truncate(&e.reason, MAX_REASON);
    }
    e.failure = e.failure.map(|f| {
        if secret_like(&f) {
            e.withheld = true;
            WITHHELD.to_owned()
        } else {
            truncate(&f, MAX_FAILURE)
        }
    });
    Some(e)
}

/// Validate, de-duplicate by id (the first wins), sort newest first and cap.
pub fn sanitize(entries: Vec<Entry>) -> Vec<Entry> {
    let mut seen = std::collections::HashSet::new();
    let mut out: Vec<Entry> = entries
        .into_iter()
        .filter_map(clean)
        .filter(|e| seen.insert(e.id.clone()))
        .collect();
    out.sort_by(|a, b| b.at.cmp(&a.at).then_with(|| a.id.cmp(&b.id)));
    out.truncate(MAX_ENTRIES);
    out
}

pub struct Store {
    dir: PathBuf,
}

impl Store {
    pub fn new(dir: PathBuf) -> Self {
        Self { dir }
    }

    fn file(&self, repo: &str) -> Result<PathBuf, String> {
        if !valid_repo(repo) {
            return Err("Unknown repository".into());
        }
        Ok(self.dir.join(format!("{repo}.json")))
    }

    /// Saved decisions of a repository, newest first (empty when none).
    pub fn load(&self, repo: &str) -> Result<Vec<Entry>, String> {
        let file = self.file(repo)?;
        let Ok(meta) = fs::symlink_metadata(&file) else {
            return Ok(Vec::new());
        };
        if !meta.is_file() || meta.len() > MAX_FILE_BYTES {
            return Err("Saved Relay history is not a regular file or is too large".into());
        }
        let bytes = fs::read(&file).map_err(|_| "Cannot read saved Relay history")?;
        // A file that is not a JSON list is an error, so a save never replaces
        // it; single entries that do not parse are skipped. Re-validate on the
        // way out: the file is outside the app's control.
        let stored: Vec<serde_json::Value> = serde_json::from_slice(&bytes)
            .map_err(|_| "Saved Relay history cannot be read. Delete it to start saving again.")?;
        Ok(sanitize(
            stored
                .into_iter()
                .filter_map(|v| serde_json::from_value(v).ok())
                .collect(),
        ))
    }

    /// Add or update decisions by id, keeping the rest.
    pub fn record(&self, repo: &str, entries: Vec<Entry>) -> Result<(), String> {
        let mut all = sanitize(entries);
        if all.is_empty() {
            return Ok(());
        }
        let _one_at_a_time = WRITES.lock().map_err(|_| "Saved Relay history is busy")?;
        let _other_processes = self.lock(repo)?;
        all.extend(self.load(repo)?);
        self.write(repo, &sanitize(all))
    }

    /// Wait for other Spectra processes writing this repository's history.
    fn lock(&self, repo: &str) -> Result<FileLock, String> {
        let file = self.file(repo)?;
        fs::create_dir_all(&self.dir).map_err(|_| "Cannot create Relay history folder")?;
        if fs::symlink_metadata(&self.dir).map_or(true, |m| m.file_type().is_symlink()) {
            return Err("Unsafe Relay history location".into());
        }
        FileLock::acquire(file.with_extension("json.lock"))
    }

    /// Delete a repository's saved decisions.
    pub fn clear(&self, repo: &str) -> Result<(), String> {
        let _one_at_a_time = WRITES.lock().map_err(|_| "Saved Relay history is busy")?;
        let file = self.file(repo)?;
        if !self.dir.exists() {
            return Ok(());
        }
        let _other_processes = self.lock(repo)?;
        match fs::remove_file(&file) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(_) => Err("Cannot delete saved Relay history".into()),
        }
    }

    fn write(&self, repo: &str, all: &[Entry]) -> Result<(), String> {
        let file = self.file(repo)?;
        fs::create_dir_all(&self.dir).map_err(|_| "Cannot create Relay history folder")?;
        if fs::symlink_metadata(&self.dir).map_or(true, |m| m.file_type().is_symlink()) {
            return Err("Unsafe Relay history location".into());
        }
        if fs::symlink_metadata(&file).is_ok_and(|m| !m.is_file()) {
            return Err("Saved Relay history is not a regular file".into());
        }
        let json = serde_json::to_vec(all).map_err(|_| "Cannot encode Relay history")?;
        // A name of its own per write, so concurrent processes never share one.
        let tmp = self.dir.join(format!(
            "{repo}.json.{}.{}.tmp",
            std::process::id(),
            TMP_SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        let mut options = fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut out = options
            .open(&tmp)
            .map_err(|_| "Cannot write saved Relay history")?;
        out.write_all(&json)
            .and_then(|_| out.sync_all())
            .map_err(|_| "Cannot write saved Relay history")?;
        drop(out);
        fs::rename(&tmp, &file).map_err(|_| {
            let _ = fs::remove_file(&tmp);
            "Cannot write saved Relay history".into()
        })
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const REPO: &str = "r0123456789abcdef";

    fn entry(id: &str, at: u64, status: &str) -> Entry {
        Entry {
            id: id.into(),
            at,
            decided: Some(at + 1),
            from: "claude-code".into(),
            slot: 1,
            target: "codex".into(),
            destination: 2,
            purpose: "Independent review".into(),
            reason: "Check the parser change".into(),
            status: status.into(),
            failure: None,
            withheld: false,
        }
    }

    #[test]
    fn unknown_or_pending_entries_are_dropped() {
        let mut bad_agent = entry("a1", 1, "denied");
        bad_agent.target = "intruder".into();
        let mut bad_purpose = entry("a2", 2, "denied");
        bad_purpose.purpose = "Deploy".into();
        let mut bad_slot = entry("a3", 3, "denied");
        bad_slot.slot = 0;
        let out = sanitize(vec![
            bad_agent,
            bad_purpose,
            bad_slot,
            entry("a4", 4, "pending"),
            entry("../x", 5, "denied"),
            entry("a6", 6, "started"),
        ]);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].id, "a6");
    }

    #[test]
    fn credentials_are_withheld_and_text_bounded() {
        let mut secret = entry("b1", 1, "blocked");
        secret.reason = "use token: abc123".into();
        let mut failure = entry("b2", 2, "blocked");
        failure.failure = Some("ghp_0123456789abcdef in output".into());
        failure.reason = "r".repeat(MAX_REASON + 20);
        let out = sanitize(vec![secret, failure]);
        let by = |id: &str| out.iter().find(|e| e.id == id).unwrap();
        assert!(by("b1").withheld);
        assert_eq!(by("b1").reason, WITHHELD);
        assert!(by("b2").withheld);
        assert_eq!(by("b2").failure.as_deref(), Some(WITHHELD));
        assert_eq!(by("b2").reason.chars().count(), MAX_REASON + 1);
    }

    #[test]
    fn record_upserts_by_id_and_caps() {
        let d = tempfile::tempdir().unwrap();
        let store = Store::new(d.path().join("relay"));
        assert!(store.load(REPO).unwrap().is_empty());
        store
            .record(REPO, vec![entry("c1", 10, "submitted")])
            .unwrap();
        // The same request later reached a final state: the newer record wins.
        store
            .record(
                REPO,
                vec![entry("c1", 10, "started"), entry("c2", 20, "denied")],
            )
            .unwrap();
        let loaded = store.load(REPO).unwrap();
        assert_eq!(loaded.len(), 2);
        assert_eq!(loaded[0].id, "c2");
        assert_eq!(loaded[1].status, "started");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(store.dir().join(format!("{REPO}.json")))
                .unwrap()
                .permissions()
                .mode();
            assert_eq!(mode & 0o077, 0, "Relay history must be owner-only");
        }
        let many: Vec<Entry> = (0..MAX_ENTRIES as u64 + 5)
            .map(|i| entry(&format!("{i:x}"), 100 + i, "denied"))
            .collect();
        store.record(REPO, many).unwrap();
        let loaded = store.load(REPO).unwrap();
        assert_eq!(loaded.len(), MAX_ENTRIES);
        assert!(loaded.iter().all(|e| e.at >= 100));
        assert!(store
            .record("../etc", vec![entry("d1", 1, "denied")])
            .is_err());
        store.clear(REPO).unwrap();
        assert!(store.load(REPO).unwrap().is_empty());
        store.clear(REPO).unwrap();
    }

    #[test]
    fn tampered_file_is_filtered() {
        let d = tempfile::tempdir().unwrap();
        let store = Store::new(d.path().to_path_buf());
        fs::write(
            d.path().join(format!("{REPO}.json")),
            r#"[{"id":"e1","at":1,"from":"codex","slot":1,"target":"claude-code","destination":1,"purpose":"Handoff","reason":"password=hunter2","status":"denied"},{"id":"e2","at":2,"from":"codex","slot":1,"target":"claude-code","destination":1,"purpose":"Handoff","reason":"x","status":"pending"}]"#,
        )
        .unwrap();
        let loaded = store.load(REPO).unwrap();
        assert_eq!(loaded.len(), 1);
        assert!(loaded[0].withheld);
        fs::write(d.path().join(format!("{REPO}.json")), "not json").unwrap();
        assert!(
            store.load(REPO).is_err(),
            "an unreadable file is reported, never read as empty"
        );
    }

    #[cfg(unix)]
    #[test]
    fn symlinked_file_is_refused() {
        let d = tempfile::tempdir().unwrap();
        let outside = d.path().join("outside.json");
        fs::write(&outside, "[]").unwrap();
        let dir = d.path().join("relay");
        fs::create_dir_all(&dir).unwrap();
        std::os::unix::fs::symlink(&outside, dir.join(format!("{REPO}.json"))).unwrap();
        let store = Store::new(dir);
        assert!(store.load(REPO).is_err());
        assert!(store.record(REPO, vec![entry("f1", 1, "denied")]).is_err());
        assert_eq!(fs::read_to_string(&outside).unwrap(), "[]");
    }

    #[test]
    fn failure_text_with_any_secret_shape_is_withheld() {
        for failure in [
            "dispatch failed: https://user:s3cret@example.com/x",
            "error (sk-abcdefghijklmnopqrstuv) rejected",
            "token = abc123",
            "dispatch failed: token=abc123",
            "exit 1: {\"access_token\": \"abc\"}",
            "rejected; Password : hunter2",
        ] {
            let mut e = entry("f1", 1, "blocked");
            e.failure = Some(failure.into());
            let out = sanitize(vec![e]);
            assert_eq!(out[0].failure.as_deref(), Some(WITHHELD), "{failure}");
            assert!(out[0].withheld);
        }
    }

    #[test]
    fn ordinary_failure_text_is_kept() {
        for failure in [
            "dispatch failed: agent exited with code 2",
            "token limit reached",
        ] {
            assert!(!secret_like(failure), "{failure}");
        }
    }

    #[test]
    fn unreadable_file_is_kept_and_bad_entries_are_skipped() {
        let d = tempfile::tempdir().unwrap();
        let store = Store::new(d.path().to_path_buf());
        let file = d.path().join(format!("{REPO}.json"));
        fs::write(&file, b"[ broken").unwrap();
        assert!(store.record(REPO, vec![entry("a1", 1, "denied")]).is_err());
        assert_eq!(fs::read(&file).unwrap(), b"[ broken");
        let good = serde_json::to_value(entry("a2", 2, "denied")).unwrap();
        let mut bad = good.clone();
        bad["slot"] = serde_json::json!("one");
        bad["id"] = serde_json::json!("a3");
        fs::write(&file, serde_json::to_vec(&vec![good, bad]).unwrap()).unwrap();
        store
            .record(REPO, vec![entry("a4", 4, "submitted")])
            .unwrap();
        let ids: Vec<_> = store
            .load(REPO)
            .unwrap()
            .into_iter()
            .map(|e| e.id)
            .collect();
        assert_eq!(ids, ["a4", "a2"]);
    }

    #[test]
    fn concurrent_records_keep_every_decision() {
        let d = tempfile::tempdir().unwrap();
        let dir = d.path().to_path_buf();
        let threads: Vec<_> = (1..=8u64)
            .map(|i| {
                let dir = dir.clone();
                std::thread::spawn(move || {
                    Store::new(dir)
                        .record(REPO, vec![entry(&format!("b{i}"), i, "denied")])
                        .unwrap();
                })
            })
            .collect();
        for t in threads {
            t.join().unwrap();
        }
        assert_eq!(Store::new(dir).load(REPO).unwrap().len(), 8);
    }

    #[test]
    fn waits_for_another_holder_and_needs_no_stale_lock_recovery() {
        let d = tempfile::tempdir().unwrap();
        let store = Store::new(d.path().to_path_buf());
        let lock = d.path().join(format!("{REPO}.json.lock"));
        // Another process holds the lock briefly (a separate open file, as another process has).
        let held = FileLock::acquire(lock.clone()).unwrap();
        let release = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(200));
            drop(held);
        });
        let start = Instant::now();
        store.record(REPO, vec![entry("e1", 1, "denied")]).unwrap();
        assert!(start.elapsed() >= Duration::from_millis(150));
        release.join().unwrap();
        // A holder that ended without cleaning up leaves only the empty file: the
        // system released its lock, so the next write proceeds at once.
        assert!(lock.exists());
        let start = Instant::now();
        store.record(REPO, vec![entry("e2", 2, "denied")]).unwrap();
        assert!(start.elapsed() < Duration::from_secs(1));
        assert_eq!(store.load(REPO).unwrap().len(), 2);
        // While another holds it, a write waits and then reports it as busy.
        let _held = FileLock::acquire(lock.clone()).unwrap();
        let busy = store.record(REPO, vec![entry("e3", 3, "denied")]);
        assert!(busy.unwrap_err().contains("busy"));
        drop(_held);
        store.clear(REPO).unwrap();
        assert!(store.load(REPO).unwrap().is_empty());
    }
}
