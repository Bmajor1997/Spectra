//! Filesystem watcher for the open repository.
//!
//! The webview cannot choose what is watched: it names a repository it opened,
//! and the root comes from the registry. Changes are reported as
//! repository-relative paths after a short quiet period, so the webview can
//! rescan once per burst. Excluded folders (dependencies, build output) and
//! Git internals other than HEAD, the index and refs are ignored.
use crate::{registry::RepoId, root_of, AppState, CommandError};
use notify::{EventKind, RecursiveMode, Watcher};
use serde::Serialize;
use spectra_core::rules::is_default_excluded_dir;
use std::collections::BTreeSet;
use std::path::{Component, Path, PathBuf};
use std::sync::{mpsc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, State};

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
}

/// What a raw event path means for the scene, if anything.
#[derive(Debug, PartialEq)]
pub enum Change {
    Path(String),
    Git,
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
        let rest = parts.get(1).map(String::as_str);
        let lock = parts.last().is_some_and(|p| p.ends_with(".lock"));
        return (!lock && matches!(rest, Some("HEAD" | "index" | "refs" | "packed-refs")))
            .then_some(Change::Git);
    }
    if parts
        .iter()
        .any(|p| is_default_excluded_dir(p) || p == ".git")
    {
        return None;
    }
    Some(Change::Path(parts.join("/")))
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
    };
    let _ = app.emit("repository-changed", event);
}

fn run(
    app: AppHandle,
    repo: RepoId,
    root: PathBuf,
    rx: mpsc::Receiver<notify::Result<notify::Event>>,
) {
    let mut paths = BTreeSet::new();
    let mut git = false;
    // Ignored files (logs, caches, build output) are not indexed: no rescan.
    let mut ignores = spectra_core::ignored::IgnoreCache::new(&root);
    let mut first: Option<Instant> = None;
    loop {
        let wait = first.map(|t| QUIET.min(MAX_WAIT.saturating_sub(t.elapsed())));
        let next = match wait {
            None => rx.recv().map_err(|_| mpsc::RecvTimeoutError::Disconnected),
            Some(w) => rx.recv_timeout(w),
        };
        match next {
            Ok(Ok(event)) => {
                if matches!(event.kind, EventKind::Access(_)) {
                    continue;
                }
                for path in &event.paths {
                    match classify(&root, path) {
                        Some(Change::Path(p)) => {
                            let name = p.rsplit('/').next().unwrap_or(&p);
                            if name == ".gitignore" || name == ".ignore" {
                                ignores.reset();
                                paths.insert(p);
                            } else if !ignores.ignored(&p) {
                                paths.insert(p);
                            }
                        }
                        Some(Change::Git) => git = true,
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
    let Some(repo_id) = repo_id else {
        *current = None;
        return Ok(true);
    };
    if current.as_ref().is_some_and(|(id, _)| *id == repo_id) {
        return Ok(true);
    }
    // Dropping the old watcher ends its reporting thread.
    *current = None;
    let root = root_of(&state, &repo_id)?;
    let (tx, rx) = mpsc::channel();
    let Ok(mut watcher) = notify::recommended_watcher(tx) else {
        return Ok(false);
    };
    if watcher.watch(&root, RecursiveMode::Recursive).is_err() {
        return Ok(false);
    }
    let (thread_app, thread_repo) = (app.clone(), repo_id.clone());
    std::thread::Builder::new()
        .name("spectra-watch".into())
        .spawn(move || run(thread_app, thread_repo, root, rx))
        .map_err(|_| CommandError::Internal)?;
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
        assert_eq!(c("/repo/node_modules/x/index.js"), None);
        assert_eq!(c("/repo/pkg/target/debug/a"), None);
        assert_eq!(c("/repo/.git/objects/ab/cd"), None);
        assert_eq!(c("/repo/.git/index.lock"), None);
        assert_eq!(c("/repo/.git/index"), Some(Change::Git));
        assert_eq!(c("/repo/.git/HEAD"), Some(Change::Git));
        assert_eq!(c("/repo/.git/refs/heads/main"), Some(Change::Git));
        assert_eq!(c("/repo/sub/.git/HEAD"), None);
        assert_eq!(c("/elsewhere/a.ts"), None);
        assert_eq!(c("/repo"), None);
        let verbatim = Path::new(r"\\?\C:\repo");
        assert_eq!(plain(verbatim), Some(PathBuf::from(r"C:\repo")));
        assert_eq!(plain(root), None);
    }
}
