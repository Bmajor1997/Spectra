//! Open security findings on disk (see spectra-core `findings`): kept when a scan ends, read when a repository opens.
use std::path::PathBuf;
use std::sync::Mutex;

use spectra_core::diagnostics::Diagnostic;
use spectra_core::findings::{Ended, Findings, Scan};
use tauri::AppHandle;

use crate::registry::RepoId;
use crate::{AppState, CommandError};

static STORE: Mutex<Option<Findings>> = Mutex::new(None);

pub fn init(local_data: PathBuf) {
    if let Ok(mut s) = STORE.lock() {
        *s = Some(Findings::new(local_data.join("findings")));
    }
}

/// A scan ran to its end: what it opened and closed goes to the timeline too.
pub fn ended(app: &AppHandle, repo: &str, scan: &Ended) {
    // What it found is on the map either way; unsaved, it is only not there after a restart.
    let change = STORE
        .lock()
        .ok()
        .and_then(|s| s.as_ref()?.record(repo, scan).ok());
    if let Some(c) = change {
        crate::timeline::risks(app, repo, "risk-found", &c.opened);
        crate::timeline::risks(app, repo, "risk-resolved", &c.closed);
    }
}

pub fn forget(repo: &str) {
    if let Some(s) = STORE.lock().ok().as_ref().and_then(|s| s.as_ref()) {
        s.forget(repo);
    }
}

/// Whether a scanner's report says anything about what it does not name: one that failed without a finding does not.
pub fn conclusive(exit: Option<i32>, findings: &[Diagnostic]) -> bool {
    exit.is_some_and(|code| code == 0 || findings.iter().any(|d| d.security))
}

#[tauri::command]
pub fn findings_read(
    state: tauri::State<'_, AppState>,
    repo_id: RepoId,
) -> Result<Vec<Scan>, CommandError> {
    crate::root_of(&state, &repo_id)?;
    let store = STORE.lock().map_err(|_| CommandError::Internal)?;
    match store.as_ref() {
        Some(s) => s.read(repo_id.key()).map_err(CommandError::Source),
        None => Ok(vec![]),
    }
}
