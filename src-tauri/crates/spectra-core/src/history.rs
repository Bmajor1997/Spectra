//! Local conversation history: the transcript entries Spectra already shows,
//! kept on this device so they survive a restart.
//!
//! Only what the console displays is stored (prompts, agent messages, tool,
//! file and command lines, results and errors). Nothing here is hidden
//! reasoning: the agent parsers drop reasoning items before they reach the
//! transcript. Text that looks like a credential is withheld before it is
//! written. Stored history is read-only evidence: it cannot resume a provider
//! session or become the source of a Relay handoff.
//!
//! Layout: one file per repository, `<dir>/<repo id>.json`, holding the
//! conversations of that repository keyed by their address. Files are
//! written atomically and, on Unix, created readable by the owner only.

use crate::file_lock::{FileLock, LockError};
use crate::guardian::sensitive;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

/// Saves and deletes run one at a time: each save reads, changes and rewrites
/// the repository's file, and a delete must not be undone by a save already
/// in progress.
static WRITES: Mutex<()> = Mutex::new(());
static TMP_SEQ: AtomicU64 = AtomicU64::new(0);

/// Most entries kept per conversation (the console keeps the same number).
pub const MAX_ENTRIES: usize = 600;
/// Most conversations kept per repository; the least recent are dropped.
pub const MAX_CONVERSATIONS: usize = 48;
/// Longest stored text per entry, in characters.
pub const MAX_TEXT: usize = 4000;
/// Longest stored name of what sent a prompt, in characters.
const MAX_VIA: usize = 120;
/// Refuse to read or write a repository file larger than this.
pub const MAX_FILE_BYTES: u64 = 8 * 1024 * 1024;
const WITHHELD: &str = "[Withheld from saved history: possible credential]";

const SPEAKERS: [&str; 3] = ["human", "claude-code", "codex"];
const KINDS: [&str; 8] = [
    "prompt", "message", "tool", "file", "command", "result", "error", "system",
];

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Record {
    pub at: u64,
    pub speaker: String,
    pub kind: String,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ok: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run_id: Option<u64>,
    /// Who really sent a prompt that the user did not type, such as a Relay conversation.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub via: Option<String>,
    /// True when the text was replaced because it looked like a credential.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub withheld: bool,
}

type Conversations = BTreeMap<String, Vec<Record>>;

/// A conversation address: `<repo>/<SYMBOL>-<slot>` (for example `CL-01`) or `<repo>/human`.
pub fn valid_key(repo: &str, key: &str) -> bool {
    let Some(rest) = key.strip_prefix(repo).and_then(|r| r.strip_prefix('/')) else {
        return false;
    };
    if rest == "human" {
        return true;
    }
    rest.split_once('-').is_some_and(|(symbol, slot)| {
        (2..=5).contains(&symbol.len())
            && symbol.bytes().all(|b| b.is_ascii_uppercase())
            && (2..=3).contains(&slot.len())
            && slot.bytes().all(|b| b.is_ascii_digit())
    })
}

/// Repository ids are opaque `r` + 16 hex digits; anything else could name another file.
pub fn valid_repo(repo: &str) -> bool {
    repo.len() == 17 && repo.starts_with('r') && repo[1..].bytes().all(|b| b.is_ascii_hexdigit())
}

fn truncate(text: &str, max: usize) -> String {
    match text.char_indices().nth(max) {
        Some((i, _)) => format!("{}…", &text[..i]),
        None => text.to_owned(),
    }
}

