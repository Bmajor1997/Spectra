//! Whether a changed path is one the index leaves out because of `.gitignore`,
//! `.ignore`, `.git/info/exclude` or the global git excludes, for the file
//! watcher: changes to ignored files (logs, caches, build output) need no
//! rescan. Matchers are read lazily per directory and cached; call `reset`
//! when an ignore file changes.

use ignore::gitignore::{Gitignore, GitignoreBuilder};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

pub struct IgnoreCache {
    root: PathBuf,
    /// Like the indexer, ignore files count only inside a git repository.
    enabled: bool,
    dirs: HashMap<PathBuf, Option<Gitignore>>,
    base: Option<Vec<Gitignore>>,
}

impl IgnoreCache {
    pub fn new(root: &Path) -> Self {
        Self {
            root: root.to_path_buf(),
            enabled: root.join(".git").exists(),
            dirs: HashMap::new(),
            base: None,
        }
    }

    /// Forget cached matchers (an ignore file changed).
    pub fn reset(&mut self) {
        self.dirs.clear();
        self.base = None;
    }

    /// Forget cached matchers for a folder and everything in it (it was moved,
    /// replaced or removed, so its ignore files may now be different ones).
    pub fn forget_under(&mut self, rel: &str) {
        let dir = self.root.join(rel);
        self.dirs.retain(|d, _| !d.starts_with(&dir));
    }

    fn dir(&mut self, dir: &Path) -> Option<&Gitignore> {
        self.dirs
            .entry(dir.to_path_buf())
            .or_insert_with(|| {
                let mut b = GitignoreBuilder::new(dir);
                let mut any = false;
                for name in [".gitignore", ".ignore"] {
                    let file = dir.join(name);
                    if file.is_file() && b.add(&file).is_none() {
                        any = true;
                    }
                }
                any.then(|| b.build().ok()).flatten()
            })
            .as_ref()
    }

    fn base(&mut self) -> &[Gitignore] {
        let root = self.root.clone();
        self.base.get_or_insert_with(|| {
            let mut out = Vec::new();
            let mut b = GitignoreBuilder::new(&root);
            let exclude = root.join(".git/info/exclude");
            if exclude.is_file() && b.add(&exclude).is_none() {
                if let Ok(g) = b.build() {
                    out.push(g);
                }
            }
            let (global, _) = Gitignore::global();
            out.push(global);
            out
        })
    }

    /// Whether the repository-relative path (with `/` separators) is ignored.
    pub fn ignored(&mut self, rel: &str) -> bool {
        if !self.enabled || rel.is_empty() {
            return false;
        }
        let path = self.root.join(rel);
        let parts: Vec<&str> = rel.split('/').collect();
        // The deepest ignore file decides first, as in git.
        for depth in (0..parts.len()).rev() {
            let dir = parts[..depth]
                .iter()
                .fold(self.root.clone(), |d, p| d.join(p));
            if let Some(g) = self.dir(&dir) {
                let m = g.matched_path_or_any_parents(&path, false);
                if m.is_ignore() {
                    return true;
                }
                if m.is_whitelist() {
                    return false;
                }
            }
        }
        // `.git/info/exclude` before the global excludes: a `!keep` there wins over them.
        for g in self.base() {
            let m = g.matched_path_or_any_parents(&path, false);
            if m.is_ignore() {
                return true;
            }
            if m.is_whitelist() {
                return false;
            }
        }
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn follows_nested_ignore_files_and_negation() {
        let d = tempfile::tempdir().unwrap();
        let root = d.path();
        fs::create_dir_all(root.join(".git/info")).unwrap();
        fs::create_dir_all(root.join("app/logs")).unwrap();
        fs::write(root.join(".gitignore"), "*.log\nbuild/\n").unwrap();
        fs::write(root.join("app/.gitignore"), "!keep.log\n").unwrap();
        fs::write(root.join(".git/info/exclude"), "secret.txt\n").unwrap();
        let mut c = IgnoreCache::new(root);
        assert!(c.ignored("app/logs/run.log"));
        assert!(c.ignored("build/out/main.js"));
        assert!(!c.ignored("app/keep.log"));
        assert!(c.ignored("secret.txt"));
        assert!(!c.ignored("src/main.rs"));
        fs::write(root.join(".gitignore"), "").unwrap();
        c.reset();
        assert!(!c.ignored("app/logs/run.log"));
    }

    #[test]
    fn a_moved_folder_drops_its_cached_rules() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::create_dir_all(root.join(".git")).unwrap();
        std::fs::create_dir_all(root.join("src/deep")).unwrap();
        std::fs::write(root.join("src/.gitignore"), "*.rs\n").unwrap();
        let mut cache = IgnoreCache::new(root);
        assert!(cache.ignored("src/deep/a.rs"));
        // `src` replaced by a folder without that rule.
        std::fs::remove_dir_all(root.join("src")).unwrap();
        std::fs::create_dir_all(root.join("src/deep")).unwrap();
        assert!(cache.ignored("src/deep/a.rs"), "still cached");
        cache.forget_under("src");
        assert!(!cache.ignored("src/deep/a.rs"));
    }

    #[test]
    fn exclude_negation_wins_over_a_global_rule() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::create_dir_all(root.join(".git/info")).unwrap();
        std::fs::write(root.join(".git/info/exclude"), "!keep.txt\n").unwrap();
        let mut global = GitignoreBuilder::new(root);
        global.add_line(None, "*.txt").unwrap();
        let mut cache = IgnoreCache::new(root);
        // Stand-in for the user's global excludes.
        cache.base();
        cache.base.as_mut().unwrap().push(global.build().unwrap());
        assert!(!cache.ignored("keep.txt"));
        assert!(cache.ignored("other.txt"));
    }

    #[test]
    fn outside_git_nothing_is_ignored() {
        let d = tempfile::tempdir().unwrap();
        fs::write(d.path().join(".gitignore"), "*.log\n").unwrap();
        assert!(!IgnoreCache::new(d.path()).ignored("a.log"));
    }
}
