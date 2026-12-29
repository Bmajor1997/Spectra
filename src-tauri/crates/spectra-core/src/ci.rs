//! CI failures linked to source (master brief §28, "CI/CD failures").
//!
//! For one commit, GitHub's check runs say which jobs failed. Two sources
//! place a failure in the repository:
//!
//! * the check run's **annotations**: file and line as GitHub recorded them
//!   (from `::error file=…` workflow commands and problem matchers);
//! * the job **log** (GitHub Actions jobs only), read with Spectra's own
//!   problem matchers. Only errors are taken from a log, because a log also
//!   holds every warning the build printed.
//!
//! CI reports paths as the runner saw them: absolute under the runner's
//! workspace, relative to the step's working directory (often a
//! subfolder), or with Windows separators. [`ci_path`] maps each onto the
//! local checkout and keeps it only if that file is tracked there; a
//! relative path that is the unique tail of one tracked file is accepted.
//! Anything else is not shown as a location.
//!
//! Logs are untrusted text. GitHub masks registered secrets, but a line
//! that still looks like a credential is withheld here.
use std::collections::HashSet;

use serde::Serialize;
use serde_json::Value;

use crate::diagnostics::{parse_output, Diagnostic, Severity, MAX_DIAGNOSTICS};

/// Most failed jobs read for one commit.
pub const MAX_JOBS: usize = 10;
/// Lines of a failed job's log kept as evidence.
pub const TAIL_LINES: usize = 60;
const LINE_CHARS: usize = 300;
const WITHHELD: &str = "[line withheld: it may contain a credential]";

/// Conclusions that count as a failure.
fn failed(conclusion: &str) -> bool {
    matches!(conclusion, "failure" | "timed_out" | "startup_failure")
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    /// Positive check-run IDs and negative commit-status IDs occupy separate namespaces.
    pub id: i64,
    pub name: String,
    pub conclusion: String,
    pub url: String,
    /// Whether GitHub Actions ran it (only those have logs to read).
    pub actions: bool,
    pub suite: Option<u64>,
    pub provider: String,
    pub status: String,
    pub started: String,
    pub finished: String,
    pub reason: String,
}

/// The commit's check runs in summary, and the failed ones.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Checks {
    pub total: usize,
    pub passed: usize,
    /// Queued or in progress.
    pub pending: usize,
    pub failed: Vec<Job>,
    pub entries: Vec<Job>,
    pub incomplete: bool,
    /// Cancelled, skipped, neutral or action required.
    pub other: usize,
}

/// Read `GET repos/{repo}/commits/{sha}/check-runs`.
pub fn checks(answer: &str) -> Result<Checks, String> {
    let v: Value = serde_json::from_str(answer).map_err(|_| "GitHub's answer was not JSON")?;
    let runs = v
        .get("check_runs")
        .and_then(Value::as_array)
        .ok_or("GitHub's answer had no check runs")?;
    let mut out = Checks {
        incomplete: v["total_count"]
            .as_u64()
            .is_some_and(|n| n > runs.len() as u64),
        ..Checks::default()
    };
    // A re-run leaves the earlier run in the list; the newest counts. A run is
    // the same job as another only with the same name, app and check suite (a
    // GitHub Actions workflow run): two workflows can each have a job "build".
    let mut seen = HashSet::new();
    let mut runs: Vec<&Value> = runs.iter().collect();
    runs.sort_by_key(|r| std::cmp::Reverse(r.get("id").and_then(Value::as_u64).unwrap_or(0)));

    for r in runs {
        let s = |k: &str| r.get(k).and_then(Value::as_str).unwrap_or("");
        let suite = r.pointer("/check_suite/id").and_then(Value::as_u64);
        let app = r.pointer("/app/slug").and_then(Value::as_str).unwrap_or("");
        if !seen.insert((s("name").to_owned(), app.to_owned(), suite)) {
            continue;
        }
        let Some(id) = r.get("id").and_then(Value::as_i64).filter(|id| *id > 0) else {
            out.incomplete = true;
            continue;
        };
        let job = Job {
            suite,
            provider: one_line(app),
            status: one_line(s("status")),
            started: one_line(s("started_at")),
            finished: one_line(s("completed_at")),
            reason: one_line(s("reason")),
            id,
            name: one_line(s("name")),
            conclusion: s("conclusion").to_owned(),
            url: if s("html_url").starts_with("https://github.com/") {
                s("html_url").to_owned()
            } else {
                String::new()
            },
            actions: r.pointer("/app/slug").and_then(Value::as_str) == Some("github-actions"),
        };
        out.entries.push(job.clone());
        out.total += 1;
        if s("status") != "completed" {
            out.pending += 1;
        } else if s("conclusion") == "success" {
            out.passed += 1;
        } else if failed(s("conclusion")) {
            out.failed.push(job);
        } else {
            out.other += 1;
        }
    }
    out.failed.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(out)
}

