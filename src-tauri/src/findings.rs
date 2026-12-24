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
pub fn check_ended(app: &AppHandle, repo: &str, run: u64, outcome: &Outcome, mut scan: Ended) {
    let Some(partial) = partial(outcome, scan.tool, scan.findings) else {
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

/// How a check came to its end.
pub struct Outcome {
    /// Someone stopped it.
    pub stopped: bool,
    /// `None` when it ran out of time or was killed.
    pub exit: Option<i32>,
    /// What its report says (`scanners::Report`).
    pub success: Option<bool>,
}

/// How a scanner's report counts: `None`, not at all (someone stopped it); `Some(true)`, for what it names and no more.
/// A failure without a finding is kept too: after it, an earlier clean scan is not the last word. A report that says
/// that its scanner got through is believed. Without that, scanners end with 1 when they found something, and with
/// more when they could not go on; Brakeman has 3 for "found".
pub fn partial(o: &Outcome, tool: &str, findings: &[Diagnostic]) -> Option<bool> {
    if o.stopped {
        return None;
    }
    let found = findings.iter().any(|d| d.security);
    Some(match (o.exit, o.success) {
        (None, _) | (_, Some(false)) => true,
        (_, Some(true)) | (Some(0), None) => false,
        (Some(1), None) => !found,
        (Some(3), None) if tool == "Brakeman" => !found,
        _ => true,
    })
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Known {
    scans: Vec<Scan>,
    /// The saved findings could not be read: there may be more than `scans` has.
    error: Option<String>,
    /// Findings were lost with a damaged file: said until `findings_accept_loss`.
    lost: bool,
}

#[tauri::command]
pub fn findings_read(
    state: tauri::State<'_, AppState>,
    repo_id: RepoId,
) -> Result<Known, CommandError> {
    crate::root_of(&state, &repo_id)?;
    let store = STORE.lock().map_err(|_| CommandError::Internal)?;
    let ((scans, error), lost) = match store.as_ref() {
        Some(s) => (s.known(repo_id.key()), s.lost(repo_id.key())),
        None => (
            (vec![], Some("The findings are not open yet".into())),
            false,
        ),
    };
    Ok(Known { scans, error, lost })
}

/// The person says that the scans whose findings were lost have been run again.
#[tauri::command]
pub fn findings_accept_loss(
    state: tauri::State<'_, AppState>,
    repo_id: RepoId,
) -> Result<(), CommandError> {
    crate::root_of(&state, &repo_id)?;
    let store = STORE.lock().map_err(|_| CommandError::Internal)?;
    match store.as_ref() {
        Some(s) => s.accept_loss(repo_id.key()).map_err(CommandError::Source),
        None => Ok(()),
    }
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
            advice: None,
        }];
        let ended = |exit, success, findings: &[Diagnostic]| {
            let o = Outcome {
                stopped: false,
                exit,
                success,
            };
            partial(&o, "Test", findings)
        };
        assert_eq!(ended(Some(0), None, &[]), Some(false));
        assert_eq!(ended(Some(1), None, &found), Some(false));
        // It ended before it was through: nothing it does not name is gone.
        assert_eq!(ended(Some(2), None, &found), Some(true));
        assert_eq!(ended(Some(0), Some(false), &found), Some(true));
        // It says that it was through, whatever its exit code means.
        assert_eq!(ended(Some(3), Some(true), &found), Some(false));
        // A failure, or a finding that it could not place, is not a clean scan.
        assert_eq!(ended(Some(0), Some(false), &[]), Some(true));
        assert_eq!(ended(Some(1), None, &[]), Some(true));
        // Nor is one that ran out of time or was killed.
        assert_eq!(ended(None, None, &[]), Some(true));
        assert_eq!(ended(None, Some(true), &found), Some(true));
        let brakeman = Outcome {
            stopped: false,
            exit: Some(3),
            success: None,
        };
        assert_eq!(partial(&brakeman, "Brakeman", &found), Some(false));
        // One that someone stopped is none.
        let stopped = Outcome {
            stopped: true,
            exit: None,
            success: None,
        };
        assert_eq!(partial(&stopped, "Test", &found), None);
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
