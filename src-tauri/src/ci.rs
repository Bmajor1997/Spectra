//! CI failures for the commit at HEAD, linked to source (spectra-core `ci`).
//! Reads GitHub through the authenticated `gh` CLI, after Guardian's
//! approval for reading CI runs. Nothing is written to GitHub.
use std::collections::HashSet;
use std::path::Path;

use serde::{Deserialize, Serialize};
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
    location: Option<Diagnostic>,
    located: usize,
    /// Annotations that name no tracked file (such as ".github").
    unplaced: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CiReport {
    can_poll: bool,
    local_sha: String,
    branch: String,
    pull: Option<Pull>,
    /// Other open pull requests to choose from; empty when they could not be read.
    pulls: Vec<Pull>,
    workflows: Vec<Workflow>,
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

#[derive(Deserialize, Serialize)]
struct Pull {
    number: u64,
    branch: String,
    sha: String,
}

#[derive(Deserialize, Serialize)]
struct Workflow {
    id: u64,
    name: String,
    check_suite_id: u64,
    head_sha: String,
    run_number: u64,
    status: String,
    conclusion: Option<String>,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Query {
    pr: Option<u64>,
    run: Option<u64>,
    polling: bool,
}

/// The renderer selects a numeric run, never an arbitrary commit or API path.
fn target_commit(
    local: &str,
    pull: Option<&Pull>,
    workflows: &[Workflow],
    run: Option<u64>,
) -> Result<(String, Option<u64>), String> {
    let (sha, suite) = if let Some(id) = run {
        let workflow = workflows
            .iter()
            .find(|w| w.id == id)
            .ok_or("Run no longer in recent runs")?;
        (workflow.head_sha.as_str(), Some(workflow.check_suite_id))
    } else {
        (pull.map_or(local, |p| p.sha.as_str()), None)
    };
    if sha.len() != 40 || !sha.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("Invalid GitHub commit".into());
    }
    Ok((sha.to_owned(), suite))
}

fn report(app: &AppHandle, root: &Path, query: Option<Query>) -> Result<CiReport, String> {
    let review = query.is_some();
    let query = query.unwrap_or_default();
    let git = |args: &[&str]| execute(root, "git", args);
    let repo = repo_of(&origin(root, false)?)?;
    let sha = git(&["rev-parse", "--verify", "HEAD"])?.trim().to_owned();
    if sha.len() != 40 || !sha.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("No commit at HEAD".into());
    }
    // The same approval as reading CI runs in Source Control, asked from Problems.
    let argument = format!("{repo} @ {}", &sha[..12]);
    let mut ask = crate::guardian::describe("checks", &argument);
    ask.initiator = if review {
        "Checks & Workflows"
    } else {
        "You, from Problems"
    }
    .into();
    ask.action = format!("read the CI results for commit {} on GitHub", &sha[..12]);
    if review {
        let target = match (query.pr, query.run) {
            (_, Some(id)) => format!("workflow run {id}"),
            (Some(id), _) => format!("pull request #{id}"),
            _ => format!(
                "the current branch at {} or its pull request head",
                &sha[..12]
            ),
        };
        ask.action = format!("read recent workflows, PR and CI results for {target} in {repo}");
    }
    ask.summary = format!("Spectra is requesting permission to {}.", ask.action);
    ask.approve = format!("Spectra will {} once.", ask.action);
    ask.why = "Requests to GitHub go through Guardian so each one is deliberate and recorded. Nothing is written to GitHub.".into();
    if query.polling {
        crate::guardian::poll_checks(app, root, &argument, ask)?;
    } else {
        crate::guardian::authorize_ask(app, root, "checks", &argument, ask)?;
    }
    let gh = |path: &str| {
        execute(
            root,
            "gh",
            &["api", "-H", "Accept: application/vnd.github+json", path],
        )
    };
    let local_sha = sha;
    let branch = git(&["branch", "--show-current"])?.trim().to_string();
    let api = |path: &str, fields: &[&str], filter: &str| {
        let mut args = vec!["api", "--method", "GET", path, "--jq", filter];
        args.extend_from_slice(fields);
        execute(root, "gh", &args)
    };
    let mut pull: Option<Pull> = None;
    let mut pulls: Vec<Pull> = Vec::new();
    let mut workflows: Vec<Workflow> = Vec::new();
    if review {
        let fields = "{number,branch:.head.ref,sha:.head.sha}";
        let json = if let Some(n) = query.pr {
            api(
                &format!("repos/{repo}/pulls/{n}"),
                &[],
                &format!("[{fields}]"),
            )?
        } else if !branch.is_empty() {
            let owner = repo.split('/').next().ok_or("Missing owner")?;
            api(
                &format!("repos/{repo}/pulls"),
                &["-f", &format!("head={owner}:{branch}"), "-f", "state=open"],
                &format!("[.[] | {fields}]"),
            )?
        } else {
            "[]".into()
        };
        let mut matches: Vec<Pull> =
            serde_json::from_str(&json).map_err(|_| "Invalid GitHub pull request response")?;
        if matches.len() == 1 {
            pull = matches.pop();
        }
        pulls = api(
            &format!("repos/{repo}/pulls"),
            &["-f", "state=open", "-f", "per_page=30"],
            &format!("[.[] | {fields}]"),
        )
        .ok()
        .and_then(|json| serde_json::from_str(&json).ok())
        .unwrap_or_default();
        let target = pull.as_ref().map_or(&branch, |p| &p.branch);
        let filter = if target.is_empty() {
            format!("head_sha={local_sha}")
        } else {
            format!("branch={target}")
        };
        let runs = api(
            &format!("repos/{repo}/actions/runs"),
            &["-f", &filter, "-f", "per_page=20"],
            "[.workflow_runs[] | {id,name,check_suite_id,head_sha,run_number,status,conclusion}]",
        )?;
        workflows = serde_json::from_str(&runs).map_err(|_| "Invalid GitHub workflows response")?;
    }
    let (sha, selected_suite) = target_commit(&local_sha, pull.as_ref(), &workflows, query.run)?;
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
    if let Some(suite) = selected_suite {
        checks.entries.retain(|j| j.suite == Some(suite));
        checks.failed.retain(|j| j.suite == Some(suite));
        checks.total = checks.entries.len();
        checks.pending = checks
            .entries
            .iter()
            .filter(|j| j.status != "completed")
            .count();
        checks.passed = checks
            .entries
            .iter()
            .filter(|j| j.conclusion == "success")
            .count();
        checks.other = checks
            .total
            .saturating_sub(checks.pending + checks.passed + checks.failed.len());
    } else {
        ci::add_statuses(
            &mut checks,
            &gh(&format!("repos/{repo}/commits/{sha}/status?per_page=100"))?,
        )?;
    }
    // A workflow can be waiting for a runner before GitHub publishes check runs.
    checks.incomplete |= workflows.iter().any(|w| {
        w.head_sha == sha
            && (selected_suite.is_none() || selected_suite == Some(w.check_suite_id))
            && w.status != "completed"
            && !checks
                .entries
                .iter()
                .any(|j| j.suite == Some(w.check_suite_id) && j.status != "completed")
    });
    let tracked: HashSet<String> = git(&["ls-files", "-z"])?
        .split('\0')
        .filter(|p| !p.is_empty())
        .map(str::to_owned)
        .collect();
    let changed_since = !git(&["status", "--porcelain", "--untracked-files=no"])?
        .trim()
        .is_empty();
    let map = |p: &str| {
        if sha == local_sha {
            ci::ci_path(p, &tracked)
        } else {
            None
        }
    };
    let skipped = checks.failed.len().saturating_sub(ci::MAX_JOBS);
    let mut diagnostics: Vec<Diagnostic> = Vec::new();
    let mut jobs = Vec::new();
    for job in checks.failed.iter().take(ci::MAX_JOBS) {
        if job.id < 0 {
            jobs.push(FailedJob {
                job: job.clone(),
                step: (!job.reason.is_empty()).then(|| job.reason.clone()),
                tail: Vec::new(),
                log_unavailable: Some("Commit statuses have no GitHub Actions log.".into()),
                location: None,
                located: 0,
                unplaced: 0,
            });
            continue;
        }
        let (mut found, unplaced) = match gh(&format!(
            "repos/{repo}/check-runs/{}/annotations?per_page=100",
            job.id
        )) {
            Ok(a) => {
                checks.incomplete |= serde_json::from_str::<Vec<serde_json::Value>>(&a)
                    .map_or(true, |v| v.len() >= 100);
                ci::annotations(&a, &job.name, &map)
            }
            Err(_) => {
                checks.incomplete = true;
                (Vec::new(), 0)
            }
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
        checks.incomplete |= job.actions && log_unavailable.is_some();
        checks.incomplete |=
            found.len() + diagnostics.len() >= spectra_core::diagnostics::MAX_DIAGNOSTICS;
        let location = found.iter().find(|d| d.line.is_some()).cloned();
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
            location,
            located,
            unplaced,
        });
    }
    checks.failed.clear();
    if git(&["rev-parse", "--verify", "HEAD"])?.trim() != local_sha
        || git(&["branch", "--show-current"])?.trim() != branch
    {
        return Err("Checkout changed. Refresh again.".into());
    }
    Ok(CiReport {
        can_poll: crate::guardian::checks_granted(app, root, &argument),
        local_sha,
        branch,
        pull,
        pulls,
        workflows,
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
    query: Option<Query>,
) -> Result<CiReport, CommandError> {
    let root = root_of(&state, &repo_id)?;
    tauri::async_runtime::spawn_blocking(move || report(&app, &root, query))
        .await
        .map_err(|_| CommandError::Internal)?
        .map_err(CommandError::Source)
}

/// Only a numeric Actions job in this repository can be opened.
#[tauri::command]
pub async fn ci_open_job(
    app: AppHandle,
    state: State<'_, AppState>,
    repo_id: RepoId,
    job: u64,
) -> Result<(), CommandError> {
    let root = root_of(&state, &repo_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let repo = repo_of(&origin(&root, false)?)?;
        crate::guardian::authorize(&app, &root, "checks", &format!("{repo} job {job}"))?;
        execute(
            &root,
            "gh",
            &[
                "run",
                "view",
                "-R",
                &repo,
                "--job",
                &job.to_string(),
                "--web",
            ],
        )
        .map(|_| ())
    })
    .await
    .map_err(|_| CommandError::Internal)?
    .map_err(CommandError::Source)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recent_run_then_pr_then_local_head_selects_the_checked_commit() {
        let local = "a".repeat(40);
        let pull = Pull {
            number: 1,
            branch: "topic".into(),
            sha: "b".repeat(40),
        };
        let workflows = [Workflow {
            id: 42,
            name: "Tests".into(),
            check_suite_id: 98,
            head_sha: "c".repeat(40),
            run_number: 7,
            status: "queued".into(),
            conclusion: None,
        }];
        assert_eq!(
            target_commit(&local, None, &workflows, None).unwrap(),
            (local.clone(), None)
        );
        assert_eq!(
            target_commit(&local, Some(&pull), &workflows, None).unwrap(),
            (pull.sha.clone(), None)
        );
        assert_eq!(
            target_commit(&local, Some(&pull), &workflows, Some(42)).unwrap(),
            ("c".repeat(40), Some(98))
        );
        assert!(target_commit(&local, Some(&pull), &workflows, Some(41)).is_err());
        assert!(target_commit("../invalid", None, &[], None).is_err());
    }
}
