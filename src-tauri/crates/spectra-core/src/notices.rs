//! Notification history: the notices the notification center lists, kept on
//! this device so they survive a restart (Guardian addendum, "Maintain
//! notification history"; master brief §31).
//!
//! The notices are built in the window from events the desktop shell
//! reported. What is saved is checked here like any input: known tones,
//! categories and targets only, bounded text, and text that looks like a
//! credential withheld. One file, `<dir>/notifications.json`, written
//! atomically and, on Unix, readable by the owner only. A file that cannot be
//! read is never overwritten; deleting it is the caller's (confirmed) choice.
//! This is a convenience record: Guardian's tamper-evident journal stays the
//! audit evidence.

use crate::file_lock::{FileLock, LockError};
use crate::guardian::secret_like;
use crate::history::{valid_repo, write_private};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;

/// Most notices kept (the notification center keeps the same number).
pub const MAX_NOTICES: usize = 100;
const MAX_TITLE: usize = 300;
const MAX_DETAIL: usize = 600;
const MAX_GROUP: usize = 200;
const MAX_INCIDENT: usize = 1500;
const MAX_FILE_BYTES: u64 = 1024 * 1024;
const FILE: &str = "notifications.json";
const WITHHELD: &str = "[Withheld from saved history: possible credential]";

