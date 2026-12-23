//! Filesystem watcher for the open repository.
//!
//! The webview cannot choose what is watched: it names a repository it opened,
//! and the root comes from the registry. Changes are reported as
//! repository-relative paths after a short quiet period, so the webview can
//! rescan once per burst. Changes neither the scene nor Git status can show
//! (ignored or excluded paths Git ignores too, and untracked) and Git internals
//! other than HEAD, the index and refs are dropped.
use crate::{registry::RepoId, root_of, AppState, CommandError};
use notify::event::{CreateKind, ModifyKind};
use notify::{EventKind, RecursiveMode, Watcher};
use serde::Serialize;
use spectra_core::rules::is_default_excluded_dir;
use std::collections::BTreeSet;
use std::path::{Component, Path, PathBuf};
use std::sync::{mpsc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State};

/// Quiet period before a burst of changes is reported.
const QUIET: Duration = Duration::from_millis(400);
/// A continuous burst is still reported at least this often.
const MAX_WAIT: Duration = Duration::from_secs(2);
/// Most paths listed in one report; the rest are counted in `more`.
const MAX_PATHS: usize = 64;

#[derive(Default)]
pub struct Watching(Mutex<Option<(RepoId, notify::RecommendedWatcher)>>);

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepositoryChanged {
    pub repo_id: RepoId,
    /// Repository-relative paths that changed (files or folders), sorted.
    pub paths: Vec<String>,
    /// Changed paths not listed because of the cap.
    pub more: usize,
    /// Branch, index or refs changed (Git status may differ).
    pub git: bool,
    /// The watch ended unexpectedly: no further changes are reported.
    pub stopped: bool,
}

/// What a raw event path means for the scene, if anything.
#[derive(Debug, PartialEq)]
pub enum Change {
    Path(String),
    /// A path inside a default-excluded folder (`vendor`, `build`...): it counts
    /// only if Git tracks it, since then its edits change Git status.
    Excluded(String),
    Git,
    /// `.git/info/exclude` changed: ignore rules and the scene may differ.
    Rules,
}