/// The combined status endpoint supplies the latest result per context. These
/// are independent of check runs, even when both use the same name or ID.
pub fn add_statuses(out: &mut Checks, answer: &str) -> Result<(), String> {
    let v: Value = serde_json::from_str(answer).map_err(|_| "Invalid commit status response")?;
    let statuses = v["statuses"].as_array().ok_or("Missing commit statuses")?;
    out.incomplete |= v["total_count"]
        .as_u64()
        .is_some_and(|n| n > statuses.len() as u64);
    for status in statuses {
        let text = |key: &str| status[key].as_str().unwrap_or("");
        let id = status["id"]
            .as_i64()
            .filter(|id| *id > 0)
            .ok_or("Invalid commit status ID")?;
        let state = text("state");
        let pending = state == "pending";
        let job = Job {
            id: -id,
            name: one_line(text("context")),
            provider: "Commit statuses".into(),
            actions: false,
            suite: None,
            status: if pending { "pending" } else { "completed" }.into(),
            conclusion: state.into(),
            started: one_line(text("created_at")),
            finished: if pending {
                String::new()
            } else {
                one_line(text("updated_at"))
            },
            reason: one_line(text("description")),
            url: if text("target_url").starts_with("https://github.com/") {
                text("target_url").to_owned()
            } else {
                String::new()
            },
        };
        out.total += 1;
        match state {
            "success" => out.passed += 1,
            "pending" => out.pending += 1,
            "failure" | "error" => out.failed.push(job.clone()),
            _ => out.other += 1,
        }
        out.entries.push(job);
    }
    Ok(())
}

fn one_line(s: &str) -> String {
    let line = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if crate::guardian::secret_like(&line) {
        return WITHHELD.to_owned();
    }
    let mut short: String = line.chars().take(LINE_CHARS).collect();
    if short.len() < line.len() {
        short.push('…');
    }
    short
}

/// Read `GET repos/{repo}/check-runs/{id}/annotations` for `job`. Returns the
/// placed findings and how many could not be placed in the checkout.
pub fn annotations(
    answer: &str,
    job: &str,
    map: &dyn Fn(&str) -> Option<String>,
) -> (Vec<Diagnostic>, usize) {
    let Ok(Value::Array(items)) = serde_json::from_str::<Value>(answer) else {
        return (Vec::new(), 0);
    };
    let mut out = Vec::new();
    let mut unplaced = 0;
    for a in &items {
        let s = |k: &str| a.get(k).and_then(Value::as_str).unwrap_or("");
        let severity = match s("annotation_level") {
            "failure" => Severity::Error,
            "warning" => Severity::Warning,
            _ => Severity::Note,
        };
        let line = |k: &str| {
            a.get(k)
                .and_then(Value::as_u64)
                .and_then(|n| u32::try_from(n).ok())
                .filter(|n| *n > 0)
        };
        // Job-level annotations name ".github", which is not a file.
        let Some(path) = map(s("path")) else {
            unplaced += 1;
            continue;
        };
        let title = s("title");
        let message = if title.is_empty() {
            s("message").to_owned()
        } else {
            format!("{title}: {}", s("message"))
        };
        let d = Diagnostic {
            path,
            line: line("start_line"),
            column: line("start_column"),
            severity,
            message: one_line(&message),
            code: Some(format!("CI: {job}")),
            security: false,
            risk: None,
            advice: None,
        };
        if !out.contains(&d) {
            out.push(d);
        }
    }
    (out, unplaced)
}