static WRITES: Mutex<()> = Mutex::new(());

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Tone {
    Ok,
    Warning,
    Error,
    Info,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Category {
    Agent,
    Assignment,
    Assistance,
    Test,
    Build,
    Check,
    Resolution,
    Security,
    Incident,
    Quarantine,
    Runtime,
    Resource,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Target {
    Session {
        agent: String,
        slot: u32,
    },
    Problems,
    Guardian {
        section: String,
        /// The incident it is about, by its id in the window (guardian/incidents.ts).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        incident: Option<String>,
    },
    Mission,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Notice {
    pub id: u64,
    pub at: u64,
    #[serde(default)]
    pub repo_id: String,
    pub tone: Tone,
    pub category: Category,
    #[serde(default)]
    pub read: bool,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    pub target: Target,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub count: Option<u32>,
}

fn bounded(text: &str, max: usize) -> String {
    if secret_like(text) {
        return WITHHELD.to_owned();
    }
    match text.char_indices().nth(max) {
        Some((i, _)) => format!("{}…", &text[..i]),
        None => text.to_owned(),
    }
}

fn valid_target(t: &Target) -> bool {
    match t {
        Target::Session { agent, slot } => {
            matches!(agent.as_str(), "claude-code" | "codex") && *slot >= 1 && *slot <= 999
        }
        Target::Guardian { section, .. } => {
            section.len() <= 40
                && section
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b' ' || b == b'-')
        }
        Target::Problems | Target::Mission => true,
    }
}

/// Keep what can be shown safely: known targets, a repository id or none,
/// bounded text with credential-looking text withheld, newest first, capped.
pub fn sanitize(notices: Vec<Notice>) -> Vec<Notice> {
    let mut out: Vec<Notice> = notices
        .into_iter()
        .filter(|n| (n.repo_id.is_empty() || valid_repo(&n.repo_id)) && valid_target(&n.target))
        .map(|mut n| {
            n.title = bounded(&n.title, MAX_TITLE);
            n.detail = n.detail.map(|d| bounded(&d, MAX_DETAIL));
            n.group = n.group.filter(|g| g.len() <= MAX_GROUP && !secret_like(g));
            if let Target::Guardian { incident, .. } = &mut n.target {
                // It holds a path and a scanner's words. Without it the notice still leads to the section.
                *incident = incident.take().filter(|i| {
                    i.chars().count() <= MAX_INCIDENT
                        && !i.chars().any(char::is_control)
                        && !secret_like(i)
                });
            }
            n.count = n.count.map(|c| c.clamp(1, 1_000_000));
            n
        })
        .collect();
    out.sort_by_key(|n| std::cmp::Reverse(n.at));
    out.truncate(MAX_NOTICES);
    out
}

pub struct Store {
    dir: PathBuf,
}

impl Store {
    pub fn new(dir: PathBuf) -> Self {
        Self { dir }
    }

    fn file(&self) -> PathBuf {
        self.dir.join(FILE)
    }

    /// The saved notices, newest first (empty when there is no file). A file
    /// that cannot be parsed is an error, so a save never overwrites it;
    /// single notices that do not parse are skipped.
    pub fn load(&self) -> Result<Vec<Notice>, String> {
        let file = self.file();
        let Ok(meta) = fs::symlink_metadata(&file) else {
            return Ok(Vec::new());
        };
        if !meta.is_file() || meta.len() > MAX_FILE_BYTES {
            return Err("Saved notifications are not a regular file or are too large".into());
        }
        let bytes = fs::read(&file).map_err(|_| "Cannot read saved notifications")?;
        let stored: Vec<serde_json::Value> = serde_json::from_slice(&bytes)
            .map_err(|_| "Saved notifications cannot be read. Clear them to start saving again.")?;
        Ok(sanitize(
            stored
                .into_iter()
                .filter_map(|v| serde_json::from_value(v).ok())
                .collect(),
        ))
    }

    /// Replace the saved notices.
    pub fn save(&self, notices: Vec<Notice>) -> Result<(), String> {
        let _one_at_a_time = WRITES.lock().map_err(|_| "Saved notifications are busy")?;
        let _other_processes = self.lock()?;
        // Never write over a file that could not be read.
        self.load()?;
        let notices = sanitize(notices);
        if notices.is_empty() {
            return self.remove();
        }
        let json = serde_json::to_vec(&notices).map_err(|_| "Cannot encode notifications")?;
        write_private(&self.dir, FILE, &json)
            .map_err(|e| e.replace("{what}", "saved notifications"))
    }

    /// Delete the saved notices.
    pub fn clear(&self) -> Result<(), String> {
        let _one_at_a_time = WRITES.lock().map_err(|_| "Saved notifications are busy")?;
        if !self.dir.exists() {
            return Ok(());
        }
        let _other_processes = self.lock()?;
        self.remove()
    }

    fn lock(&self) -> Result<FileLock, String> {
        fs::create_dir_all(&self.dir).map_err(|_| "Cannot create the notifications folder")?;
        if fs::symlink_metadata(&self.dir).map_or(true, |m| m.file_type().is_symlink()) {
            return Err("Unsafe location for saved notifications".into());
        }
        FileLock::acquire(&self.dir.join("notifications.json.lock")).map_err(|e| match e {
            LockError::Busy => "Saved notifications are busy in another Spectra window".into(),
            LockError::Failed => "Cannot lock saved notifications".into(),
        })
    }

    fn remove(&self) -> Result<(), String> {
        match fs::remove_file(self.file()) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(_) => Err("Cannot delete saved notifications".into()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn notice(id: u64, at: u64, title: &str) -> Notice {
        Notice {
            id,
            at,
            repo_id: "r0123456789abcdef".into(),
            tone: Tone::Error,
            category: Category::Quarantine,
            read: false,
            title: title.into(),
            detail: Some("Review it in Guardian.".into()),
            target: Target::Guardian {
                section: "Quarantine and Recovery".into(),
                incident: None,
            },
            group: None,
            count: None,
        }
    }

    #[test]
    fn a_notice_keeps_its_incident_only_when_that_is_safe() {
        let with = |incident: &str| {
            let mut n = notice(1, 10, "Risk");
            n.target = Target::Guardian {
                section: "Threats and Incidents".into(),
                incident: Some(incident.into()),
            };
            match sanitize(vec![n]).remove(0).target {
                Target::Guardian { incident, .. } => incident,
                _ => unreachable!(),
            }
        };
        assert!(with("scan:src/a.ts|Semgrep: x|Bad|0").is_some());
        assert_eq!(with("a\nb"), None);
        assert_eq!(with(&"a".repeat(1501)), None);
        assert_eq!(with("scan:a|b|AKIAIOSFODNN7EXAMPLE|0"), None);
        // Saved before incidents were.
        let old: Target =
            serde_json::from_str(r#"{"kind":"guardian","section":"Live Activity"}"#).unwrap();
        assert!(matches!(old, Target::Guardian { incident: None, .. }));
    }

    #[test]
    fn notices_survive_a_restart_newest_first_and_capped() {
        let d = tempfile::tempdir().unwrap();
        let store = Store::new(d.path().join("notices"));
        assert!(store.load().unwrap().is_empty());
        let many: Vec<_> = (0..MAX_NOTICES as u64 + 20)
            .map(|i| notice(i, i, &format!("n{i}")))
            .collect();
        store.save(many).unwrap();
        let back = Store::new(d.path().join("notices")).load().unwrap();
        assert_eq!(back.len(), MAX_NOTICES);
        assert_eq!(back[0].title, format!("n{}", MAX_NOTICES + 19));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(d.path().join("notices").join(FILE))
                .unwrap()
                .permissions()
                .mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        store.clear().unwrap();
        assert!(store.load().unwrap().is_empty());
    }

    #[test]
    fn saved_notices_are_checked_and_credentials_withheld() {
        let d = tempfile::tempdir().unwrap();
        let store = Store::new(d.path().to_path_buf());
        let mut secret = notice(
            1,
            10,
            "Check failed: deploy --token ghp_0123456789abcdefghijklmnopqrstuvwxyzAB",
        );
        secret.detail = Some("x".repeat(5000));
        let mut bad_repo = notice(2, 11, "other");
        bad_repo.repo_id = "../../etc".into();
        let mut bad_target = notice(3, 12, "odd");
        bad_target.target = Target::Session {
            agent: "rm -rf".into(),
            slot: 1,
        };
        store.save(vec![secret, bad_repo, bad_target]).unwrap();
        let back = store.load().unwrap();
        assert_eq!(back.len(), 1);
        assert_eq!(back[0].title, WITHHELD);
        // A key after the notice's own "Check failed:" label is caught too.
        store
            .save(vec![notice(
                4,
                13,
                "Check failed: deploy --password=hunter2",
            )])
            .unwrap();
        assert_eq!(store.load().unwrap()[0].title, WITHHELD);
        assert!(back[0].detail.as_ref().unwrap().chars().count() <= MAX_DETAIL + 1);
        // Fields the store does not know are dropped; unknown tones skip the notice.
        fs::write(
            d.path().join(FILE),
            r#"[{"id":1,"at":5,"tone":"loud","category":"agent","title":"x","target":{"kind":"problems"}},
               {"id":2,"at":6,"tone":"ok","category":"agent","title":"kept","target":{"kind":"problems"},"earlier":true}]"#,
        )
        .unwrap();
        let back = store.load().unwrap();
        assert_eq!(back.len(), 1);
        assert_eq!(back[0].title, "kept");
    }

    #[test]
    fn an_unreadable_file_is_never_overwritten() {
        let d = tempfile::tempdir().unwrap();
        let store = Store::new(d.path().to_path_buf());
        fs::write(d.path().join(FILE), "{damaged").unwrap();
        assert!(store.load().is_err());
        assert!(store.save(vec![notice(1, 1, "new")]).is_err());
        assert_eq!(fs::read_to_string(d.path().join(FILE)).unwrap(), "{damaged");
        store.clear().unwrap();
        store.save(vec![notice(1, 1, "new")]).unwrap();
        assert_eq!(store.load().unwrap().len(), 1);
    }
}
