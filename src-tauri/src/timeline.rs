//! The app side of the activity timeline (`spectra_core::timeline`): sources
//! that are not Guardian journal events, and the commands the webview uses.
//!
//! Journal events reach the timeline through the journal itself. This module
//! adds what agents report (files they say they changed, their messages),
//! check results, your saves, and changes of branch or HEAD seen when a
//! repository is opened or rescanned.
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use spectra_core::timeline::{Entry, Read, Source};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

use crate::agents::Runs;
use crate::registry::RepoId;
use crate::CommandError;
use spectra_agents::FileOp;

/// Agent messages recorded per run; later ones are counted, not stored.
const MESSAGES_PER_RUN: usize = 40;

pub fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Add an entry. Best effort: a timeline that cannot be written never stops
/// the work it describes.
pub fn record(app: &AppHandle, repo: &str, entry: Entry) {
    let Some(runs) = app.try_state::<Runs>() else {
        return;
    };
    let Ok(mut gate) = runs.gate.lock() else {
        return;
    };
    if let Some(t) = opened(app, &mut gate.guardian.journal.timeline) {
        let _ = t.append(repo, &entry);
    }
}

/// The timeline, set up here if the Guardian journal has not opened yet.
fn opened<'a>(
    app: &AppHandle,
    slot: &'a mut Option<spectra_core::timeline::Timeline>,
) -> Option<&'a spectra_core::timeline::Timeline> {
    if slot.is_none() {
        let dir = app.path().app_local_data_dir().ok()?;
        *slot = Some(spectra_core::timeline::Timeline::new(dir.join("timeline")));
    }
    slot.as_ref()
}

/// "CL-01", "CX-02": the label the rest of Spectra uses for a session.
pub fn label(provider: &str, slot: u16) -> String {
    let p = match provider {
        "codex" => "CX",
        "claude-code" => "CL",
        _ => "Agent",
    };
    format!("{p}-{slot:02}")
}

/// What one agent run reported, kept short.
pub struct RunReports {
    repo: String,
    run: u64,
    actor: String,
    messages: usize,
}

impl RunReports {
    pub fn new(repo: &str, run: u64, actor: String) -> Self {
        RunReports {
            repo: repo.into(),
            run,
            actor,
            messages: 0,
        }
    }

    /// The agent said it changed (or created, or deleted) a file.
    pub fn file(&self, app: &AppHandle, op: FileOp, path: Option<&str>) {
        let outcome = match op {
            FileOp::Create => "Created (reported)",
            FileOp::Delete => "Deleted (reported)",
            _ => "Changed (reported)",
        };
        let summary = path.unwrap_or("a file outside the repository");
        record(
            app,
            &self.repo,
            Entry::new(
                now(),
                "File",
                "file-reported",
                outcome,
                "informational",
                &self.actor,
                Source::Reported,
                summary,
            )
            .path(path)
            .run(self.run),
        );
    }

    /// A message the agent wrote (reasoning is never part of the stream Spectra reads).
    pub fn message(&mut self, app: &AppHandle, text: &str) {
        self.messages += 1;
        if self.messages > MESSAGES_PER_RUN || text.trim().is_empty() {
            return;
        }
        record(
            app,
            &self.repo,
            Entry::new(
                now(),
                "Agent",
                "agent-message",
                "Message",
                "informational",
                &self.actor,
                Source::Reported,
                text,
            )
            .run(self.run),
        );
    }

    /// Called when the run ends, so a long run says how much was left out.
    pub fn finish(&self, app: &AppHandle) {
        if self.messages > MESSAGES_PER_RUN {
            record(
                app,
                &self.repo,
                Entry::new(
                    now(),
                    "Agent",
                    "agent-messages-omitted",
                    "Messages not kept",
                    "informational",
                    &self.actor,
                    Source::Observed,
                    &format!(
                        "{} further messages from this run were not kept here; the conversation view shows its latest 600 entries",
                        self.messages - MESSAGES_PER_RUN
                    ),
                )
                .run(self.run),
            );
        }
    }
}

