//! CI failures for the commit at HEAD, linked to source (spectra-core `ci`).
//! Reads GitHub through the authenticated `gh` CLI, after Guardian's
//! approval for reading CI runs. Nothing is written to GitHub.
use std::collections::HashSet;
use std::path::Path;

use serde::Serialize;
use spectra_core::ci::{self, Checks, Job};
use spectra_core::diagnostics::Diagnostic;
use tauri::{AppHandle, State};

use crate::interop::{execute, origin};
use crate::{root_of, AppState, CommandError, RepoId};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FailedJob {
    #[serde(flatten)]
    job: Job,
    /// The step that was running when the job reported its first error.
    step: Option<String>,
    /// The end of the job's log, up to that error.
    tail: Vec<String>,
    /// Why the log could not be read, if it could not.
    log_unavailable: Option<String>,
    /// Findings placed in this checkout.
    located: usize,
    /// Annotations that name no tracked file (such as ".github").
    unplaced: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CiReport {
    repo: String,
    sha: String,
    /// Whether tracked files differ from HEAD, so lines may have moved.
    changed_since: bool,
    #[serde(flatten)]
    checks: Checks,
    jobs: Vec<FailedJob>,
    /// Failed jobs past [`ci::MAX_JOBS`], not read.
    skipped: usize,
    diagnostics: Vec<Diagnostic>,
}

fn repo_of(url: &str) -> Result<String, String> {
    Ok(url
        .strip_prefix("https://github.com/")
        .or_else(|| url.strip_prefix("git@github.com:"))
        .ok_or("Require a plain GitHub origin")?
        .trim_end_matches(".git")
        .to_owned())
}

fn report(app: &AppHandle, root: &Path) -> Result<CiReport, String> {
    let git = |args: &[&str]| execute(root, "git", args);
    let repo = repo_of(&origin(root, false)?)?;
    let sha = git(&["rev-parse", "--verify", "HEAD"])?.trim().to_owned();
    if sha.len() != 40 || !sha.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("No commit at HEAD".into());
    }
    // The same approval as reading CI runs in Source Control, asked from Problems.
    let argument = format!("{repo} @ {}", &sha[..12]);
    let mut ask = crate::guardian::describe("checks", &argument);
    ask.initiator = "You, from Problems".into();
    ask.action = format!("read the CI results for commit {} on GitHub", &sha[..12]);
    ask.summary = format!("Spectra is requesting permission to {}.", ask.action);
    ask.approve = format!("Spectra will {} once.", ask.action);
    ask.why = "Requests to GitHub go through Guardian so each one is deliberate and recorded. Nothing is written to GitHub.".into();
    crate::guardian::authorize_ask(app, root, "checks", &argument, ask)?;
    let gh = |path: &str| {
        execute(
            root,
            "gh",
            &["api", "-H", "Accept: application/vnd.github+json", path],
        )
    };
    let answer = gh(&format!(
        "repos/{repo}/commits/{sha}/check-runs?per_page=100"
    ))
    .map_err(|e| {
        if e.contains("422") || e.contains("No commit found") {
            format!("GitHub does not have commit {}. Push it first.", &sha[..12])
        } else {
            e
        }
    })?;
    let mut checks = ci::checks(&answer)?;
    let tracked: HashSet<String> = git(&["ls-files", "-z"])?
        .split('\0')
        .filter(|p| !p.is_empty())
        .map(str::to_owned)
        .collect();
    let changed_since = !git(&["status", "--porcelain", "--untracked-files=no"])?
        .trim()
        .is_empty();
    let map = |p: &str| ci::ci_path(p, &tracked);
    let skipped = checks.failed.len().saturating_sub(ci::MAX_JOBS);
    let mut diagnostics: Vec<Diagnostic> = Vec::new();
    let mut jobs = Vec::new();
    for job in checks.failed.iter().take(ci::MAX_JOBS) {
        let (mut found, unplaced) = match gh(&format!(
            "repos/{repo}/check-runs/{}/annotations?per_page=100",
            job.id
        )) {
            Ok(a) => ci::annotations(&a, &job.name, &map),
            Err(_) => (Vec::new(), 0),
        };
        let (mut step, mut tail, mut log_unavailable) = (None, Vec::new(), None);
        if job.actions {
            match gh(&format!("repos/{repo}/actions/jobs/{}/logs", job.id)) {
                Ok(log) => {
                    let log = ci::clean_log(&log);
                    (step, tail) = ci::failure_of(&log);
                    for d in ci::log_errors(&log, &job.name, &map) {
                        // An annotation usually repeats a log line; keep one.
                        if !found.iter().any(|f| f.path == d.path && f.line == d.line) {
                            found.push(d);
                        }
                    }
                }
                Err(e) => log_unavailable = Some(e),
            }
        } else {
            log_unavailable =
                Some("Not a GitHub Actions job; its log is with the service that ran it.".into());
        }
        let located = found.len();
        for d in found {
            if diagnostics.len() < spectra_core::diagnostics::MAX_DIAGNOSTICS
                && !diagnostics.contains(&d)
            {
                diagnostics.push(d);
            }
        }
        jobs.push(FailedJob {
            job: job.clone(),
            step,
            tail,
            log_unavailable,
            located,
            unplaced,
        });
    }
    checks.failed.clear();
    Ok(CiReport {
        repo,
        sha,
        changed_since,
        checks,
        jobs,
        skipped,
        diagnostics,
    })
}

/// GitHub CI results for the commit at HEAD, with failures placed in the repository.
#[tauri::command]
pub async fn ci_failures(
    app: AppHandle,
    state: State<'_, AppState>,
    repo_id: RepoId,
) -> Result<CiReport, CommandError> {
    let root = root_of(&state, &repo_id)?;
    tauri::async_runtime::spawn_blocking(move || report(&app, &root))
        .await
        .map_err(|_| CommandError::Internal)?
        .map_err(CommandError::Source)
}
