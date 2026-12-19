//! Native shell adapters. The webview can ask for a decision but cannot submit one.
use crate::{agents::Runs, registry::RepoId, root_of, AppState, CommandError};
use spectra_core::guardian::{classify, digest, Assignment, Decision, Permit, Session};
use std::{path::Path, time::Instant};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

pub(crate) fn confirm(app: &AppHandle, text: String) -> bool {
    app.dialog()
        .message(text)
        .title("Spectra · Agent Guardian")
        .buttons(MessageDialogButtons::OkCancel)
        .blocking_show()
}
pub fn record(app: &AppHandle, event: &'static str, subject: &str) -> Result<(), String> {
    let runs = app.state::<Runs>();
    let mut lock = runs.gate.lock().map_err(|_| "Guardian unavailable")?;
    let log = &mut lock.guardian.journal;
    log.open(
        &app.path()
            .app_local_data_dir()
            .map_err(|_| "No local audit directory")?,
    )?;
    log.append(event, subject)
}
pub fn authorize(app: &AppHandle, root: &Path, op: &str, argument: &str) -> Result<(), String> {
    let decision = classify(op);
    let subject = format!("{root:?} {op} {argument}");
    if decision == Decision::Deny {
        return Err("Unknown or unsupported operation".into());
    }
    if decision == Decision::Allow {
        return Ok(());
    }
    if argument.len() > 12000 {
        return Err("Operation exceeds safe confirmation size".into());
    }
    let gate = app.state::<Runs>();
    // Human recovery remains available during a pause. A new stop invalidates pending confirmations.
    let ticket = gate
        .gate
        .lock()
        .map_err(|_| "Lock unavailable")?
        .human_epoch();
    let revision = spectra_core::git::revision(root);
    let started = Instant::now();
    record(app, "operation-request", &subject)?;
    let accepted=confirm(app,format!("Approve this local developer action once? Only proceed in trusted repositories. Programs, hooks or remote services may run with your account.\nAction: {op}\nRoot: {root:?}\nRevision: {revision:?}\nDetails: {argument:?}"));
    if !accepted {
        record(app, "operation-denied", &subject)?;
        return Err("Cancelled".into());
    }
    if root.canonicalize().ok().as_deref() != Some(root)
        || revision != spectra_core::git::revision(root)
        || started.elapsed().as_secs() >= 120
    {
        return Err("Workspace changed or approval expired".into());
    }
    record(app, "operation-approved", &subject)?;
    if gate
        .gate
        .lock()
        .map_err(|_| "Lock unavailable")?
        .human_epoch()
        != ticket
    {
        return Err("Stop state changed. Confirm again.".into());
    }
    Ok(())
}
pub fn request(
    app: &AppHandle,
    mut assignment: Assignment,
    prompt: &str,
    resume: bool,
) -> Result<Permit, String> {
    let runs = app.state::<Runs>();
    let subject = format!("{:?}", assignment.session);
    record(
        app,
        if assignment.parent.is_some() {
            "relay-request"
        } else {
            "launch-request"
        },
        &subject,
    )?;
    let mut gate = runs.gate.lock().map_err(|_| "Lock unavailable")?;
    let g = &mut gate.guardian;
    assignment.isolated = !g.monitored(&assignment.session.repo);
    let session = assignment.session.clone();
    let relay = assignment.parent.is_some();
    let result = g.request(assignment, prompt, resume);
    if result.is_err() {
        if relay || spectra_core::guardian::sensitive(prompt) {
            g.quarantine(
                &session,
                "Rejected handoff or sensitive input. Review before release.",
            );
            let ids = g.active(&session.repo);
            let saved = g
                .journal
                .append("hold-high", &session.repo)
                .and_then(|_| g.journal.append("quarantine", &subject));
            drop(gate);
            for id in ids {
                runs.stop(id);
            }
            saved?;
        } else {
            g.journal.append("blocked", &subject)?
        }
    }
    result
}

#[tauri::command]
pub async fn guardian_control(
    app: AppHandle,
    state: State<'_, AppState>,
    repo_id: RepoId,
    action: String,
    epoch: u64,
    capacity: usize,
) -> Result<serde_json::Value, CommandError> {
    let root = root_of(&state, &repo_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        apply_control(&app, &root, &repo_id, &action, epoch, capacity)
    })
    .await
    .map_err(|_| CommandError::Internal)?
    .map_err(CommandError::Agent)
}

