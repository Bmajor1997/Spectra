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
        crate::timeline::risks(app, repo, "risk-found", &c.opened, c.opened_more);
        crate::timeline::risks(app, repo, "risk-resolved", &c.closed, c.closed_more);
    }
}

pub fn forget(repo: &str) {
    if let Some(s) = STORE.lock().ok().as_ref().and_then(|s| s.as_ref()) {
        s.forget(repo);
    }
}

/// How a scanner's report counts: `None`, not at all (it was stopped, or failed without a finding); `Some(true)`, for
/// what it names and no more. Scanners end with 1 when they found something, and with more when they could not go on.
pub fn partial(exit: Option<i32>, failed: bool, findings: &[Diagnostic]) -> Option<bool> {
    let partial = failed || exit? > 1 || exit? < 0;
    ((exit? == 0 && !failed) || findings.iter().any(|d| d.security)).then_some(partial)
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Known {
    scans: Vec<Scan>,
    /// The saved findings could not be read: there may be more than `scans` has.
    error: Option<String>,
}

#[tauri::command]
pub fn findings_read(
    state: tauri::State<'_, AppState>,
    repo_id: RepoId,
) -> Result<Known, CommandError> {
    crate::root_of(&state, &repo_id)?;
    let store = STORE.lock().map_err(|_| CommandError::Internal)?;
    let (scans, error) = match store.as_ref() {
        Some(s) => s.known(repo_id.key()),
        None => (vec![], Some("The findings are not open yet".into())),
    };
    Ok(Known { scans, error })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_report_counts_for_what_its_scanner_got_to() {
        let found = [Diagnostic {
            path: "a.py".into(),
            line: None,
            column: None,
            severity: spectra_core::diagnostics::Severity::Error,
            message: "m".into(),
            code: None,
            security: true,
            risk: None,
        }];
        assert_eq!(partial(Some(0), false, &[]), Some(false));
        assert_eq!(partial(Some(1), false, &found), Some(false));
        // It ended before it was through: nothing it does not name is gone.
        assert_eq!(partial(Some(2), false, &found), Some(true));
        assert_eq!(partial(Some(0), true, &found), Some(true));
        // Without a finding that is no result at all, nor is a scan that was stopped.
        assert_eq!(partial(Some(0), true, &[]), None);
        assert_eq!(partial(Some(1), false, &[]), None);
        assert_eq!(partial(None, false, &found), None);
    }
}
