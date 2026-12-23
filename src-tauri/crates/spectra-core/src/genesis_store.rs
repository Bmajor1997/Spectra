//! Editor Genesis history kept on this device, so a repository's changes and
//! part of their text survive a restart (master brief §12).
//!
//! One file per repository, `<dir>/<repo>.json`, written atomically and, on
//! Unix, readable by the owner only. What is saved is bounded by
//! [`crate::genesis::Genesis::saved`] and checked again by
//! [`crate::genesis::Genesis::restore`]. A file that cannot be read is
//! reported and never overwritten; deleting it is the caller's (confirmed)
//! choice. At most [`MAX_SAVED_REPOS`] repositories are kept: saving another
//! deletes the one saved longest ago.

use crate::file_lock::{FileLock, LockError};
use crate::genesis::Saved;
use crate::history::{valid_repo, write_private};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;

/// Repositories whose history is kept; the one saved longest ago goes first.
pub const MAX_SAVED_REPOS: usize = 16;
/// The largest file read or written. Text is at most 16 MiB; JSON escaping and
/// 5,000 changes add to it.
const MAX_FILE_BYTES: usize = 40 << 20;
const FORMAT: u32 = 1;

static WRITES: Mutex<()> = Mutex::new(());

#[derive(Serialize, Deserialize)]
struct File {
    format: u32,
    #[serde(flatten)]
    saved: Saved,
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

    /// The saved history, or `None` when there is none. A file that cannot be
    /// read is an error: the caller must not save over it.
    pub fn load(&self, repo: &str) -> Result<Option<Saved>, String> {
        let file = self.file(repo)?;
        let meta = match fs::symlink_metadata(&file) {
            Ok(meta) => meta,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            // Present but not readable now (permissions, say): never save over it.
            Err(_) => return Err("Cannot read saved Editor Genesis history".into()),
        };
        if !meta.is_file() || meta.len() > MAX_FILE_BYTES as u64 {
            return Err("Saved Editor Genesis history is not a regular file or is too large. Clear it to start saving again.".into());
        }
        let bytes = fs::read(&file).map_err(|_| "Cannot read saved Editor Genesis history")?;
        let saved: File = serde_json::from_slice(&bytes).map_err(|_| {
            "Saved Editor Genesis history cannot be read. Clear it to start saving again."
        })?;
        if saved.format != FORMAT {
            return Err("Saved Editor Genesis history is from another version of Spectra. Clear it to start saving again.".into());
        }
        Ok(Some(saved.saved))
    }

    /// Replace the saved history. If it does not fit in the file limit, the
    /// oldest text goes first; the changes stay.
    pub fn save(&self, repo: &str, mut saved: Saved) -> Result<(), String> {
        let name = format!("{repo}.json");
        self.file(repo)?;
        let _one_at_a_time = WRITES.lock().map_err(|_| "Saved history is busy")?;
        let _other_processes = self.lock()?;
        let json = loop {
            let file = File {
                format: FORMAT,
                saved,
            };
            let json =
                serde_json::to_vec(&file).map_err(|_| "Cannot encode Editor Genesis history")?;
            saved = file.saved;
            if json.len() <= MAX_FILE_BYTES {
                break json;
            }
            if saved.versions.is_empty() {
                return Err("Editor Genesis history is too large to save".into());
            }
            let drop = saved.versions.len().div_ceil(4);
            saved.versions.drain(..drop);
        };
        self.sweep();
        write_private(&self.dir, &name, &json)
            .map_err(|e| e.replace("{what}", "Editor Genesis history"))?;
        self.prune(&name);
        Ok(())
    }

