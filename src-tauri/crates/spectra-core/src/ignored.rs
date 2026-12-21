//! For the file watcher: whether a changed path is one the index leaves out
//! (because of `.ignore`, `.gitignore`, `.git/info/exclude` or the global git
//! excludes, inside a git repository or not, as the indexer does) and whether
//! Git itself ignores it. A change needs no rescan only when neither the scene
//! nor Git status can show it. Matchers are read lazily per directory and
//! cached; call `reset` when an ignore file changes.

use ignore::gitignore::{Gitignore, GitignoreBuilder};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

/// The user's global git excludes, rooted at the working tree. Not
/// `Gitignore::global()`: that roots the matcher at the process's current
/// folder, and matching a path outside its root panics.
fn global_excludes(top: &Path) -> Gitignore {
    GitignoreBuilder::new(top).build_global().0
}

pub struct IgnoreCache {
    root: PathBuf,
    /// Whether the folder is in a git repository, where Git status can show
    /// paths that only `.ignore` rules leave out of the index.
    git: bool,
    /// The working tree's top folder and its `info/exclude` file.
    exclude: Option<(PathBuf, PathBuf)>,
    /// Per directory: its `.ignore` and `.gitignore` rules, kept apart because a
    /// `.ignore` rule at any level takes precedence over every `.gitignore` rule.
    dirs: HashMap<PathBuf, [Option<Gitignore>; 2]>,
    base: Option<Vec<Gitignore>>,
}

