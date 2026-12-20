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

use crate::guardian::sensitive;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

/// Most entries kept per conversation (the console keeps the same number).
pub const MAX_ENTRIES: usize = 600;
/// Most conversations kept per repository; the least recent are dropped.
pub const MAX_CONVERSATIONS: usize = 48;
/// Longest stored text per entry, in characters.
pub const MAX_TEXT: usize = 4000;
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
            r
        })
        .collect();
    if out.len() > MAX_ENTRIES {
        out.drain(..out.len() - MAX_ENTRIES);
    }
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

    /// Every saved conversation of a repository (empty when none, or unreadable).
    pub fn load(&self, repo: &str) -> Result<Conversations, String> {
        let file = self.file(repo)?;
        let Ok(meta) = fs::symlink_metadata(&file) else {
            return Ok(Conversations::new());
        };
        if !meta.is_file() || meta.len() > MAX_FILE_BYTES {
            return Err("Saved history is not a regular file or is too large".into());
        }
        let bytes = fs::read(&file).map_err(|_| "Cannot read saved history")?;
        let stored: Conversations = serde_json::from_slice(&bytes).unwrap_or_default();
        // Re-validate on the way out: the file is outside the app's control.
        Ok(stored
            .into_iter()
            .filter(|(k, _)| valid_key(repo, k))
            .map(|(k, v)| (k, sanitize(v)))
            .collect())
    }

    /// Replace one conversation's saved entries.
    pub fn save(&self, repo: &str, key: &str, records: Vec<Record>) -> Result<(), String> {
        if !valid_key(repo, key) {
            return Err("Unknown conversation".into());
        }
        let mut all = self.load(repo)?;
        let records = sanitize(records);
        if records.is_empty() {
            all.remove(key);
        } else {
            all.insert(key.to_owned(), records);
        }
        if all.len() > MAX_CONVERSATIONS {
            let mut by_age: Vec<(u64, String)> = all
                .iter()
                .map(|(k, v)| (v.last().map_or(0, |r| r.at), k.clone()))
                .collect();
            by_age.sort();
            for (_, k) in by_age.into_iter().take(all.len() - MAX_CONVERSATIONS) {
                all.remove(&k);
            }
        }
        self.write(repo, &all)
    }

    /// Delete every saved conversation of a repository.
    pub fn clear(&self, repo: &str) -> Result<(), String> {
        let file = self.file(repo)?;
        match fs::remove_file(&file) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(_) => Err("Cannot delete saved history".into()),
        }
    }

    fn write(&self, repo: &str, all: &Conversations) -> Result<(), String> {
        let file = self.file(repo)?;
        if all.is_empty() {
            return self.clear(repo);
        }
        fs::create_dir_all(&self.dir).map_err(|_| "Cannot create history folder")?;
        if fs::symlink_metadata(&self.dir).map_or(true, |m| m.file_type().is_symlink()) {
            return Err("Unsafe history location".into());
        }
        let json = serde_json::to_vec(all).map_err(|_| "Cannot encode history")?;
        if json.len() as u64 > MAX_FILE_BYTES {
            return Err("Saved history is full. Clear it to keep saving.".into());
        }
        let tmp = self.dir.join(format!("{repo}.json.tmp"));
        let _ = fs::remove_file(&tmp);
        let mut options = fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut out = options
            .open(&tmp)
            .map_err(|_| "Cannot write saved history")?;
        out.write_all(&json)
            .and_then(|_| out.sync_all())
            .map_err(|_| "Cannot write saved history")?;
        drop(out);
        fs::rename(&tmp, &file).map_err(|_| "Cannot write saved history".into())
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
            withheld: false,
        }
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
}