/// A check the user ran ended. The exit code is observed; whether it was a
/// test or a build is the command's own business, so it is not guessed.
pub fn check_ended(
    app: &AppHandle,
    repo: &str,
    command: &str,
    exit: Option<i32>,
    timed_out: bool,
    ms: u64,
) {
    let (outcome, severity) = match (exit, timed_out) {
        (_, true) => ("Timed out".to_string(), "low"),
        (Some(0), _) => ("Passed".to_string(), "informational"),
        (Some(c), _) => (format!("Failed (exit {c})"), "low"),
        (None, _) => ("Stopped".to_string(), "informational"),
    };
    record(
        app,
        repo,
        Entry::new(
            now(),
            "Check",
            "check-ended",
            &outcome,
            severity,
            "You",
            Source::Observed,
            &format!("{command} · {:.1} s", ms as f64 / 1000.0),
        ),
    );
}

/// Findings written one by one for each scan: a first scan can have thousands.
const RISKS: usize = 200;

/// Security findings a scan opened or closed, on their files, so that Replay can show them as they were.
pub fn risks(
    app: &AppHandle,
    repo: &str,
    event: &str,
    found: &[spectra_core::diagnostics::Diagnostic],
) {
    let outcome = if event == "risk-found" {
        "Security risk found"
    } else {
        "Security risk resolved"
    };
    let entry = |severity: &str, text: &str| {
        Entry::new(
            now(),
            "Security risk",
            event,
            outcome,
            severity,
            "You",
            Source::Observed,
            text,
        )
    };
    let mut found: Vec<_> = found.iter().collect();
    found.sort_by_key(|d| std::cmp::Reverse(d.risk));
    for d in found.iter().take(RISKS) {
        let mut e = entry(d.risk.map_or("moderate", |r| r.name()), &d.message);
        e.path = Some(d.path.clone());
        record(app, repo, e);
    }
    if found.len() > RISKS {
        let text = format!("and {} more", found.len() - RISKS);
        record(app, repo, entry("informational", &text));
    }
}

/// An approval decision on an operation (a save, a check, …). The journal's
/// subject for these names the folder rather than the repository key, so the
/// entry is added here.
pub fn approval(app: &AppHandle, root: &std::path::Path, event: &str, op: &str, argument: &str) {
    use spectra_core::guardian::activity;
    let (category, severity, outcome) = activity::describe(event);
    let severity = serde_json::to_value(severity)
        .ok()
        .and_then(|v| v.as_str().map(str::to_owned))
        .unwrap_or_default();
    let repo = RepoId::for_root(root);
    record(
        app,
        repo.key(),
        Entry::new(
            now(),
            category,
            event,
            outcome,
            &severity,
            &activity::actor(event, ""),
            Source::Observed,
            &format!("{op}: {argument}"),
        ),
    );
}

pub fn saved(app: &AppHandle, repo: &str, path: &str) {
    record(
        app,
        repo,
        Entry::new(
            now(),
            "File",
            "file-saved",
            "Saved",
            "informational",
            "You",
            Source::Observed,
            path,
        )
        .path(Some(path)),
    );
}

/// Branch and HEAD.
type Seen = (Option<String>, Option<String>);

/// The last branch and HEAD seen per repository in this launch.
#[derive(Default)]
pub struct Heads(Mutex<HashMap<String, Seen>>);

