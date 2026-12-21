//! Repository library: repositories the user has opened before, with
//! favourites, persisted locally (`repositories.json` in the app config dir).
//!
//! Security: an entry is only ever created from a root the user authorised
//! natively (folder picker, command line, or a git worktree of an authorised
//! repository). The webview refers to entries by an opaque key and can open,
//! favourite or forget them, but can never add an arbitrary path.

use crate::registry::RepoId;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

/// Keep at most this many non-favourite entries.
const MAX_RECENT: usize = 30;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Entry {
    path: PathBuf,
    name: String,
    last_opened: u64,
    #[serde(default)]
    favorite: bool,
}

/// What the webview sees about a library entry.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryItem {
    pub key: RepoId,
    pub name: String,
    /// Display path (not an access token: opening goes through `key`).
    pub path: String,
    pub favorite: bool,
    pub last_opened: u64,
    /// False when the folder no longer exists (moved, deleted, unmounted drive).
    pub available: bool,
}

#[derive(Debug, Default)]
pub struct Library {
    entries: Vec<Entry>,
    file: Option<PathBuf>,
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

impl Library {
    /// Load from `file`. A missing file is an empty library. A file that
    /// cannot be parsed is moved aside first, so saving never overwrites it.
    /// A file that cannot be read at all leaves the library empty and unsaved
    /// for this session, so its favourites are not replaced.
    pub fn load(file: PathBuf) -> Self {
        let bytes = match std::fs::read(&file) {
            Ok(b) => b,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                return Self {
                    entries: Vec::new(),
                    file: Some(file),
                }
            }
            Err(e) => {
                eprintln!(
                    "spectra: {} could not be read ({e}); the repository library will not be saved this session",
                    file.display()
                );
                return Self::default();
            }
        };
        let Ok(entries) = serde_json::from_slice::<Vec<Entry>>(&bytes) else {
            let aside = file.with_extension(format!("unreadable-{}.json", now()));
            if let Err(e) = std::fs::rename(&file, &aside) {
                eprintln!(
                    "spectra: {} is unreadable and could not be moved aside ({e}); the repository library will not be saved this session",
                    file.display()
                );
                return Self::default();
            }
            eprintln!(
                "spectra: {} was unreadable and was moved to {}",
                file.display(),
                aside.display()
            );
            return Self {
                entries: Vec::new(),
                file: Some(file),
            };
        };
        Self {
            entries: entries
                .into_iter()
                .filter(|e| e.path.is_absolute())
                .collect(),
            file: Some(file),
        }
    }

    fn save(&self) {
        let Some(file) = &self.file else { return };
        if let Some(dir) = file.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        if let Ok(json) = serde_json::to_vec_pretty(&self.entries) {
            // Write then rename so a crash never leaves a truncated file.
            let tmp = file.with_extension("json.tmp");
            if std::fs::write(&tmp, json).is_ok() {
                let _ = std::fs::rename(&tmp, file);
            }
        }
    }

    /// Record that `root` (already canonical and authorised) was opened.
    pub fn touch(&mut self, root: &Path, name: &str) {
        let t = now();
        match self.entries.iter_mut().find(|e| e.path == root) {
            Some(e) => {
                e.last_opened = t;
                e.name = name.to_string();
            }
            None => self.entries.push(Entry {
                path: root.to_path_buf(),
                name: name.to_string(),
                last_opened: t,
                favorite: false,
            }),
        }
        self.entries
            .sort_by_key(|e| std::cmp::Reverse(e.last_opened));
        let mut recent = 0;
        self.entries.retain(|e| {
            if e.favorite {
                return true;
            }
            recent += 1;
            recent <= MAX_RECENT
        });
        self.save();
    }

    fn position(&self, key: &RepoId) -> Option<usize> {
        self.entries
            .iter()
            .position(|e| &RepoId::for_root(&e.path) == key)
    }

    /// The authorised root for `key`, if it is in the library.
    pub fn root(&self, key: &RepoId) -> Option<PathBuf> {
        self.position(key).map(|i| self.entries[i].path.clone())
    }

    pub fn set_favorite(&mut self, key: &RepoId, favorite: bool) -> bool {
        let Some(i) = self.position(key) else {
            return false;
        };
        self.entries[i].favorite = favorite;
        self.save();
        true
    }

    /// Remove from Spectra's list. Never touches the folder itself.
    pub fn forget(&mut self, key: &RepoId) -> bool {
        let Some(i) = self.position(key) else {
            return false;
        };
        self.entries.remove(i);
        self.save();
        true
    }