/// A job log without timestamps, colour codes and the byte-order mark.
pub fn clean_log(log: &str) -> String {
    let text = crate::diagnostics::strip_ansi(log.trim_start_matches('\u{feff}'));
    let mut out = String::with_capacity(text.len());
    for line in text.lines() {
        out.push_str(strip_timestamp(line));
        out.push('\n');
    }
    out
}

/// `2026-12-21T11:07:08.7455406Z text` → `text`.
fn strip_timestamp(line: &str) -> &str {
    let b = line.as_bytes();
    let stamp = b.len() > 20
        && b[4] == b'-'
        && b[7] == b'-'
        && b[10] == b'T'
        && b[..4].iter().all(u8::is_ascii_digit);
    if !stamp {
        return line;
    }
    match line.find("Z ") {
        Some(i) if i < 40 => &line[i + 2..],
        _ => line,
    }
}

/// What a cleaned log says about its failure: the step that was running
/// when the first error was reported, and the lines before it.
pub fn failure_of(log: &str) -> (Option<String>, Vec<String>) {
    let lines: Vec<&str> = log.lines().collect();
    let end = lines
        .iter()
        .position(|l| l.starts_with("##[error]"))
        .map_or(lines.len(), |i| i + 1);
    let step = lines[..end]
        .iter()
        .rev()
        .find_map(|l| l.strip_prefix("##[group]Run "))
        .map(one_line);
    let tail = lines[..end]
        .iter()
        .filter(|l| !l.starts_with("##[group]") && !l.starts_with("##[endgroup]"))
        .map(|l| l.strip_prefix("##[error]").unwrap_or(l))
        .rev()
        .take(TAIL_LINES)
        .map(one_line)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect();
    (step, tail)
}

/// Errors in a cleaned log, located with Spectra's problem matchers.
pub fn log_errors(log: &str, job: &str, map: &dyn Fn(&str) -> Option<String>) -> Vec<Diagnostic> {
    parse_output(log, map)
        .into_iter()
        .filter(|d| d.severity == Severity::Error)
        .map(|mut d| {
            d.message = one_line(&d.message);
            d.code = Some(match d.code {
                Some(c) => format!("CI: {job} · {c}"),
                None => format!("CI: {job}"),
            });
            d
        })
        .take(MAX_DIAGNOSTICS)
        .collect()
}

