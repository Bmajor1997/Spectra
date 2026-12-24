//! Open security findings on disk (see spectra-core `findings`): kept when a scan ends, read when a repository opens.
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Mutex;

use spectra_core::diagnostics::Diagnostic;
use spectra_core::findings::{Ended, Findings, Scan};
use tauri::AppHandle;

use crate::registry::RepoId;
use crate::{AppState, CommandError};

static STORE: Mutex<Option<Findings>> = Mutex::new(None);
/// By repository and command, the run whose result is kept.
static KEPT: Mutex<BTreeMap<(String, String), u64>> = Mutex::new(BTreeMap::new());

pub fn init(local_data: PathBuf) {
    if let Ok(mut s) = STORE.lock() {
        *s = Some(Findings::new(local_data.join("findings")));
    }
}

/// A check ended. If it was a scan, its result is kept, and what it opened and closed goes to the timeline too.
/// `scan.tool` is empty when it gave no report: a command that is known as a scan failed then.
pub fn check_ended(
    app: &AppHandle,
    repo: &str,
    run: u64,
    exit: Option<i32>,
    failed: bool,
    mut scan: Ended,
) {
    let Some(partial) = partial(exit, failed, scan.findings) else {
        return;
    };
    scan.incomplete |= partial || scan.tool.is_empty();
    // What it found is on the map either way; unsaved, it is only not there after a restart.
    let change = STORE.lock().ok().and_then(|s| {
        let store = s.as_ref()?;
        let tool = match scan.tool {
            "" => store.tool(repo, scan.command)?,
            t => t.to_owned(),
        };
        let mut kept = KEPT.lock().ok()?;
        if !newest(&mut kept, repo, scan.command, run) {
            return None;
        }
        store
            .record(
                repo,
                &Ended {
                    tool: &tool,
                    ..scan
                },
            )
            .ok()
    });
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

/// Whether no later run of the same command was kept: an earlier one that took longer says how things were before.
fn newest(kept: &mut BTreeMap<(String, String), u64>, repo: &str, command: &str, run: u64) -> bool {
    let last = kept
        .entry((repo.to_owned(), command.to_owned()))
        .or_default();
    let newest = run >= *last;
    *last = run.max(*last);
    newest
}

/// How a scanner's report counts: `None`, not at all (it was stopped); `Some(true)`, for what it names and no more. A
/// failure without a finding is kept too: after it, an earlier clean scan is not the last word. Scanners end with 1
/// when they found something, and with more when they could not go on.
pub fn partial(exit: Option<i32>, failed: bool, findings: &[Diagnostic]) -> Option<bool> {
    let found = findings.iter().any(|d| d.security);
    Some(match exit? {
        0 => failed,
        1 => failed || !found,
        _ => true,
    })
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
        // A failure, or a finding that it could not place, is not a clean scan.
        assert_eq!(partial(Some(0), true, &[]), Some(true));
        assert_eq!(partial(Some(1), false, &[]), Some(true));
        // One that was stopped is none.
        assert_eq!(partial(None, false, &found), None);
    }

    #[test]
    fn an_earlier_run_that_took_longer_is_not_kept() {
        let mut kept = BTreeMap::new();
        assert!(newest(&mut kept, "r", "scan", 1));
        assert!(newest(&mut kept, "r", "scan", 3));
        assert!(!newest(&mut kept, "r", "scan", 2));
        assert!(newest(&mut kept, "r", "other", 2));
    }
}