/// Validate and bound entries before they are stored. Unknown speakers or
/// kinds are dropped; credential-like text is replaced.
pub fn sanitize(records: Vec<Record>) -> Vec<Record> {
    let mut out: Vec<Record> = records
        .into_iter()
        .filter(|r| SPEAKERS.contains(&r.speaker.as_str()) && KINDS.contains(&r.kind.as_str()))
        .map(|mut r| {
            if r.withheld || sensitive(&r.text) {
                r.text = WITHHELD.to_owned();
                r.withheld = true;
            } else {
                r.text = truncate(&r.text, MAX_TEXT);
            }
            r.path = r
                .path
                .filter(|p| p.len() <= 1024 && !sensitive(p))
                .map(|p| truncate(&p, 1024));
            r.via = r
                .via
                .filter(|v| !v.trim().is_empty() && !sensitive(v))
                .map(|v| truncate(&v, MAX_VIA));
            r
        })
        .collect();
    if out.len() > MAX_ENTRIES {
        out.drain(..out.len() - MAX_ENTRIES);
    }
    out
}

fn encoded_len(all: &Conversations) -> Result<u64, String> {
    serde_json::to_vec(all)
        .map(|j| j.len() as u64)
        .map_err(|_| "Cannot encode history".into())
}

/// Remove the least recently active conversation other than `keep`.
fn drop_oldest(all: &mut Conversations, keep: &str) {
    if let Some(k) = all
        .iter()
        .filter(|(k, _)| k.as_str() != keep)
        .min_by_key(|(_, v)| v.last().map_or(0, |r| r.at))
        .map(|(k, _)| k.clone())
    {
        all.remove(&k);
    } else {
        all.clear();
    }
}