/// Record a repository being opened, or its branch or HEAD having moved since
/// Spectra last looked. Spectra performs no git writes itself here: a move is
/// observed, whoever made it.
pub fn seen(app: &AppHandle, repo: &str, branch: Option<&str>, head: Option<&str>) {
    let Some(heads) = app.try_state::<Heads>() else {
        return;
    };
    let now_seen = (branch.map(str::to_owned), head.map(str::to_owned));
    let before = {
        let Ok(mut map) = heads.0.lock() else { return };
        map.insert(repo.to_owned(), now_seen.clone())
    };
    let short = |h: &Option<String>| h.as_deref().map(|h| h.chars().take(7).collect::<String>());
    let at = |s: &Seen| match (&s.0, short(&s.1)) {
        (Some(b), Some(h)) => format!("{b} at {h}"),
        (None, Some(h)) => format!("detached at {h}"),
        (Some(b), None) => format!("{b} (no commits)"),
        (None, None) => "no git history".into(),
    };
    let (event, outcome, summary) = match &before {
        None => (
            "repository-opened",
            "Opened",
            format!("Opened on {}", at(&now_seen)),
        ),
        Some(b) if *b == now_seen => return,
        Some(b) if b.0 != now_seen.0 => (
            "git-branch-changed",
            "Branch changed (observed)",
            format!("{} → {}", at(b), at(&now_seen)),
        ),
        Some(b) => (
            "git-head-moved",
            "HEAD moved (observed)",
            format!("{} → {}", at(b), at(&now_seen)),
        ),
    };
    let category = if event == "repository-opened" {
        "Repository"
    } else {
        "Git"
    };
    record(
        app,
        repo,
        Entry::new(
            now(),
            category,
            event,
            outcome,
            "informational",
            "Spectra",
            Source::Observed,
            &summary,
        ),
    );
}

#[tauri::command]
pub async fn timeline_read(app: AppHandle, repo_id: RepoId) -> Result<Read, CommandError> {
    with_commits(&app, repo_id).await
}

/// One repository's timeline with its commits, in order (also read by the detached timeline panel).
/// Commits stay Git's: they are read each time and never written to the timeline.
pub async fn with_commits(app: &AppHandle, repo_id: RepoId) -> Result<Read, CommandError> {
    let root = crate::root_of(&app.state(), &repo_id)?;
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let commits = crate::interop::commits(&root);
        let mut got = read(&app, &app.state::<Runs>(), &repo_id)?;
        match commits {
            Ok(c) => got.entries.extend(c),
            Err(e) => got.commits_error = Some(e),
        }
        got.entries.sort_by_key(|e| e.at_ms);
        Ok(got)
    })
    .await
    .map_err(|_| CommandError::Internal)?
}

fn read(app: &AppHandle, runs: &Runs, repo_id: &RepoId) -> Result<Read, CommandError> {
    let mut gate = runs.gate.lock().map_err(|_| CommandError::Internal)?;
    Ok(match opened(app, &mut gate.guardian.journal.timeline) {
        Some(t) => t.read(repo_id.key()),
        None => Read {
            error: Some("The timeline is not open yet".into()),
            ..Default::default()
        },
    })
}

/// Delete this repository's timeline after a native confirmation. The sealed
/// Guardian journal is not affected.
#[tauri::command]
pub async fn timeline_clear(app: AppHandle, repo_id: RepoId) -> Result<bool, CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        let yes = app
            .dialog()
            .message("Delete this repository's activity timeline from this device? Guardian's sealed audit journal is kept.")
            .title("Delete activity timeline")
            .kind(MessageDialogKind::Warning)
            .buttons(MessageDialogButtons::OkCancelCustom("Delete".into(), "Keep".into()))
            .blocking_show();
        if !yes {
            return Ok(false);
        }
        let runs = app.state::<Runs>();
        let gate = runs.gate.lock().map_err(|_| CommandError::Internal)?;
        match &gate.guardian.journal.timeline {
            Some(t) => t.clear(repo_id.key()).map(|_| true).map_err(CommandError::Agent),
            None => Ok(false),
        }
    })
    .await
    .map_err(|_| CommandError::Internal)?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn labels_match_the_rest_of_spectra() {
        assert_eq!(label("codex", 1), "CX-01");
        assert_eq!(label("claude-code", 12), "CL-12");
    }
}