impl IgnoreCache {
    pub fn new(root: &Path) -> Self {
        let exclude = crate::git::exclude_file(root);
        Self {
            root: root.to_path_buf(),
            // Also a folder opened inside a repository, or a linked worktree.
            git: exclude.is_some() || root.ancestors().any(|d| d.join(".git").exists()),
            exclude,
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

    /// The rules of one kind (0: `.ignore`, 1: `.gitignore`) in one directory.
    fn dir(&mut self, dir: &Path, kind: usize) -> Option<&Gitignore> {
        self.dirs.entry(dir.to_path_buf()).or_insert_with(|| {
            [".ignore", ".gitignore"].map(|name| {
                let file = dir.join(name);
                let mut b = GitignoreBuilder::new(dir);
                (file.is_file() && b.add(&file).is_none())
                    .then(|| b.build().ok())
                    .flatten()
            })
        })[kind]
            .as_ref()
    }

    fn base(&mut self) -> &[Gitignore] {
        let (top, exclude) = self
            .exclude
            .clone()
            .unwrap_or_else(|| (self.root.clone(), self.root.join(".git/info/exclude")));
        self.base.get_or_insert_with(|| {
            let mut out = Vec::new();
            // Its patterns are relative to the top of the working tree.
            let mut b = GitignoreBuilder::new(&top);
            if exclude.is_file() && b.add(&exclude).is_none() {
                if let Ok(g) = b.build() {
                    out.push(g);
                }
            }
            out.push(global_excludes(&top));
            out
        })
    }

    /// Whether the index leaves out the repository-relative path (with `/` separators).
    pub fn ignored(&mut self, rel: &str) -> bool {
        self.matches(rel, &[0, 1])
    }

    /// Whether a change to this path can show in Git status: the folder is in a
    /// repository and Git's own rules (`.gitignore`, exclude, global) do not
    /// ignore it. Tracked files Git ignores are handled by the caller.
    pub fn git_visible(&mut self, rel: &str) -> bool {
        self.git && !self.matches(rel, &[1])
    }

    /// Ignore files of the given kinds (0: `.ignore`, 1: `.gitignore`), then the
    /// repository's exclude file and the global excludes.
    fn matches(&mut self, rel: &str, kinds: &[usize]) -> bool {
        if rel.is_empty() {
            return false;
        }
        let path = self.root.join(rel);
        let parts: Vec<&str> = rel.split('/').collect();
        // As in the indexer: `.ignore` files first, then `.gitignore` files; within
        // each kind the deepest file that matches decides, as in git.
        for &kind in kinds {
            for depth in (0..parts.len()).rev() {
                let dir = parts[..depth]
                    .iter()
                    .fold(self.root.clone(), |d, p| d.join(p));
                if let Some(g) = self.dir(&dir, kind) {
                    let m = g.matched_path_or_any_parents(&path, false);
                    if m.is_ignore() {
                        return true;
                    }
                    if m.is_whitelist() {
                        return false;
                    }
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
    fn ignore_files_outrank_gitignore_files_at_any_depth() {
        let d = tempfile::tempdir().unwrap();
        let root = d.path();
        fs::create_dir_all(root.join(".git")).unwrap();
        fs::create_dir_all(root.join("sub")).unwrap();
        fs::write(root.join(".ignore"), "!keep.txt\n").unwrap();
        fs::write(root.join("sub/.gitignore"), "*.txt\n").unwrap();
        fs::write(root.join("sub/keep.txt"), "").unwrap();
        fs::write(root.join("sub/other.txt"), "").unwrap();
        let mut c = IgnoreCache::new(root);
        assert!(!c.ignored("sub/keep.txt"));
        assert!(c.ignored("sub/other.txt"));
        // The indexer agrees.
        let seen: Vec<String> = ignore::WalkBuilder::new(root)
            .hidden(false)
            .parents(false)
            .build()
            .filter_map(|e| e.ok())
            .filter_map(|e| {
                e.path()
                    .strip_prefix(root)
                    .ok()
                    .map(|p| p.to_string_lossy().replace('\\', "/"))
            })
            .collect();
        assert!(seen.contains(&"sub/keep.txt".to_string()));
        assert!(!seen.contains(&"sub/other.txt".to_string()));
    }

    #[test]
    fn a_linked_worktree_uses_the_shared_exclude_file() {
        let d = tempfile::tempdir().unwrap();
        let base = d.path().canonicalize().unwrap();
        let main = base.join("main");
        fs::create_dir_all(main.join("sub")).unwrap();
        let g = |dir: &Path, args: &[&str]| {
            assert!(std::process::Command::new("git")
                .arg("-C")
                .arg(dir)
                .args(["-c", "user.email=t@t", "-c", "user.name=t"])
                .args(args)
                .status()
                .unwrap()
                .success())
        };
        g(&main, &["init", "-q"]);
        fs::write(main.join("sub/a.rs"), "").unwrap();
        g(&main, &["add", "-A"]);
        g(&main, &["commit", "-qm", "i"]);
        g(&main, &["worktree", "add", "-q", "../wt"]);
        fs::write(
            main.join(".git/info/exclude"),
            "secret.txt\n/sub/top-only.txt\n",
        )
        .unwrap();
        let mut wt = IgnoreCache::new(&base.join("wt"));
        assert!(wt.ignored("secret.txt"));
        assert!(!wt.git_visible("secret.txt"));
        assert!(wt.git_visible("other.txt"));
        // Opened at a folder inside the repository: patterns stay relative to its top.
        let mut sub = IgnoreCache::new(&main.join("sub"));
        assert!(sub.ignored("top-only.txt"));
        assert!(!sub.git_visible("top-only.txt"));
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
    fn global_excludes_are_rooted_at_the_working_tree() {
        let dir = tempfile::tempdir().unwrap();
        // Empty when the user has no global excludes file (as on this test machine).
        let g = global_excludes(dir.path());
        assert!(g.is_empty() || g.path() == dir.path());
        // A repository outside the current folder is matched without panicking.
        let mut cache = IgnoreCache::new(dir.path());
        assert!(!cache.ignored("src/a.rs"));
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
    fn outside_git_rules_still_apply_but_nothing_is_git_visible() {
        let d = tempfile::tempdir().unwrap();
        fs::write(d.path().join(".gitignore"), "*.log\n").unwrap();
        let mut c = IgnoreCache::new(d.path());
        assert!(c.ignored("a.log"));
        assert!(!c.git_visible("a.rs"));
    }

    #[test]
    fn paths_only_ignore_files_leave_out_stay_git_visible() {
        let d = tempfile::tempdir().unwrap();
        let root = d.path();
        fs::create_dir_all(root.join(".git")).unwrap();
        fs::create_dir_all(root.join("sub")).unwrap();
        fs::write(root.join(".ignore"), "example.txt\n").unwrap();
        fs::write(root.join(".gitignore"), "*.log\n").unwrap();
        let mut c = IgnoreCache::new(root);
        assert!(c.ignored("example.txt"));
        assert!(c.git_visible("example.txt"));
        assert!(c.ignored("run.log"));
        assert!(!c.git_visible("run.log"));
        // A folder opened inside the repository is in it too.
        let mut sub = IgnoreCache::new(&root.join("sub"));
        assert!(sub.git_visible("a.txt"));
    }
}