/// Map a path as CI reported it onto a tracked file of the local checkout.
pub fn ci_path(reported: &str, tracked: &HashSet<String>) -> Option<String> {
    let p = reported.trim().replace('\\', "/");
    // A repository-relative path as reported, before any runner prefix is
    // stripped: `services/work/api/user.go` is a tracked file, not a workspace.
    if let Ok(rel) = crate::security::normalize_rel(p.trim_start_matches("./")) {
        if tracked.contains(&rel) {
            return Some(rel);
        }
    }
    // The runner's workspace, only at the start: /home/runner/work/R/R/,
    // /Users/runner/work/R/R/, D:/a/R/R/ (Windows), /__w/R/R/ (container jobs)
    // or a self-hosted runner's …/_work/R/R/.
    let skip_two = |rest: &str| -> Option<String> {
        let mut it = rest.splitn(3, '/');
        let (_, _, tail) = (it.next()?, it.next()?, it.next()?);
        Some(tail.to_owned())
    };
    let windows = p.len() > 5 && p.as_bytes()[1] == b':' && p[2..].starts_with("/a/");
    let workspace = ["/home/runner/work/", "/Users/runner/work/", "/__w/"]
        .iter()
        .find_map(|pre| p.strip_prefix(pre))
        .or_else(|| windows.then(|| &p[5..]))
        .or_else(|| {
            p.starts_with('/')
                .then(|| p.find("/_work/").map(|i| &p[i + 7..]))
                .flatten()
        });
    let p = match workspace {
        Some(rest) => skip_two(rest)?,
        None => p.clone(),
    };
    let rel = crate::security::normalize_rel(p.trim_start_matches("./")).ok()?;
    if rel.is_empty() {
        return None;
    }
    if tracked.contains(&rel) {
        return Some(rel);
    }
    // Relative to a step's working directory: accept a unique tail match.
    let tail = format!("/{rel}");
    let mut found = tracked.iter().filter(|t| t.ends_with(&tail));
    match (found.next(), found.next()) {
        (Some(one), None) => Some(one.clone()),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tracked() -> HashSet<String> {
        [
            "src-tauri/src/watcher.rs",
            "src-tauri/Cargo.toml",
            "src/app.ts",
            "a/lib.rs",
            "b/lib.rs",
            "services/work/api/handlers/user.go",
            "other/user.go",
        ]
        .iter()
        .map(|s| s.to_string())
        .collect()
    }

    #[test]
    fn ci_paths_map_onto_tracked_files_only() {
        let t = tracked();
        let m = |p: &str| ci_path(p, &t);
        assert_eq!(
            m("src\\watcher.rs").as_deref(),
            Some("src-tauri/src/watcher.rs"),
            "Windows, step folder"
        );
        assert_eq!(m("Cargo.toml").as_deref(), Some("src-tauri/Cargo.toml"));
        assert_eq!(
            m("/home/runner/work/Spectra/Spectra/src/app.ts").as_deref(),
            Some("src/app.ts")
        );
        assert_eq!(
            m("D:\\a\\Spectra\\Spectra\\src\\app.ts").as_deref(),
            Some("src/app.ts")
        );
        assert_eq!(
            m("/__w/Spectra/Spectra/src/app.ts").as_deref(),
            Some("src/app.ts")
        );
        assert_eq!(m("./src/app.ts").as_deref(), Some("src/app.ts"));
        assert_eq!(
            m("services/work/api/handlers/user.go").as_deref(),
            Some("services/work/api/handlers/user.go"),
            "a folder named work is not the runner's workspace"
        );
        assert_eq!(
            m("/opt/actions-runner/_work/Spectra/Spectra/src/app.ts").as_deref(),
            Some("src/app.ts"),
            "self-hosted runner"
        );
        assert_eq!(m("lib.rs"), None, "ambiguous tail");
        assert_eq!(m(".github"), None);
        assert_eq!(m("../outside.rs"), None);
        assert_eq!(m("/etc/passwd"), None);
        assert_eq!(m("missing.rs"), None);
    }

    #[test]
    fn check_runs_are_summarised_newest_per_name() {
        let answer = r#"{"total_count": 5, "check_runs": [
          {"id": 1, "name": "test", "status": "completed", "conclusion": "failure",
           "html_url": "https://github.com/o/r/actions/runs/1/job/1", "app": {"slug": "github-actions"}},
          {"id": 9, "name": "test", "status": "completed", "conclusion": "success", "app": {"slug": "github-actions"}},
          {"id": 3, "name": "lint", "status": "completed", "conclusion": "timed_out",
           "html_url": "javascript:alert(1)", "app": {"slug": "other-ci"}},
          {"id": 4, "name": "build", "status": "in_progress", "conclusion": null},
          {"id": 5, "name": "docs", "status": "completed", "conclusion": "skipped"}
        ]}"#;
        let c = checks(answer).unwrap();
        assert_eq!(
            (c.total, c.passed, c.pending, c.other),
            (4, 1, 1, 1),
            "re-run of test passed"
        );
        assert_eq!(c.failed.len(), 1);
        let lint = &c.failed[0];
        assert_eq!(
            (lint.name.as_str(), lint.conclusion.as_str(), lint.actions),
            ("lint", "timed_out", false)
        );
        assert_eq!(lint.url, "", "only github.com links");
        assert!(checks("{}").is_err() && checks("nope").is_err());
    }

    #[test]
    fn jobs_of_the_same_name_in_different_workflows_are_both_counted() {
        // CI's build failed; Release's build, newer, passed. Re-runs within a
        // workflow run share its check suite and still count once.
        let answer = r#"{"check_runs": [
          {"id": 2, "name": "build", "status": "completed", "conclusion": "failure",
           "check_suite": {"id": 100}, "app": {"slug": "github-actions"}},
          {"id": 3, "name": "build", "status": "completed", "conclusion": "success",
           "check_suite": {"id": 200}, "app": {"slug": "github-actions"}},
          {"id": 1, "name": "build", "status": "completed", "conclusion": "failure",
           "check_suite": {"id": 200}, "app": {"slug": "github-actions"}}
        ]}"#;
        let c = checks(answer).unwrap();
        assert_eq!((c.total, c.passed, c.failed.len()), (2, 1, 1));
        assert_eq!(c.failed[0].id, 2);
    }

    #[test]
    fn commit_statuses_cannot_be_hidden_by_passing_checks() {
        let mut result = checks(r#"{"check_runs":[{"id":1,"name":"build","status":"completed","conclusion":"success"}]}"#).unwrap();
        add_statuses(&mut result, r#"{"total_count":5,"statuses":[
          {"id":1,"context":"build","state":"failure","description":"Tests failed","target_url":"javascript:alert(1)"},
          {"id":2,"context":"release","state":"pending"},
          {"id":3,"context":"lint","state":"success"},
          {"id":4,"context":"security","state":"error"}
        ]}"#).unwrap();
        assert_eq!(
            (
                result.total,
                result.passed,
                result.pending,
                result.failed.len()
            ),
            (5, 2, 1, 2)
        );
        assert_eq!(result.failed[0].id, -1);
        assert_eq!(result.failed[0].url, "");
        assert_eq!(result.failed[0].reason, "Tests failed");
        assert!(result.incomplete);
        assert!(add_statuses(&mut result, "{}").is_err());
    }

    #[test]
    fn annotations_are_placed_or_counted() {
        let t = tracked();
        let answer = r#"[
          {"path": ".github", "start_line": 40, "annotation_level": "failure", "message": "Process completed with exit code 1."},
          {"path": "src/app.ts", "start_line": 7, "start_column": 3, "annotation_level": "failure",
           "title": "TS2322", "message": "Type 'string' is not assignable\n to type 'number'."},
          {"path": "src/app.ts", "start_line": 9, "annotation_level": "warning", "message": "token=abc123secret"}
        ]"#;
        let (found, unplaced) = annotations(answer, "frontend", &|p| ci_path(p, &t));
        assert_eq!(unplaced, 1);
        assert_eq!(
            found[0].message,
            "TS2322: Type 'string' is not assignable to type 'number'."
        );
        assert_eq!(
            (found[0].line, found[0].column, found[0].severity),
            (Some(7), Some(3), Severity::Error)
        );
        assert_eq!(found[0].code.as_deref(), Some("CI: frontend"));
        assert_eq!(found[1].message, WITHHELD);
    }

    #[test]
    fn a_real_windows_test_failure_is_located() {
        // From a real Spectra Actions log (job 156725592330), trimmed.
        let log = "\u{feff}2026-12-21T11:04:17.1590042Z ##[group]Run cargo test --locked\n\
2026-12-21T11:04:17.1991201Z ##[endgroup]\n\
2026-12-21T11:04:23.6108183Z warning: unused field `rust-version` in `workspace.package`\n\
2026-12-21T11:04:23.6108630Z   --> Cargo.toml:11:1\n\
2026-12-21T11:07:08.7454463Z ---- watcher::tests::classifies_paths stdout ----\n\
2026-12-21T11:07:08.7455406Z thread 'watcher::tests::classifies_paths' (9140) panicked at src\\watcher.rs:385:9:\n\
2026-12-21T11:07:08.7455820Z assertion `left == right` failed\n\
2026-12-21T11:07:08.7456081Z   left: None\n\
2026-12-21T11:07:08.7457661Z test result: FAILED. 34 passed; 1 failed; 0 ignored\n\
2026-12-21T11:07:08.7890888Z error: test failed, to rerun pass `-p spectra --lib`\n\
2026-12-21T11:07:08.8157012Z ##[error]Process completed with exit code 1.\n\
2026-12-21T11:07:08.8340169Z Post job cleanup.\n";
        let t = tracked();
        let clean = clean_log(log);
        let found = log_errors(&clean, "native (windows)", &|p| ci_path(p, &t));
        assert_eq!(found.len(), 1, "{found:?}");
        let d = &found[0];
        assert_eq!(
            (d.path.as_str(), d.line, d.column),
            ("src-tauri/src/watcher.rs", Some(385), Some(9))
        );
        assert!(
            d.message.contains("watcher::tests::classifies_paths")
                && d.message.contains("left == right")
        );
        let (step, tail) = failure_of(&clean);
        assert_eq!(step.as_deref(), Some("cargo test --locked"));
        assert_eq!(
            tail.last().map(String::as_str),
            Some("Process completed with exit code 1.")
        );
        assert!(!tail.iter().any(|l| l.contains("Post job")));
        assert!(!tail.iter().any(|l| l.starts_with("2026-")));
    }
}