    /// Delete a repository's saved history.
    pub fn clear(&self, repo: &str) -> Result<(), String> {
        let file = self.file(repo)?;
        let _one_at_a_time = WRITES.lock().map_err(|_| "Saved history is busy")?;
        if !self.dir.exists() {
            return Ok(());
        }
        let _other_processes = self.lock()?;
        match fs::remove_file(file) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(_) => Err("Cannot delete saved Editor Genesis history".into()),
        }
    }

    /// Delete temporary files a write left behind (Spectra ended mid-write).
    /// Called holding the folder's lock, so no other write is under way.
    fn sweep(&self) {
        let Ok(entries) = fs::read_dir(&self.dir) else {
            return;
        };
        for e in entries.flatten() {
            let name = e.file_name();
            let name = name.to_string_lossy();
            let ours = name.strip_suffix(".tmp").is_some_and(|n| {
                n.split_once(".json.")
                    .is_some_and(|(repo, _)| valid_repo(repo))
            });
            if ours && e.file_type().is_ok_and(|t| t.is_file()) {
                let _ = fs::remove_file(e.path());
            }
        }
    }

    /// Keep at most [`MAX_SAVED_REPOS`] files: delete those saved longest ago, never `keep`.
    fn prune(&self, keep: &str) {
        let Ok(entries) = fs::read_dir(&self.dir) else {
            return;
        };
        let mut saved: Vec<(std::time::SystemTime, PathBuf)> = entries
            .flatten()
            .filter(|e| {
                let name = e.file_name();
                let name = name.to_string_lossy();
                name != keep
                    && name.strip_suffix(".json").is_some_and(valid_repo)
                    && e.file_type().is_ok_and(|t| t.is_file())
            })
            .filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.path())))
            .collect();
        saved.sort();
        let over = (saved.len() + 1).saturating_sub(MAX_SAVED_REPOS);
        for (_, path) in saved.into_iter().take(over) {
            let _ = fs::remove_file(path);
        }
    }

    fn lock(&self) -> Result<FileLock, String> {
        fs::create_dir_all(&self.dir).map_err(|_| "Cannot create the Editor Genesis folder")?;
        if fs::symlink_metadata(&self.dir).map_or(true, |m| m.file_type().is_symlink()) {
            return Err("Unsafe location for Editor Genesis history".into());
        }
        FileLock::acquire(&self.dir.join("genesis.lock")).map_err(|e| match e {
            LockError::Busy => "Editor Genesis history is busy in another Spectra window".into(),
            LockError::Failed => "Cannot lock Editor Genesis history".into(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::genesis::{Genesis, SAVED_BUDGET};

    const REPO: &str = "r0123456789abcdef";

    fn repo_with_history() -> (tempfile::TempDir, Genesis) {
        let d = tempfile::tempdir().unwrap();
        // Another size than the next text: on Windows both writes can get the same
        // modification time, and a walk compares size and time before it reads.
        fs::write(d.path().join("a.txt"), "first\n").unwrap();
        let mut g = Genesis::new(1000);
        g.tick(d.path(), 1).unwrap();
        fs::write(d.path().join("a.txt"), "two\n").unwrap();
        fs::write(d.path().join("b.txt"), "new\n").unwrap();
        g.tick(d.path(), 2).unwrap();
        (d, g)
    }

    #[test]
    fn history_survives_a_restart_and_continues() {
        let (d, g) = repo_with_history();
        let store_dir = tempfile::tempdir().unwrap();
        let store = Store::new(store_dir.path().join("genesis"));
        store.save(REPO, g.saved()).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(
                store_dir
                    .path()
                    .join("genesis")
                    .join(format!("{REPO}.json")),
            )
            .unwrap()
            .permissions()
            .mode();
            assert_eq!(mode & 0o077, 0, "owner only");
        }
        let mut back = Genesis::restore(store.load(REPO).unwrap().unwrap(), 1000);
        let records = back.recent(10);
        assert_eq!(records.len(), 2);
        assert_eq!(back.restored_through(), 2);
        let a = records.iter().find(|r| r.path == "a.txt").unwrap();
        assert_eq!(&*back.version(a.version.unwrap()).unwrap(), "two\n");
        // The next launch's first walk starts watching again; a later change
        // links to the saved text and continues the numbering.
        back.tick(d.path(), 3).unwrap();
        fs::write(d.path().join("a.txt"), "three\n").unwrap();
        let next = back.tick(d.path(), 4).unwrap();
        assert_eq!(next[0].seq, 3);
        assert_eq!(next[0].previous, a.version);
        assert!(next[0].version > a.version);
        store.clear(REPO).unwrap();
        assert!(store.load(REPO).unwrap().is_none());
    }

    // Unix only: there, a lookup under a regular file fails with "not a
    // directory", standing in for an unreadable folder. Windows reports such a
    // path as not found, which `load` rightly treats as no saved history.
    #[cfg(unix)]
    #[test]
    fn a_saved_file_that_cannot_be_looked_at_is_an_error_not_missing() {
        let store_dir = tempfile::tempdir().unwrap();
        // The folder is a file: looking up the history fails with something
        // other than "not found" (as a permission error would).
        let folder = store_dir.path().join("genesis");
        fs::write(&folder, "in the way").unwrap();
        assert!(Store::new(folder).load(REPO).is_err());
    }

    #[test]
    fn temporary_files_left_by_an_earlier_write_are_swept() {
        let (_d, g) = repo_with_history();
        let store_dir = tempfile::tempdir().unwrap();
        let folder = store_dir.path().join("genesis");
        fs::create_dir_all(&folder).unwrap();
        let stale = folder.join(format!("{REPO}.json.4242.7.tmp"));
        let other = folder.join("notes.tmp");
        fs::write(&stale, "partial").unwrap();
        fs::write(&other, "not ours").unwrap();
        Store::new(folder.clone()).save(REPO, g.saved()).unwrap();
        assert!(!stale.exists());
        assert!(other.exists(), "only Spectra's own temporary files go");
        let left: Vec<_> = fs::read_dir(&folder)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|n| n.ends_with(".tmp"))
            .collect();
        assert_eq!(left, vec!["notes.tmp".to_string()]);
    }

    #[test]
    fn a_file_changed_while_spectra_was_closed_is_not_linked_to_its_old_text() {
        let (d, g) = repo_with_history();
        let mut back = Genesis::restore(g.saved(), 1000);
        fs::write(d.path().join("a.txt"), "changed while closed\n").unwrap();
        back.tick(d.path(), 3).unwrap();
        fs::write(d.path().join("a.txt"), "after\n").unwrap();
        let next = back.tick(d.path(), 4).unwrap();
        assert_eq!(
            next[0].previous, None,
            "compared with the last commit instead"
        );
    }

    #[test]
    fn credential_looking_text_is_never_saved() {
        let d = tempfile::tempdir().unwrap();
        let mut g = Genesis::new(1000);
        g.tick(d.path(), 1).unwrap();
        // Built at run time so secret scanners do not flag the fixture.
        let key = ["sk", "live", "0123456789abcdef0123456789"].join("-");
        fs::write(d.path().join(".env"), format!("API_KEY={key}\n")).unwrap();
        let r = g.tick(d.path(), 2).unwrap();
        // Kept in memory for this launch, as before.
        assert!(g.version(r[0].version.unwrap()).is_some());
        let saved = g.saved();
        assert_eq!(saved.records.len(), 1, "the change itself is saved");
        assert!(saved.versions.is_empty(), "its text is not");
        assert!(saved.latest.is_empty());
    }

    #[test]
    fn saved_text_is_bounded_and_checked_on_load() {
        let d = tempfile::tempdir().unwrap();
        let mut g = Genesis::new(1000);
        g.tick(d.path(), 1).unwrap();
        for i in 0..40 {
            fs::write(d.path().join(format!("f{i}.txt")), "x".repeat(500 << 10)).unwrap();
        }
        g.tick(d.path(), 2).unwrap();
        let saved = g.saved();
        let bytes: usize = saved.versions.iter().map(|v| v.text.len()).sum();
        assert!(bytes <= SAVED_BUDGET, "{bytes}");
        assert_eq!(saved.records.len(), 40);
        // A file edited by hand is checked again: unsafe paths and oversized
        // text are dropped.
        let mut tampered = saved.clone();
        tampered.records[0].path = "../outside".into();
        tampered.records[1].from = Some("/etc/passwd".into());
        tampered.versions[0].text = "y".repeat(600 << 10);
        let back = Genesis::restore(tampered, 1000);
        assert_eq!(back.recent(100).len(), 38);
        assert!(back.version(saved.versions[0].id).is_none());
    }

    #[test]
    fn an_unreadable_file_is_reported_and_only_the_newest_repositories_are_kept() {
        let store_dir = tempfile::tempdir().unwrap();
        let dir = store_dir.path().join("genesis");
        let store = Store::new(dir.clone());
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join(format!("{REPO}.json")), b"not json").unwrap();
        assert!(store.load(REPO).is_err());
        assert!(store.load("../escape").is_err());
        let (_d, g) = repo_with_history();
        for i in 0..MAX_SAVED_REPOS + 2 {
            store.save(&format!("r{i:016x}"), g.saved()).unwrap();
            std::thread::sleep(std::time::Duration::from_millis(15));
        }
        let left = fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().ends_with(".json"))
            .count();
        assert_eq!(left, MAX_SAVED_REPOS);
        assert!(store
            .load(&format!("r{:016x}", MAX_SAVED_REPOS + 1))
            .unwrap()
            .is_some());
        assert!(store.load(&format!("r{:016x}", 0)).unwrap().is_none());
    }
}
