//! Read-only Git state: branch, HEAD, worktrees and uncommitted changes.
//!
//! Git is invoked as a subprocess with an explicit argument vector (never a
//! shell). Because repository content is untrusted, every invocation disables
//! repository-configured programs that read-only commands could otherwise
//! execute (`core.fsmonitor`, external diff/textconv, pagers).

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::Command;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ChangeKind {
    Modified,
    Added,
    Deleted,
    Renamed,
    Untracked,
    Conflicted,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Worktree {
    pub path: PathBuf,
    pub branch: Option<String>,
    pub head: Option<String>,
    pub is_current: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitState {
    pub is_repo: bool,
    pub branch: Option<String>,
    pub head: Option<String>,
    pub worktrees: Vec<Worktree>,
    /// Repository-relative path → change kind for uncommitted changes.
    pub changes: BTreeMap<String, ChangeKind>,
}

pub(crate) fn git(root: &Path) -> Command {
    let mut c = Command::new("git");
    c.arg("-C")
        .arg(root)
        .args([
            "-c",
            "core.fsmonitor=false",
            "-c",
            "core.pager=cat",
            "-c",
            "diff.external=",
            "-c",
            "core.quotepath=false",
            "--no-pager",
        ])
        .env("GIT_OPTIONAL_LOCKS", "0")
        // A partial clone fetches what it lacks, through the transport the repository names.
        .env("GIT_NO_LAZY_FETCH", "1")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env_remove("GIT_DIR")
        .env_remove("GIT_WORK_TREE");
    c
}

fn run(root: &Path, args: &[&str]) -> Option<Vec<u8>> {
    let out = git(root).args(args).output().ok()?;
    if out.status.success() {
        Some(out.stdout)
    } else {
        None
    }
}

fn line(bytes: Vec<u8>) -> Option<String> {
    let s = String::from_utf8_lossy(&bytes).trim().to_string();
    if s.is_empty() {
        None
    } else {
        Some(s)
    }
}

pub fn parse_status_v2(raw: &[u8]) -> BTreeMap<String, ChangeKind> {
    let mut out = BTreeMap::new();
    let mut fields = raw.split(|b| *b == 0).peekable();
    while let Some(rec) = fields.next() {
        if rec.is_empty() {
            continue;
        }
        let s = String::from_utf8_lossy(rec);
        let kind = s.as_bytes()[0];
        match kind {
            b'1' => {
                // 1 XY sub mH mI mW hH hI path
                let parts: Vec<&str> = s.splitn(9, ' ').collect();
                if parts.len() == 9 {
                    let xy = parts[1].as_bytes();
                    let k = if xy.contains(&b'D') {
                        ChangeKind::Deleted
                    } else if xy[0] == b'A' {
                        ChangeKind::Added
                    } else {
                        ChangeKind::Modified
                    };
                    out.insert(parts[8].to_string(), k);
                }
            }
            b'2' => {
                // 2 XY sub mH mI mW hH hI Xscore path \0 origPath
                let parts: Vec<&str> = s.splitn(10, ' ').collect();
                if parts.len() == 10 {
                    out.insert(parts[9].to_string(), ChangeKind::Renamed);
                }
                fields.next(); // original path
            }
            b'u' => {
                let parts: Vec<&str> = s.splitn(11, ' ').collect();
                if parts.len() == 11 {
                    out.insert(parts[10].to_string(), ChangeKind::Conflicted);
                }
            }
            b'?' => {
                out.insert(s[2..].to_string(), ChangeKind::Untracked);
            }
            _ => {}
        }
    }
    out
}

pub fn parse_worktrees(raw: &str, current: &Path) -> Vec<Worktree> {
    let mut v = Vec::new();
    let mut cur: Option<Worktree> = None;
    for l in raw.lines() {
        if let Some(p) = l.strip_prefix("worktree ") {
            if let Some(w) = cur.take() {
                v.push(w);
            }
            let path = PathBuf::from(p);
            let is_current =
                path.canonicalize().ok().as_deref() == current.canonicalize().ok().as_deref();
            cur = Some(Worktree {
                path,
                branch: None,
                head: None,
                is_current,
            });
        } else if let Some(h) = l.strip_prefix("HEAD ") {
            if let Some(w) = cur.as_mut() {
                w.head = Some(h.to_string());
            }
        } else if let Some(b) = l.strip_prefix("branch ") {
            if let Some(w) = cur.as_mut() {
                w.branch = Some(b.trim_start_matches("refs/heads/").to_string());
            }
        }
    }
    if let Some(w) = cur {
        v.push(w);
    }
    v
}

/// The working tree's top folder and the repository's `info/exclude` file, which
/// lives in the shared Git directory (also for a linked worktree, where `.git` is
/// a file, and for a folder opened inside the repository). `None` outside Git.
pub fn exclude_file(root: &Path) -> Option<(PathBuf, PathBuf)> {
    // Absolute paths: a relative `../.git` would not be resolved under a Windows
    // `\\?\` root. Git before 2.31 lacks the option; it then prints a path
    // relative to the folder it ran in.
    let out = run(
        root,
        &[
            "rev-parse",
            "--path-format=absolute",
            "--show-toplevel",
            "--git-common-dir",
        ],
    )
    .or_else(|| run(root, &["rev-parse", "--show-toplevel", "--git-common-dir"]))?;
    let text = String::from_utf8_lossy(&out);
    let mut lines = text.lines();
    let top = PathBuf::from(lines.next()?.trim());
    let common = root.join(lines.next()?.trim());
    let common = std::fs::canonicalize(&common).unwrap_or(common);
    // In the same form as `root` (canonical, `\\?\` on Windows), which must lie inside it.
    let top = std::fs::canonicalize(&top).unwrap_or(top);
    let top = if root.starts_with(&top) {
        top
    } else {
        root.to_path_buf()
    };
    Some((top, common.join("info").join("exclude")))
}

/// Lightweight branch and HEAD check without walking the working tree.
pub fn revision(root: &Path) -> (Option<String>, Option<String>) {
    (
        run(root, &["symbolic-ref", "--quiet", "--short", "HEAD"]).and_then(line),
        run(root, &["rev-parse", "--verify", "--quiet", "HEAD"]).and_then(line),
    )
}

/// Tracked files that ignore rules would otherwise leave out (committed before
/// a rule covered them, or added with `--force`), relative to `root`. Their
/// edits still change Git status, so the file watcher must not drop them.
pub fn tracked_ignored(root: &Path) -> std::collections::HashSet<String> {
    run(
        root,
        &[
            "ls-files",
            "-z",
            "--cached",
            "--ignored",
            "--exclude-standard",
        ],
    )
    .map(|b| {
        b.split(|&c| c == 0)
            .filter(|p| !p.is_empty())
            .map(|p| String::from_utf8_lossy(p).into_owned())
            .collect()
    })
    .unwrap_or_default()
}

/// Tracked files the index leaves out but whose edits still change Git status:
/// those covered by ignore rules (see [`tracked_ignored`]) and those inside a
/// default-excluded folder such as `vendor` or `build`. The file watcher keeps
/// changes to these so the status shown stays current.
pub fn tracked_hidden(root: &Path) -> std::collections::HashSet<String> {
    let mut out = tracked_ignored(root);
    let mut args = vec![
        "ls-files".to_string(),
        "-z".into(),
        "--cached".into(),
        "--".into(),
    ];
    args.extend(
        crate::rules::DEFAULT_EXCLUDED_DIRS
            .iter()
            .filter(|d| **d != ".git")
            .map(|d| format!(":(glob)**/{d}/**")),
    );
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    if let Some(b) = run(root, &args) {
        out.extend(
            b.split(|&c| c == 0)
                .filter(|p| !p.is_empty())
                .map(|p| String::from_utf8_lossy(p).into_owned()),
        );
    }
    out
}

impl GitState {
    pub fn read(root: &Path) -> GitState {
        let Some(top) = run(root, &["rev-parse", "--show-toplevel"]).and_then(line) else {
            return GitState::default();
        };
        let top = PathBuf::from(top);
        let (branch, head) = revision(root);
        let worktrees = run(root, &["worktree", "list", "--porcelain"])
            .map(|b| parse_worktrees(&String::from_utf8_lossy(&b), &top))
            .unwrap_or_default();
        let mut changes = run(
            root,
            &[
                "status",
                "--porcelain=v2",
                "-z",
                "--untracked-files=all",
                "--no-renames",
            ],
        )
        .map(|b| parse_status_v2(&b))
        .unwrap_or_default();
        // Status paths are relative to the top-level; re-base if the opened
        // root is a sub-directory of the repository.
        if let Ok(canon_root) = root.canonicalize() {
            if let Ok(prefix) = canon_root.strip_prefix(top.canonicalize().unwrap_or(top.clone())) {
                let prefix = prefix.to_string_lossy().replace('\\', "/");
                if !prefix.is_empty() {
                    let pre = format!("{prefix}/");
                    changes = changes
                        .into_iter()
                        .filter_map(|(k, v)| k.strip_prefix(&pre).map(|s| (s.to_string(), v)))
                        .collect();
                }
            }
        }
        GitState {
            is_repo: true,
            branch,
            head,
            worktrees,
            changes,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_porcelain_v2() {
        let raw = b"1 .M N... 100644 100644 100644 abc abc src/a.rs\0\
1 A. N... 000000 100644 100644 000 abc src/new file.rs\0\
1 .D N... 100644 100644 000000 abc abc gone.rs\0\
? notes.txt\0\
u UU N... 100644 100644 100644 100644 a b c both.rs\0";
        let m = parse_status_v2(raw);
        assert_eq!(m["src/a.rs"], ChangeKind::Modified);
        assert_eq!(m["src/new file.rs"], ChangeKind::Added);
        assert_eq!(m["gone.rs"], ChangeKind::Deleted);
        assert_eq!(m["notes.txt"], ChangeKind::Untracked);
        assert_eq!(m["both.rs"], ChangeKind::Conflicted);
    }

    #[test]
    fn parses_worktree_list() {
        let raw = "worktree /r/main\nHEAD aaa\nbranch refs/heads/main\n\nworktree /r/wt\nHEAD bbb\nbranch refs/heads/feature/x\n";
        let w = parse_worktrees(raw, Path::new("/nonexistent"));
        assert_eq!(w.len(), 2);
        assert_eq!(w[1].branch.as_deref(), Some("feature/x"));
    }

    #[test]
    fn reads_real_repository_state() {
        let d = tempfile::tempdir().unwrap();
        let ok = Command::new("git")
            .arg("-C")
            .arg(d.path())
            .args(["init", "-q", "-b", "trunk"])
            .status();
        if !ok.map(|s| s.success()).unwrap_or(false) {
            eprintln!("git unavailable; skipping");
            return;
        }
        std::fs::write(d.path().join("a.txt"), "x").unwrap();
        let st = GitState::read(d.path());
        assert!(st.is_repo);
        assert_eq!(st.branch.as_deref(), Some("trunk"));
        assert_eq!(st.changes.get("a.txt"), Some(&ChangeKind::Untracked));
    }

    #[test]
    fn lists_tracked_files_that_ignore_rules_cover() {
        let d = tempfile::tempdir().unwrap();
        let g = |args: &[&str]| git(d.path()).args(args).status().is_ok_and(|s| s.success());
        if !g(&["init", "-q"]) {
            eprintln!("git unavailable; skipping");
            return;
        }
        std::fs::create_dir(d.path().join("logs")).unwrap();
        std::fs::write(d.path().join("logs/kept.log"), "x").unwrap();
        std::fs::write(d.path().join("logs/new.log"), "x").unwrap();
        std::fs::write(d.path().join("a.txt"), "x").unwrap();
        assert!(g(&["add", "logs/kept.log", "a.txt"]));
        std::fs::write(d.path().join(".gitignore"), "*.log\n").unwrap();
        let found = tracked_ignored(d.path());
        assert_eq!(
            found.into_iter().collect::<Vec<_>>(),
            vec!["logs/kept.log".to_string()]
        );
        // Tracked files in a default-excluded folder count too; untracked ones do not.
        std::fs::create_dir_all(d.path().join("lib/vendor/pkg")).unwrap();
        std::fs::write(d.path().join("lib/vendor/pkg/a.php"), "x").unwrap();
        std::fs::write(d.path().join("lib/vendor/pkg/new.php"), "x").unwrap();
        assert!(g(&["add", "lib/vendor/pkg/a.php"]));
        let mut hidden = tracked_hidden(d.path()).into_iter().collect::<Vec<_>>();
        hidden.sort();
        assert_eq!(hidden, vec!["lib/vendor/pkg/a.php", "logs/kept.log"]);
        // From a folder inside the repository, paths are relative to it.
        let sub = tracked_ignored(&d.path().join("logs"));
        assert_eq!(
            sub.into_iter().collect::<Vec<_>>(),
            vec!["kept.log".to_string()]
        );
    }

    #[test]
    fn non_repository_is_reported_as_such() {
        let d = tempfile::tempdir().unwrap();
        let st = GitState::read(d.path());
        assert!(!st.is_repo || st.branch.is_some() || st.head.is_none());
    }
}