/// Write `bytes` to `dir/name` atomically: a temporary file of its own, synced,
/// then renamed over the old one. On Unix the file is readable by the owner only.
/// Refuses a `dir` that is a symbolic link. Errors say "{what}" for the caller to name.
pub(crate) fn write_private(dir: &Path, name: &str, bytes: &[u8]) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|_| "Cannot create the folder for {what}".to_string())?;
    if fs::symlink_metadata(dir).map_or(true, |m| m.file_type().is_symlink()) {
        return Err("Unsafe location for {what}".into());
    }
    // A name of its own per write, so concurrent processes never share one.
    let tmp = dir.join(format!(
        "{name}.{}.{}.tmp",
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
        .map_err(|_| "Cannot write {what}".to_string())?;
    if out.write_all(bytes).and_then(|_| out.sync_all()).is_err() {
        // Disk full or an I/O error: never leave a partial copy behind.
        drop(out);
        let _ = fs::remove_file(&tmp);
        return Err("Cannot write {what}".into());
    }
    drop(out);
    fs::rename(&tmp, dir.join(name)).map_err(|_| {
        let _ = fs::remove_file(&tmp);
        "Cannot write {what}".into()
    })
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

    /// Every saved conversation of a repository (empty when there is no file).
    /// A file that is not valid JSON is an error, so it is never overwritten
    /// by a save; single records that do not parse are skipped.
    pub fn load(&self, repo: &str) -> Result<Conversations, String> {
        let file = self.file(repo)?;
        let Ok(meta) = fs::symlink_metadata(&file) else {
            return Ok(Conversations::new());
        };
        if !meta.is_file() || meta.len() > MAX_FILE_BYTES {
            return Err("Saved history is not a regular file or is too large".into());
        }
        let bytes = fs::read(&file).map_err(|_| "Cannot read saved history")?;
        let stored: BTreeMap<String, Vec<serde_json::Value>> = serde_json::from_slice(&bytes)
            .map_err(|_| "Saved history cannot be read. Delete it to start saving again.")?;
        // Re-validate on the way out: the file is outside the app's control.
        Ok(stored
            .into_iter()
            .filter(|(k, _)| valid_key(repo, k))
            .map(|(k, v)| {
                let records = v
                    .into_iter()
                    .filter_map(|r| serde_json::from_value::<Record>(r).ok())
                    .collect();
                (k, sanitize(records))
            })
            .filter(|(_, v): &(String, Vec<Record>)| !v.is_empty())
            .collect())
    }

    /// Replace one conversation's saved entries.
    pub fn save(&self, repo: &str, key: &str, records: Vec<Record>) -> Result<(), String> {
        if !valid_key(repo, key) {
            return Err("Unknown conversation".into());
        }
        let _one_at_a_time = WRITES.lock().map_err(|_| "Saved history is busy")?;
        let _other_processes = self.lock(repo)?;
        let mut all = self.load(repo)?;
        let records = sanitize(records);
        if records.is_empty() {
            all.remove(key);
        } else {
            all.insert(key.to_owned(), records);
        }
        // Least recent conversations leave first, by count and then by size.
        while all.len() > MAX_CONVERSATIONS {
            drop_oldest(&mut all, key);
        }
        while encoded_len(&all)? > MAX_FILE_BYTES {
            if all.len() > 1 {
                drop_oldest(&mut all, key);
            } else if let Some(only) = all.values_mut().next().filter(|v| v.len() > 1) {
                only.drain(..only.len() / 2);
            } else {
                return Err("Saved history entry is too large".into());
            }
        }
        self.write(repo, &all)
    }

    /// Delete every saved conversation of a repository.
    pub fn clear(&self, repo: &str) -> Result<(), String> {
        let _one_at_a_time = WRITES.lock().map_err(|_| "Saved history is busy")?;
        if !self.dir.exists() {
            return Ok(());
        }
        let _other_processes = self.lock(repo)?;
        self.remove(repo)
    }

    /// Hold the cross-process lock for a repository's history file.
    fn lock(&self, repo: &str) -> Result<FileLock, String> {
        let file = self.file(repo)?;
        fs::create_dir_all(&self.dir).map_err(|_| "Cannot create history folder")?;
        if fs::symlink_metadata(&self.dir).map_or(true, |m| m.file_type().is_symlink()) {
            return Err("Unsafe history location".into());
        }
        FileLock::acquire(&file.with_extension("json.lock")).map_err(|e| match e {
            LockError::Busy => "Saved history is busy in another Spectra window".into(),
            LockError::Failed => "Cannot lock saved history".into(),
        })
    }

    fn remove(&self, repo: &str) -> Result<(), String> {
        let file = self.file(repo)?;
        match fs::remove_file(&file) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(_) => Err("Cannot delete saved history".into()),
        }
    }

    fn write(&self, repo: &str, all: &Conversations) -> Result<(), String> {
        // Validates the repository id before anything is written.
        self.file(repo)?;
        if all.is_empty() {
            return self.remove(repo);
        }
        let json = serde_json::to_vec(all).map_err(|_| "Cannot encode history")?;
        if json.len() as u64 > MAX_FILE_BYTES {
            return Err("Saved history is full. Clear it to keep saving.".into());
        }
        write_private(&self.dir, &format!("{repo}.json"), &json)
            .map_err(|e| e.replace("{what}", "saved history"))
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const REPO: &str = "r0123456789abcdef";

    fn rec(at: u64, speaker: &str, kind: &str, text: &str) -> Record {
        Record {
            at,
            speaker: speaker.into(),
            kind: kind.into(),
            text: text.into(),
            path: None,
            ok: None,
            run_id: Some(1),
            via: None,
            withheld: false,
        }
    }

    #[test]
    fn a_relayed_prompt_keeps_who_sent_it() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::new(dir.path().to_owned());
        let key = format!("{REPO}/CL-01");
        let mut relayed = rec(1, "human", "prompt", "from the other agent");
        relayed.via = Some("Relay · conversation 3".into());
        let mut long = rec(2, "human", "prompt", "x");
        long.via = Some("v".repeat(500));
        store
            .save(
                REPO,
                &key,
                vec![relayed, long, rec(3, "human", "prompt", "typed")],
            )
            .unwrap();
        let back = store.load(REPO).unwrap().remove(&key).unwrap();
        assert_eq!(back[0].via.as_deref(), Some("Relay · conversation 3"));
        assert_eq!(back[1].via.as_ref().unwrap().chars().count(), MAX_VIA + 1);
        assert_eq!(back[2].via, None);
    }

    #[test]
    fn keys_and_repositories_are_validated() {
        assert!(valid_repo(REPO));
        assert!(!valid_repo("../etc/passwd"));
        assert!(!valid_repo("r0123456789abcdeg"));
        assert!(valid_key(REPO, &format!("{REPO}/CL-01")));
        assert!(valid_key(REPO, &format!("{REPO}/CX-120")));
        assert!(valid_key(REPO, &format!("{REPO}/human")));
        assert!(!valid_key(REPO, &format!("{REPO}/cl-01")));
        assert!(!valid_key(REPO, &format!("{REPO}/CL-01/x")));
        assert!(!valid_key(REPO, &format!("{REPO}/CL-")));
        assert!(!valid_key(REPO, &format!("{REPO}/../CL-01")));
        assert!(!valid_key(REPO, "r1111111111111111/CL-01"));
    }

    #[test]
    fn credentials_are_withheld_and_text_bounded() {
        let long = "x".repeat(MAX_TEXT + 10);
        let out = sanitize(vec![
            rec(1, "human", "prompt", "token: abc123"),
            rec(2, "codex", "message", &long),
            rec(3, "intruder", "message", "dropped"),
            rec(4, "codex", "reasoning", "dropped"),
        ]);
        assert_eq!(out.len(), 2);
        assert!(out[0].withheld);
        assert_eq!(out[0].text, WITHHELD);
        assert_eq!(out[1].text.chars().count(), MAX_TEXT + 1);
    }

    #[test]
    fn entries_per_conversation_are_capped() {
        let many = (0..MAX_ENTRIES as u64 + 5)
            .map(|i| rec(i, "codex", "message", "m"))
            .collect();
        let out = sanitize(many);
        assert_eq!(out.len(), MAX_ENTRIES);
        assert_eq!(out[0].at, 5);
    }

    #[test]
    fn save_load_and_clear_round_trip() {
        let d = tempfile::tempdir().unwrap();
        let store = Store::new(d.path().join("history"));
        let key = format!("{REPO}/CL-01");
        assert!(store.load(REPO).unwrap().is_empty());
        store
            .save(
                REPO,
                &key,
                vec![rec(1, "human", "prompt", "Explain main.rs")],
            )
            .unwrap();
        let loaded = store.load(REPO).unwrap();
        assert_eq!(loaded[&key][0].text, "Explain main.rs");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(store.dir().join(format!("{REPO}.json")))
                .unwrap()
                .permissions()
                .mode();
            assert_eq!(mode & 0o077, 0, "history must be owner-only");
        }
        assert!(store.save(REPO, "r1111111111111111/CL-01", vec![]).is_err());
        store.clear(REPO).unwrap();
        assert!(store.load(REPO).unwrap().is_empty());
        store.clear(REPO).unwrap();
    }

    #[test]
    fn oldest_conversations_are_dropped_and_tampering_filtered() {
        let d = tempfile::tempdir().unwrap();
        let store = Store::new(d.path().to_path_buf());
        for slot in 1..=MAX_CONVERSATIONS as u64 + 2 {
            let key = format!("{REPO}/CX-{slot:02}");
            store
                .save(REPO, &key, vec![rec(slot, "codex", "message", "m")])
                .unwrap();
        }
        let loaded = store.load(REPO).unwrap();
        assert_eq!(loaded.len(), MAX_CONVERSATIONS);
        assert!(!loaded.contains_key(&format!("{REPO}/CX-01")));
        // A hand-edited file cannot smuggle in foreign keys or credentials.
        let file = d.path().join(format!("{REPO}.json"));
        fs::write(
            &file,
            format!(
                r#"{{"r1111111111111111/CX-01":[],"{REPO}/human":[{{"at":1,"speaker":"human","kind":"prompt","text":"password=hunter2"}}]}}"#
            ),
        )
        .unwrap();
        let loaded = store.load(REPO).unwrap();
        assert_eq!(loaded.len(), 1);
        assert!(loaded[&format!("{REPO}/human")][0].withheld);
    }

    #[cfg(unix)]
    #[test]
    fn symlinked_history_file_is_refused() {
        let d = tempfile::tempdir().unwrap();
        let outside = d.path().join("outside.json");
        fs::write(&outside, "{}").unwrap();
        let dir = d.path().join("history");
        fs::create_dir_all(&dir).unwrap();
        std::os::unix::fs::symlink(&outside, dir.join(format!("{REPO}.json"))).unwrap();
        let store = Store::new(dir);
        assert!(store.load(REPO).is_err());
    }

    #[test]
    fn unreadable_file_is_never_overwritten_and_bad_records_are_skipped() {
        let d = tempfile::tempdir().unwrap();
        let store = Store::new(d.path().to_path_buf());
        let file = d.path().join(format!("{REPO}.json"));
        fs::write(&file, b"{ not json").unwrap();
        assert!(store.load(REPO).is_err());
        assert!(store
            .save(
                REPO,
                &format!("{REPO}/CL-01"),
                vec![rec(1, "claude-code", "message", "hi")]
            )
            .is_err());
        assert_eq!(fs::read(&file).unwrap(), b"{ not json");
        fs::write(
            &file,
            format!(
                r#"{{"{REPO}/human":[{{"at":-1,"speaker":"human","kind":"prompt","text":"bad"}},{{"at":2,"speaker":"human","kind":"prompt","text":"good"}}]}}"#
            ),
        )
        .unwrap();
        let loaded = store.load(REPO).unwrap();
        assert_eq!(loaded[&format!("{REPO}/human")].len(), 1);
        assert_eq!(loaded[&format!("{REPO}/human")][0].text, "good");
    }

    #[test]
    fn oversized_history_drops_the_oldest_conversations_instead_of_failing() {
        let d = tempfile::tempdir().unwrap();
        let store = Store::new(d.path().to_path_buf());
        let long = "x".repeat(MAX_TEXT - 10);
        let big = |at: u64| {
            (0..600)
                .map(|i| rec(at + i, "codex", "message", &long))
                .collect::<Vec<_>>()
        };
        for slot in 1..=5u64 {
            store
                .save(REPO, &format!("{REPO}/CX-0{slot}"), big(slot * 1000))
                .unwrap();
        }
        let loaded = store.load(REPO).unwrap();
        assert!(loaded.contains_key(&format!("{REPO}/CX-05")));
        assert!(!loaded.contains_key(&format!("{REPO}/CX-01")));
        assert!(
            fs::metadata(d.path().join(format!("{REPO}.json")))
                .unwrap()
                .len()
                <= MAX_FILE_BYTES
        );
    }

    #[test]
    fn concurrent_saves_keep_every_conversation() {
        let d = tempfile::tempdir().unwrap();
        let dir = d.path().to_path_buf();
        let threads: Vec<_> = (1..=8u64)
            .map(|slot| {
                let dir = dir.clone();
                std::thread::spawn(move || {
                    Store::new(dir)
                        .save(
                            REPO,
                            &format!("{REPO}/CL-0{slot}"),
                            vec![rec(slot, "claude-code", "message", "m")],
                        )
                        .unwrap();
                })
            })
            .collect();
        for t in threads {
            t.join().unwrap();
        }
        assert_eq!(Store::new(dir.clone()).load(REPO).unwrap().len(), 8);
        let leftovers = fs::read_dir(&dir)
            .unwrap()
            .filter(|e| {
                e.as_ref()
                    .unwrap()
                    .path()
                    .extension()
                    .is_some_and(|x| x == "tmp")
            })
            .count();
        assert_eq!(leftovers, 0);
    }
}