    /// Favourites first, then most recently opened.
    pub fn items(&self) -> Vec<LibraryItem> {
        let mut items: Vec<LibraryItem> = self
            .entries
            .iter()
            .map(|e| LibraryItem {
                key: RepoId::for_root(&e.path),
                name: e.name.clone(),
                path: e.path.to_string_lossy().into_owned(),
                favorite: e.favorite,
                last_opened: e.last_opened,
                available: e.path.is_dir(),
            })
            .collect();
        items.sort_by(|a, b| {
            b.favorite
                .cmp(&a.favorite)
                .then(b.last_opened.cmp(&a.last_opened))
        });
        items
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lib(dir: &Path) -> Library {
        Library::load(dir.join("repositories.json"))
    }

    #[test]
    fn an_unreadable_file_is_moved_aside_never_overwritten() {
        let cfg = tempfile::tempdir().unwrap();
        let file = cfg.path().join("repositories.json");
        std::fs::write(&file, "{damaged").unwrap();
        let mut l = lib(cfg.path());
        assert!(l.items().is_empty());
        let r = tempfile::tempdir().unwrap();
        l.touch(&r.path().canonicalize().unwrap(), "fresh");
        let kept: Vec<_> = std::fs::read_dir(cfg.path())
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().contains("unreadable-"))
            .collect();
        assert_eq!(kept.len(), 1, "the damaged file is kept beside the new one");
        assert_eq!(std::fs::read_to_string(kept[0].path()).unwrap(), "{damaged");
        assert_eq!(lib(cfg.path()).items().len(), 1);
    }

    #[cfg(unix)]
    #[test]
    fn a_file_that_cannot_be_read_is_not_replaced() {
        // A directory in the file's place fails to read with an error other
        // than NotFound, as a permissions or sharing error would.
        let cfg = tempfile::tempdir().unwrap();
        let file = cfg.path().join("repositories.json");
        std::fs::create_dir(&file).unwrap();
        let mut l = lib(cfg.path());
        let r = tempfile::tempdir().unwrap();
        l.touch(&r.path().canonicalize().unwrap(), "fresh");
        assert!(file.is_dir(), "nothing was written over it");
        assert!(!cfg.path().join("repositories.json.tmp").exists());
    }

    #[test]
    fn records_reopens_and_persists() {
        let cfg = tempfile::tempdir().unwrap();
        let a = tempfile::tempdir().unwrap();
        let b = tempfile::tempdir().unwrap();
        let (ra, rb) = (
            a.path().canonicalize().unwrap(),
            b.path().canonicalize().unwrap(),
        );
        let mut l = lib(cfg.path());
        l.touch(&ra, "alpha");
        l.touch(&rb, "beta");
        l.touch(&ra, "alpha"); // reopen moves it to the front, no duplicate
        let items = lib(cfg.path()).items(); // reload from disk
        assert_eq!(items.len(), 2);
        assert!(items.iter().all(|i| i.available));
        assert_eq!(lib(cfg.path()).root(&RepoId::for_root(&rb)), Some(rb));
    }

    #[test]
    fn favourites_sort_first_and_survive_the_recent_cap() {
        let cfg = tempfile::tempdir().unwrap();
        let mut l = lib(cfg.path());
        let fav = PathBuf::from("/fav/repo");
        l.touch(&fav, "fav");
        assert!(l.set_favorite(&RepoId::for_root(&fav), true));
        for i in 0..(MAX_RECENT + 5) {
            l.touch(&PathBuf::from(format!("/r/{i}")), "r");
        }
        let items = l.items();
        assert_eq!(items[0].name, "fav");
        assert!(items[0].favorite);
        assert_eq!(items.len(), MAX_RECENT + 1);
    }

    #[test]
    fn forget_only_removes_the_entry() {
        let cfg = tempfile::tempdir().unwrap();
        let repo = tempfile::tempdir().unwrap();
        let root = repo.path().canonicalize().unwrap();
        std::fs::write(root.join("keep.txt"), "x").unwrap();
        let mut l = lib(cfg.path());
        l.touch(&root, "repo");
        assert!(l.forget(&RepoId::for_root(&root)));
        assert!(l.items().is_empty());
        assert!(
            root.join("keep.txt").exists(),
            "the folder itself is untouched"
        );
        assert!(!l.forget(&RepoId::for_root(&root)));
    }

    #[test]
    fn unknown_keys_and_corrupt_files_grant_nothing() {
        let cfg = tempfile::tempdir().unwrap();
        std::fs::write(cfg.path().join("repositories.json"), b"{not json").unwrap();
        let mut l = lib(cfg.path());
        assert!(l.items().is_empty());
        let key = RepoId::for_root(Path::new("/etc"));
        assert_eq!(l.root(&key), None);
        assert!(!l.set_favorite(&key, true));
        // Relative paths smuggled into the file are dropped on load.
        std::fs::write(
            cfg.path().join("repositories.json"),
            br#"[{"path":"relative/x","name":"x","last_opened":1}]"#,
        )
        .unwrap();
        assert!(lib(cfg.path()).items().is_empty());
    }

    #[test]
    fn moved_repositories_are_reported_unavailable() {
        let cfg = tempfile::tempdir().unwrap();
        let mut l = lib(cfg.path());
        l.touch(Path::new("/definitely/not/here"), "gone");
        assert!(!l.items()[0].available);
    }
}