/// Windows canonical roots carry a `\\?\` prefix that watcher paths may lack.
fn plain(root: &Path) -> Option<PathBuf> {
    root.to_str()?.strip_prefix(r"\\?\").map(PathBuf::from)
}

pub fn classify(root: &Path, path: &Path) -> Option<Change> {
    let rel = path
        .strip_prefix(root)
        .ok()
        .or_else(|| path.strip_prefix(plain(root)?).ok())?;
    let parts: Vec<String> = rel
        .components()
        .map(|c| match c {
            Component::Normal(s) => Some(s.to_string_lossy().into_owned()),
            _ => None,
        })
        .collect::<Option<_>>()?;
    let first = parts.first()?;
    if first == ".git" {
        return git_change(&parts[1..]);
    }
    // Default exclusions apply to folders and what is inside them, as in the
    // index: a file that happens to be named `build` or `target` still counts.
    let (last, dirs) = parts.split_last()?;
    if dirs.iter().any(|p| p == ".git") || last == ".git" {
        return None;
    }
    if is_default_excluded_dir(last) && path.is_dir() {
        return None;
    }
    if dirs.iter().any(|p| is_default_excluded_dir(p)) {
        return Some(Change::Excluded(parts.join("/")));
    }
    Some(Change::Path(parts.join("/")))
}

/// A change inside a Git directory, by its path relative to that directory.
fn git_change(rest: &[String]) -> Option<Change> {
    if rest.last().is_some_and(|p| p.ends_with(".lock")) {
        return None;
    }
    match rest
        .iter()
        .map(String::as_str)
        .collect::<Vec<_>>()
        .as_slice()
    {
        ["info", "exclude"] => Some(Change::Rules),
        ["HEAD" | "index" | "packed-refs", ..] | ["refs", ..] => Some(Change::Git),
        _ => None,
    }
}

/// Git directories outside the watched root. A linked worktree's `.git` is a
/// file naming its own directory (HEAD, index), which names the shared one
/// (refs, packed-refs, info/exclude) in `commondir`. A folder opened inside a
/// repository has its Git directory in a folder above it.
pub fn external_git_dirs(root: &Path) -> Vec<PathBuf> {
    let Some(top) = root.ancestors().find(|a| a.join(".git").exists()) else {
        return Vec::new(); // Not in a Git repository.
    };
    let dot = top.join(".git");
    let mut out = Vec::new();
    if dot.is_dir() {
        out.push(dot);
    } else if let Some(dir) = std::fs::read_to_string(&dot).ok().and_then(|text| {
        text.lines()
            .find_map(|l| l.strip_prefix("gitdir:"))
            .map(|d| d.trim().to_owned())
    }) {
        let own = top.join(dir);
        // Own first: it lies inside the shared directory, and the first match classifies.
        out.push(own.clone());
        if let Ok(common) = std::fs::read_to_string(own.join("commondir")) {
            out.push(own.join(common.trim()));
        }
    }
    let root = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    out.into_iter()
        .filter_map(|d| d.canonicalize().ok())
        // Already watched as part of the root.
        .filter(|d| !d.starts_with(&root))
        .collect()
}

/// Classify a path inside one of the external Git directories.
/// The directories are canonical, so on Windows they carry the `\\?\` prefix that watcher paths
/// may lack: both forms are matched, as in [`classify`].
fn classify_external(dirs: &[PathBuf], path: &Path) -> Option<Change> {
    let rel = dirs.iter().find_map(|d| {
        path.strip_prefix(d)
            .ok()
            .or_else(|| path.strip_prefix(plain(d)?).ok())
    })?;
    let rest: Vec<String> = rel
        .components()
        .map(|c| c.as_os_str().to_string_lossy().into_owned())
        .collect();
    git_change(&rest)
}

/// Whether a change to `path` touches a tracked file the index leaves out: the
/// file itself or, when a folder was moved or removed (one event for the whole
/// folder), any such file inside it.
fn holds_tracked(tracked: &std::collections::HashSet<String>, path: &str, moved: bool) -> bool {
    tracked.contains(path)
        || (moved && {
            let dir = format!("{path}/");
            tracked.iter().any(|t| t.starts_with(&dir))
        })
}

fn report(app: &AppHandle, repo: &RepoId, paths: &mut BTreeSet<String>, git: &mut bool) {
    if paths.is_empty() && !*git {
        return;
    }
    let more = paths.len().saturating_sub(MAX_PATHS);
    let event = RepositoryChanged {
        repo_id: repo.clone(),
        paths: std::mem::take(paths).into_iter().take(MAX_PATHS).collect(),
        more,
        git: std::mem::take(git),
        stopped: false,
    };
    let _ = app.emit("repository-changed", event);
    // Editor Genesis walks the repository now rather than on its next round.
    app.state::<crate::genesis::Watchers>().wake(repo.key());
}

fn run(
    app: AppHandle,
    repo: RepoId,
    root: PathBuf,
    external: Vec<PathBuf>,
    rx: mpsc::Receiver<notify::Result<notify::Event>>,
) {
    let mut paths = BTreeSet::new();
    let mut git = false;
    // Ignored files (logs, caches, build output) are not indexed: no rescan, unless
    // Git status can still show them.
    let mut ignores = spectra_core::ignored::IgnoreCache::new(&root);
    // Tracked files that match ignore rules or sit in a default-excluded folder still
    // count; read when first needed and again after Git or the rules change.
    let mut tracked_hidden: Option<std::collections::HashSet<String>> = None;
    let mut first: Option<Instant> = None;
    loop {
        let wait = first.map(|t| QUIET.min(MAX_WAIT.saturating_sub(t.elapsed())));
        let next = match wait {
            None => rx.recv().map_err(|_| mpsc::RecvTimeoutError::Disconnected),
            Some(w) => rx.recv_timeout(w),
        };
        match next {
            Ok(Ok(event)) => {
                // The platform lost events (for example an overflowed inotify queue): changes
                // may be missing, ignore files among them, so drop the cached rules and ask for
                // a full rescan, as for a watcher error.
                if event.need_rescan() {
                    ignores.reset();
                    tracked_hidden = None;
                    git = true;
                    first.get_or_insert_with(Instant::now);
                    continue;
                }
                if matches!(event.kind, EventKind::Access(_)) {
                    continue;
                }
                // A folder moved, replaced or removed: its cached ignore rules may be stale.
                let moved = matches!(
                    event.kind,
                    EventKind::Remove(_)
                        | EventKind::Create(CreateKind::Folder)
                        | EventKind::Modify(ModifyKind::Name(_))
                );
                for path in &event.paths {
                    let change =
                        classify(&root, path).or_else(|| classify_external(&external, path));
                    match change {
                        Some(Change::Path(p)) => {
                            if moved {
                                ignores.forget_under(&p);
                            }
                            let name = p.rsplit('/').next().unwrap_or(&p);
                            if name == ".gitignore" || name == ".ignore" {
                                ignores.reset();
                                tracked_hidden = None;
                                paths.insert(p);
                            } else if !ignores.ignored(&p)
                                || ignores.git_visible(&p)
                                || holds_tracked(
                                    tracked_hidden.get_or_insert_with(|| {
                                        spectra_core::git::tracked_hidden(&root)
                                    }),
                                    &p,
                                    moved,
                                )
                            {
                                paths.insert(p);
                            }
                        }
                        Some(Change::Excluded(p)) => {
                            if ignores.git_visible(&p)
                                || holds_tracked(
                                    tracked_hidden.get_or_insert_with(|| {
                                        spectra_core::git::tracked_hidden(&root)
                                    }),
                                    &p,
                                    moved,
                                )
                            {
                                paths.insert(p);
                            }
                        }
                        Some(Change::Git) => {
                            git = true;
                            tracked_hidden = None;
                        }
                        // Exclusions changed: re-read the rules and rescan (files may appear or vanish).
                        Some(Change::Rules) => {
                            ignores.reset();
                            tracked_hidden = None;
                            git = true;
                        }
                        None => {}
                    }
                }
                if (!paths.is_empty() || git) && first.is_none() {
                    first = Some(Instant::now());
                }
                if first.is_some_and(|t| t.elapsed() >= MAX_WAIT) {
                    report(&app, &repo, &mut paths, &mut git);
                    first = None;
                }
            }
            // A watcher error (for example an overflowed event queue): ask for a full rescan.
            Ok(Err(_)) => {
                ignores.reset();
                tracked_hidden = None;
                git = true;
                first.get_or_insert_with(Instant::now);
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {
                report(&app, &repo, &mut paths, &mut git);
                first = None;
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => return,
        }
    }
}

/// Watch the given repository (replacing any previous watch), or stop with `None`.
/// Resolves to false when the platform watcher could not be started.
#[tauri::command]
pub async fn watch_repository(
    app: AppHandle,
    state: State<'_, AppState>,
    watching: State<'_, Watching>,
    repo_id: Option<RepoId>,
) -> Result<bool, CommandError> {
    let mut current = watching.0.lock().map_err(|_| CommandError::Internal)?;
    let genesis = app.state::<crate::genesis::Watchers>();
    let Some(repo_id) = repo_id else {
        *current = None;
        genesis.cover(None);
        return Ok(true);
    };
    if current.as_ref().is_some_and(|(id, _)| *id == repo_id) {
        return Ok(true);
    }
    // Dropping the old watcher ends its reporting thread.
    *current = None;
    genesis.cover(None);
    let root = root_of(&state, &repo_id)?;
    let (tx, rx) = mpsc::channel();
    let Ok(mut watcher) = notify::recommended_watcher(tx) else {
        return Ok(false);
    };
    if watcher.watch(&root, RecursiveMode::Recursive).is_err() {
        return Ok(false);
    }
    // A linked worktree keeps HEAD, the index and refs outside the working tree.
    let external = external_git_dirs(&root);
    for dir in &external {
        // Best effort: without it, Git changes made elsewhere show on the next rescan.
        let _ = watcher.watch(dir, RecursiveMode::Recursive);
    }
    let (thread_app, thread_repo) = (app.clone(), repo_id.clone());
    std::thread::Builder::new()
        .name("spectra-watch".into())
        .spawn(move || {
            let (app, repo) = (thread_app.clone(), thread_repo.clone());
            let ran = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                run(thread_app, thread_repo, root, external, rx)
            }));
            if ran.is_err() {
                // Editor Genesis goes back to walking this repository on its own schedule.
                app.state::<crate::genesis::Watchers>().uncover(repo.key());
                // Say so, rather than leave the page reporting that changes are watched.
                let _ = app.emit(
                    "repository-changed",
                    RepositoryChanged {
                        repo_id: repo,
                        paths: Vec::new(),
                        more: 0,
                        git: false,
                        stopped: true,
                    },
                );
            }
        })
        .map_err(|_| CommandError::Internal)?;
    genesis.cover(Some(repo_id.key()));
    *current = Some((repo_id, watcher));
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_paths() {
        let root = Path::new("/repo");
        let c = |p: &str| classify(root, Path::new(p));
        assert_eq!(c("/repo/src/a.ts"), Some(Change::Path("src/a.ts".into())));
        assert_eq!(c("/repo/src"), Some(Change::Path("src".into())));
        assert_eq!(
            c("/repo/node_modules/x/index.js"),
            Some(Change::Excluded("node_modules/x/index.js".into()))
        );
        assert_eq!(
            c("/repo/pkg/target/debug/a"),
            Some(Change::Excluded("pkg/target/debug/a".into()))
        );
        assert_eq!(c("/repo/.git/objects/ab/cd"), None);
        assert_eq!(c("/repo/.git/index.lock"), None);
        assert_eq!(c("/repo/.git/index"), Some(Change::Git));
        assert_eq!(c("/repo/.git/HEAD"), Some(Change::Git));
        assert_eq!(c("/repo/.git/refs/heads/main"), Some(Change::Git));
        assert_eq!(c("/repo/sub/.git/HEAD"), None);
        assert_eq!(c("/elsewhere/a.ts"), None);
        assert_eq!(c("/repo"), None);
        assert_eq!(c("/repo/.git/info/exclude"), Some(Change::Rules));
        assert_eq!(c("/repo/.git/info/exclude.lock"), None);
        // A file named like an excluded folder still counts (it does not exist here, so it is not a folder).
        assert_eq!(
            c("/repo/scripts/build"),
            Some(Change::Path("scripts/build".into()))
        );
        assert_eq!(
            c("/repo/build/out.js"),
            Some(Change::Excluded("build/out.js".into()))
        );
        // External Git directories match with or without the verbatim prefix.
        let (dir, plain_head, verbatim_index, other) = if cfg!(windows) {
            (
                r"\\?\C:\x\.git\worktrees\wt",
                r"C:\x\.git\worktrees\wt\HEAD",
                r"\\?\C:\x\.git\worktrees\wt\index",
                r"C:\y\HEAD",
            )
        } else {
            // `plain` only strips the prefix text, so it can be tested with Unix paths.
            (
                r"\\?\/x/.git/worktrees/wt",
                "/x/.git/worktrees/wt/HEAD",
                r"\\?\/x/.git/worktrees/wt/index",
                "/y/HEAD",
            )
        };
        let dirs = [PathBuf::from(dir)];
        assert_eq!(
            classify_external(&dirs, Path::new(plain_head)),
            Some(Change::Git)
        );
        assert_eq!(
            classify_external(&dirs, Path::new(verbatim_index)),
            Some(Change::Git)
        );
        assert_eq!(classify_external(&dirs, Path::new(other)), None);
        // A moved or removed folder counts when it holds a tracked hidden file.
        let tracked: std::collections::HashSet<String> = ["vendor/pkg/a.txt".to_string()].into();
        assert!(holds_tracked(&tracked, "vendor/pkg/a.txt", false));
        assert!(holds_tracked(&tracked, "vendor/pkg", true));
        assert!(!holds_tracked(&tracked, "vendor/pkg", false));
        assert!(!holds_tracked(&tracked, "vendor/pk", true));
        let verbatim = Path::new(r"\\?\C:\repo");
        assert_eq!(plain(verbatim), Some(PathBuf::from(r"C:\repo")));
        assert_eq!(plain(root), None);
    }

    #[test]
    fn excluded_names_skip_folders_but_not_files() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        std::fs::create_dir(root.join("target")).unwrap();
        std::fs::write(root.join("build"), "#!/bin/sh").unwrap();
        assert_eq!(classify(&root, &root.join("target")), None);
        assert_eq!(
            classify(&root, &root.join("build")),
            Some(Change::Path("build".into()))
        );
    }

    #[test]
    fn linked_worktrees_watch_their_git_directories() {
        let dir = tempfile::tempdir().unwrap();
        let base = dir.path().canonicalize().unwrap();
        let common = base.join("main/.git");
        let own = common.join("worktrees/wt");
        std::fs::create_dir_all(&own).unwrap();
        std::fs::write(own.join("commondir"), "../..\n").unwrap();
        let root = base.join("wt");
        std::fs::create_dir(&root).unwrap();
        std::fs::write(root.join(".git"), format!("gitdir: {}\n", own.display())).unwrap();
        let dirs = external_git_dirs(&root);
        assert_eq!(dirs, vec![own.clone(), common.clone()]);
        assert_eq!(
            classify_external(&dirs, &own.join("HEAD")),
            Some(Change::Git)
        );
        assert_eq!(
            classify_external(&dirs, &own.join("index")),
            Some(Change::Git)
        );
        assert_eq!(
            classify_external(&dirs, &common.join("refs/heads/main")),
            Some(Change::Git)
        );
        assert_eq!(
            classify_external(&dirs, &common.join("info/exclude")),
            Some(Change::Rules)
        );
        assert_eq!(
            classify_external(&dirs, &common.join("objects/ab/cd")),
            None
        );
        assert_eq!(classify_external(&dirs, &base.join("elsewhere")), None);
        // An ordinary repository has nothing outside its root.
        assert!(external_git_dirs(&base.join("main")).is_empty());
        // A folder opened inside a repository watches the repository's Git directory.
        std::fs::create_dir(base.join("main/src")).unwrap();
        assert_eq!(
            external_git_dirs(&base.join("main/src")),
            vec![common.clone()]
        );
        std::fs::create_dir(root.join("sub")).unwrap();
        assert_eq!(
            external_git_dirs(&root.join("sub")),
            vec![own.clone(), common.clone()]
        );
    }
}