fn apply_control(
    app: &AppHandle,
    root: &Path,
    repo_id: &RepoId,
    action: &str,
    epoch: u64,
    capacity: usize,
) -> Result<serde_json::Value, String> {
    let repo = repo_id.key();
    let runs = app.state::<Runs>();
    if action == "pause" {
        let ids = {
            let mut gate = runs.gate.lock().map_err(|_| "Guardian unavailable")?;
            gate.guardian.pause(repo.to_owned());
            gate.guardian.active(repo)
        };
        for id in ids {
            let sent = runs.stop(id);
            let _ = record(
                app,
                if sent {
                    "signal-sent"
                } else {
                    "signal-unconfirmed"
                },
                &format!("{repo}/{id}"),
            );
        }
        let _ = record(app, "worktree-paused", repo);
    } else if action != "status" {
        let description=match action{
 "release"=>"Release this worktree and its quarantined slots after manually verifying processes and changes. No restarts.",
 "offline"=>"Require isolated offline execution. No provider network or host worktree.",
 "monitored"=>"Enable monitored CLI launches for this worktree. NO SANDBOX. CLI tools can access files, credentials and the network with your permissions and incur charges. Only use trusted agents and worktrees.",
 "capacity"=>"Set global concurrent launch ceiling. This does not grant provider entitlements.",
 _=>return Err("Unknown policy action".into())
 };
        if !confirm(
            app,
            format!("{description}\nWorkspace: {root:?}\nCapacity request: {capacity}"),
        ) {
            return Err("Cancelled".into());
        }
        record(
            app,
            "policy-consent",
            &format!("{action}/{repo}/{capacity}"),
        )?;
        let mut lock = runs.gate.lock().map_err(|_| "Guardian unavailable")?;
        let g = &mut lock.guardian;
        if epoch != g.epoch() {
            return Err("Stale control. Refresh.".into());
        }
        match action {
            "release" => g.release(repo, epoch)?,
            "capacity" => g.configure(capacity)?,
            _ => g.set_mode(repo.to_owned(), action == "monitored")?,
        }
        g.journal
            .append("policy-changed", &format!("{repo}/{action}/{capacity}"))?;
    }
    let mut gate = runs.gate.lock().map_err(|_| "Guardian unavailable")?;
    let g = &mut gate.guardian;
    g.journal.open(
        &app.path()
            .app_local_data_dir()
            .map_err(|_| "No local audit directory")?,
    )?;
    Ok(g.report(repo))
}

pub fn assignment(
    repo: &RepoId,
    agent: spectra_agents::AgentKind,
    slot: u16,
    revision: &impl std::fmt::Debug,
    parent: Option<u64>,
) -> Assignment {
    let provider = match agent {
        spectra_agents::AgentKind::Codex => "codex",
        spectra_agents::AgentKind::ClaudeCode => "claude-code",
    };
    Assignment {
        session: Session {
            repo: repo.key().to_owned(),
            provider: provider.into(),
            slot,
        },
        revision: digest(format!("{revision:?}")),
        parent,
        isolated: true,
    }
}

pub struct Backup {
    pub repo: RepoId,
    pub path: String,
    pub version: String,
    pub text: String,
    pub assignment: Option<String>,
}

#[derive(Default)]
pub struct Recovery {
    pub backups: std::sync::Mutex<std::collections::VecDeque<Backup>>,
    pub drafts: std::sync::Mutex<std::collections::VecDeque<(String, String)>>,
}
pub fn draft_key(repo: &str, path: &str, base: &str, text: &str) -> String {
    digest(format!("{repo:?}/{path:?}/{base:?}/{}", digest(text)))
}

#[tauri::command]
pub async fn checkpoint(
    app: AppHandle,
    state: State<'_, AppState>,
    repo_id: RepoId,
    path: String,
    version: String,
) -> Result<String, CommandError> {
    let root = root_of(&state, &repo_id)?;
    tauri::async_runtime::spawn_blocking(move || -> Result<String, String> {
        if !confirm(
            &app,
            format!(
                "Load the previous local save into an unsaved comparison?\n{root:?} / {path:?}"
            ),
        ) {
            return Err("Cancelled".into());
        }
        if spectra_core::source::source_version(&root, &path).map_err(|e| e.to_string())? != version
        {
            return Err("File changed on disk".into());
        }
        let (prior, assignment) = app
            .state::<Recovery>()
            .backups
            .lock()
            .map_err(|_| "Recovery unavailable")?
            .iter()
            .rev()
            .find(|b| b.repo == repo_id && b.path == path && b.version == version)
            .map(|b| (b.text.clone(), b.assignment.clone()))
            .ok_or("No matching local checkpoint")?;
        record(
            &app,
            "checkpoint-preview",
            assignment.as_deref().unwrap_or(repo_id.key()),
        )?;
        Ok(prior)
    })
    .await
    .map_err(|_| CommandError::Internal)?
    .map_err(CommandError::Source)
}
