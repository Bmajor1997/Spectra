//! Native shell adapters. The webview can ask for a decision but cannot submit one.
use crate::{agents::Runs, registry::RepoId, root_of, AppState, CommandError};
use spectra_core::guardian::{classify, digest, Assignment, Decision, Permit, Session};
use std::{path::Path, time::Instant};
use tauri::{AppHandle, Manager, State};

use crate::authorization::{self, Ask, Outcome, Risk};

/// Ask in Guardian's authorization window. Anything but an approval is a refusal.
pub(crate) fn confirm(app: &AppHandle, ask: Ask) -> bool {
    authorization::ask(app, ask) == Outcome::Approved
}

const UNSANDBOXED: &str = "Outside any sandbox, on this computer.";
const YOUR_ACCOUNT: &str = "Your account's: it can read and change what you can, use your credentials and reach the network.";

/// The plain-language request for an operation Guardian confirms. `argument` is
/// the caller's raw detail; it is shown under technical details.
pub(crate) fn describe(op: &str, argument: &str) -> Ask {
    let git = |title: &str, action: &str, risk: Risk, remote: bool| {
        Ask {
        title: title.into(),
        summary: format!("Spectra is requesting permission to {action}."),
        initiator: "You, from Source Control".into(),
        action: action.into(),
        why: "Git changes go through Guardian so each one is deliberate and recorded.".into(),
        resources: vec![if remote {
            "This repository and its remote on GitHub".into()
        } else {
            "This repository".into()
        }],
        risk,
        execution: "Runs Git or the GitHub CLI on this computer. Repository hooks and Git configuration may run.".into(),
        privileges: YOUR_ACCOUNT.into(),
        approve: format!("Spectra will {action} once."),
        deny: "Nothing is changed.".into(),
        policy: "Guardian C1: Git operations need explicit authorization.".into(),
        quote: None,
        session: None,
        technical: vec![],
    }
    };
    let github = |action: &str| git("GitHub request authorization", action, Risk::Moderate, true);
    let mut ask = match op {
        "save" => Ask {
            title: "Save authorization required".into(),
            summary: "Spectra is requesting permission to write your edits to the file on disk.".into(),
            initiator: "You, from the editor".into(),
            action: "Overwrite the file with the editor's text".into(),
            why: "Writes to repository files go through Guardian so agents' drafts cannot be saved silently.".into(),
            resources: vec!["One file in this repository".into()],
            risk: Risk::Moderate,
            execution: "Spectra writes the file itself.".into(),
            privileges: "Spectra's file access, limited to the repository.".into(),
            approve: "The file is replaced; the previous version is kept for comparison.".into(),
            deny: "The file is left as it is; your edits stay in the editor.".into(),
            policy: "Guardian C1: repository writes need explicit authorization.".into(),
            quote: None,
            session: None,
            technical: vec![],
        },
        "check" => Ask {
            title: "Verification command authorization required".into(),
            summary: "Spectra is requesting permission to run the command you typed in Problems.".into(),
            initiator: "You, from Problems".into(),
            action: format!("Run {argument} in the repository root"),
            why: "Commands run programs on this computer, so each run is approved.".into(),
            resources: vec!["This repository and anything the program can reach".into()],
            risk: Risk::High,
            execution: format!("{UNSANDBOXED} One program, no shell; stopped after 15 minutes."),
            privileges: YOUR_ACCOUNT.into(),
            approve: "The program runs once and its output is checked for problems.".into(),
            deny: "Nothing runs.".into(),
            policy: "Guardian C1: running programs needs explicit authorization.".into(),
            quote: None,
            session: None,
            technical: vec![],
        },
        "stage" => git("Stage authorization required", "stage a change", Risk::Moderate, false),
        "unstage" => git("Unstage authorization required", "unstage a change", Risk::Moderate, false),
        "hunk-stage" => git("Stage authorization required", "stage part of a file", Risk::Moderate, false),
        "hunk-unstage" => git("Unstage authorization required", "unstage part of a file", Risk::Moderate, false),
        "commit" => git("Commit authorization required", "create a commit", Risk::Moderate, false),
        "create" => git("File creation authorization required", "create a file", Risk::Moderate, false),
        "branch" => git("Branch authorization required", "create a branch", Risk::Moderate, false),
        "switch" => git("Branch switch authorization required", "switch branches", Risk::Moderate, false),
        "worktree" => git("Worktree authorization required", "change a worktree", Risk::Moderate, false),
        "worktree-remove" => Ask {
            resources: vec!["A linked worktree's folder (named in Technical details)".into()],
            approve: "Git removes the worktree's folder, only if it has no uncommitted or untracked files. Its branch and commits are kept.".into(),
            deny: "The worktree is left as it is.".into(),
            ..git("Worktree removal authorization required", "remove a worktree", Risk::High, false)
        },
        "fetch" => git("Fetch authorization required", "fetch from the remote", Risk::Moderate, true),
        "pull" => git("Pull authorization required", "pull from the remote into this branch", Risk::High, true),
        "push" => git("Push authorization required", "push this branch to the remote", Risk::High, true),
        "create-pr" => git("Pull request authorization required", "open a pull request on GitHub", Risk::High, true),
        "reviewer" => git("Review request authorization required", "request a review on GitHub", Risk::High, true),
        "rules" | "protection" => github("read the repository's branch rules on GitHub"),
        "comments" => github("read pull request comments on GitHub"),
        "prs" | "pr" => github("read pull requests on GitHub"),
        "runs" | "checks" => github("read CI runs on GitHub"),
        "patch" => github("read a pull request's changes on GitHub"),
        "code" => Ask {
            title: "Open in editor authorization required".into(),
            summary: "Spectra is requesting permission to open a file in your external editor.".into(),
            initiator: "You".into(),
            action: "Start your editor with this file".into(),
            why: "Starting another program goes through Guardian.".into(),
            resources: vec!["One file in this repository".into()],
            risk: Risk::Moderate,
            execution: format!("{UNSANDBOXED} The editor is not tracked by Spectra afterwards."),
            privileges: YOUR_ACCOUNT.into(),
            approve: "The editor opens.".into(),
            deny: "Nothing opens.".into(),
            policy: "Guardian C1: starting programs needs explicit authorization.".into(),
            quote: None,
            session: None,
            technical: vec![],
        },
        _ => Ask {
            title: "Authorization required".into(),
            summary: format!("Spectra is requesting permission for the operation \"{op}\"."),
            initiator: "You".into(),
            action: op.into(),
            why: "This operation needs explicit authorization.".into(),
            resources: vec!["This repository".into()],
            risk: Risk::High,
            execution: UNSANDBOXED.into(),
            privileges: YOUR_ACCOUNT.into(),
            approve: "It runs once.".into(),
            deny: "Nothing happens.".into(),
            policy: "Guardian C1: centralized native authorization.".into(),
            quote: None,
            session: None,
            technical: vec![],
        },
    };
    ask.technical.push(("Operation".into(), op.into()));
    ask.technical.push(("Details".into(), argument.into()));
    ask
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
    authorize_ask(app, root, op, argument, describe(op, argument))
}

/// [`authorize`], always asked: no session approval covers it or is offered. Used when
/// the content came from an agent, so receiving it never stands in for approving it.
pub fn authorize_each_time(
    app: &AppHandle,
    root: &Path,
    op: &str,
    argument: &str,
) -> Result<(), String> {
    authorize_scoped(app, root, op, argument, describe(op, argument), false)
}

/// [`authorize`] with a request the caller describes itself.
/// What "Approve for this session" would cover, from Guardian's fixed scope table.
fn session_offer(op: &str, argument: &str) -> Option<String> {
    let what = match op {
        "save" => "Saving files",
        "stage" => "Staging changes",
        "unstage" => "Unstaging changes",
        "hunk-stage" => "Staging parts of files",
        "hunk-unstage" => "Unstaging parts of files",
        "commit" => "Local commits",
        "create" => "Creating files",
        "branch" => "Creating local branches",
        "switch" => "Switching branches",
        "fetch" => "Fetching from the remote",
        "code" => "Opening files in your external editor",
        "rules" | "protection" | "comments" | "prs" | "pr" | "runs" | "checks" | "patch" => {
            "Reading this kind of GitHub information"
        }
        _ => "",
    };
    match spectra_core::guardian::scope(op) {
        spectra_core::guardian::Scope::Once => None,
        spectra_core::guardian::Scope::Operation => Some(format!(
            "{what} in this repository, without asking again until Spectra closes or Guardian stops, pauses or quarantines anything."
        )),
        spectra_core::guardian::Scope::Exact => {
            let short: String = argument.chars().take(160).collect();
            Some(format!(
                "Exactly this {} ({short}) in this repository, until Spectra closes or Guardian stops, pauses or quarantines anything. Anything different asks again.",
                match op {
                    "check" => "check command",
                    "debugger" => "debugger program",
                    _ => "language server",
                }
            ))
        }
    }
}

pub fn authorize_ask(
    app: &AppHandle,
    root: &Path,
    op: &str,
    argument: &str,
    ask: Ask,
) -> Result<(), String> {
    authorize_scoped(app, root, op, argument, ask, true)
}

fn authorize_scoped(
    app: &AppHandle,
    root: &Path,
    op: &str,
    argument: &str,
    mut ask: Ask,
    sessions: bool,
) -> Result<(), String> {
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
    let root_key = root.display().to_string();
    let (ticket, sessions, asked) = {
        let g = gate.gate.lock().map_err(|_| "Lock unavailable")?;
        // An organization policy can forbid an operation outright; it is never asked.
        if let Some(reason) = g.guardian.org.refuses_operation(op) {
            drop(g);
            record(app, "operation-refused-by-policy", &subject)?;
            crate::timeline::approval(app, root, "operation-refused-by-policy", op, argument);
            return Err(reason);
        }
        let sessions = sessions && g.guardian.org.allow_session_approvals;
        // An earlier "Approve for this session" covers this use if nothing has been
        // stopped, paused or quarantined since. Every use is still journaled.
        if sessions
            && g.guardian
                .grants
                .covers(&root_key, op, argument, g.epochs())
        {
            drop(g);
            if root.canonicalize().ok().as_deref() != Some(root) {
                return Err("Workspace changed. Confirm again.".into());
            }
            record(app, "operation-granted-use", &subject)?;
            crate::timeline::approval(app, root, "operation-granted-use", op, argument);
            return Ok(());
        }
        (g.human_epoch(), sessions, g.epochs())
    };
    ask.session = sessions.then(|| session_offer(op, argument)).flatten();
    let revision = spectra_core::git::revision(root);
    let started = Instant::now();
    record(app, "operation-request", &subject)?;
    crate::timeline::approval(app, root, "operation-request", op, argument);
    ask.technical
        .push(("Repository root".into(), format!("{}", root.display())));
    ask.technical
        .push(("Revision".into(), format!("{revision:?}")));
    let offered = ask.session.is_some();
    let outcome = authorization::ask(app, ask);
    match outcome {
        Outcome::Approved | Outcome::ApprovedForSession => {}
        Outcome::Expired => {
            record(app, "operation-expired", &subject)?;
            crate::timeline::approval(app, root, "operation-expired", op, argument);
            return Err("Authorization expired".into());
        }
        Outcome::Denied | Outcome::Unavailable => {
            record(app, "operation-denied", &subject)?;
            crate::timeline::approval(app, root, "operation-denied", op, argument);
            return Err("Cancelled".into());
        }
    }
    if root.canonicalize().ok().as_deref() != Some(root)
        || revision != spectra_core::git::revision(root)
        || started.elapsed().as_secs() >= 120
    {
        return Err("Workspace changed or approval expired".into());
    }
    record(app, "operation-approved", &subject)?;
    crate::timeline::approval(app, root, "operation-approved", op, argument);
    let mut g = gate.gate.lock().map_err(|_| "Lock unavailable")?;
    if g.human_epoch() != ticket {
        return Err("Stop state changed. Confirm again.".into());
    }
    if outcome == Outcome::ApprovedForSession && offered {
        // A pause or quarantine while the dialog was open ends session approvals:
        // this one is used once and not kept.
        let now = g.epochs();
        if g.guardian
            .grants
            .grant_if_unchanged(&root_key, op, argument, asked, now)
        {
            drop(g);
            record(app, "operation-session-grant", &subject)?;
            crate::timeline::approval(app, root, "operation-session-grant", op, argument);
        } else if asked != now {
            drop(g);
            record(app, "operation-session-grant-dropped", &subject)?;
        }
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
    if gate.being_removed(&assignment.session.repo) {
        return Err("This worktree is being removed".into());
    }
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
    } else if action == "revoke-grants" {
        // Only reduces what is allowed, so it needs no confirmation.
        let n = runs
            .gate
            .lock()
            .map_err(|_| "Guardian unavailable")?
            .guardian
            .grants
            .revoke(&root.display().to_string());
        record(app, "session-grants-revoked", &format!("{repo}/{n}"))?;
    } else if action != "status" {
        let description=match action{
 "release"=>"Release this worktree and its quarantined slots after manually verifying processes and changes. No restarts.",
 "offline"=>"Require isolated offline execution. No provider network or host worktree.",
 "monitored"=>"Enable monitored CLI launches for this worktree. NO SANDBOX. CLI tools can access files, credentials and the network with your permissions and incur charges. Only use trusted agents and worktrees.",
 "capacity"=>"Set global concurrent launch ceiling. This does not grant provider entitlements.",
 "memory"=>if capacity == 0 {"Turn off the per-run memory ceiling. Runs are measured but no longer stopped for their memory use."} else {"Set the per-run memory ceiling. Spectra measures each agent run's processes every two seconds; a run above the ceiling is stopped and its session quarantined, as with the 15-minute limit. Memory used between measurements is not caught."},
 _=>return Err("Unknown policy action".into())
 };
        if !confirm(
            app,
            authorization::notice(
                "Guardian policy change",
                description,
                if action == "monitored" {
                    Risk::Critical
                } else {
                    Risk::High
                },
                if action == "memory" {
                    format!(
                        "Workspace: {}\nMemory ceiling request: {}",
                        root.display(),
                        if capacity == 0 {
                            "off".to_owned()
                        } else {
                            format!("{capacity} MiB per run")
                        }
                    )
                } else {
                    format!(
                        "Workspace: {}\nCapacity request: {capacity}",
                        root.display()
                    )
                },
            ),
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
            "memory" => g.set_memory_ceiling(capacity as u64)?,
            _ => g.set_mode(repo.to_owned(), action == "monitored")?,
        }
        g.journal
            .append("policy-changed", &format!("{repo}/{action}/{capacity}"))?;
    }
    let mut gate = runs.gate.lock().map_err(|_| "Guardian unavailable")?;
    let epochs = gate.epochs();
    let g = &mut gate.guardian;
    g.journal.open(
        &app.path()
            .app_local_data_dir()
            .map_err(|_| "No local audit directory")?,
    )?;
    let mut report = g.report(repo);
    if let Some(o) = report.as_object_mut() {
        o.insert(
            "grants".into(),
            serde_json::to_value(g.grants.list(&root.display().to_string(), epochs))
                .unwrap_or_default(),
        );
        let held = g
            .talks(repo)
            .iter()
            .filter(|t| t.state == spectra_core::guardian::talk::State::Held)
            .count();
        o.insert("heldTalks".into(), held.into());
    }
    Ok(report)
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
            authorization::notice(
                "Load previous save",
                "Load the previous local save into an unsaved comparison?",
                Risk::Moderate,
                format!("{} / {path}", root.display()),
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

/// Read the administrator's organization policy into Guardian (at start-up),
/// and journal that one is in effect or locked.
pub fn load_org_policy(app: &AppHandle) {
    #[cfg(debug_assertions)]
    let path = std::env::var_os("SPECTRA_DEV_ORG_POLICY")
        .map(std::path::PathBuf::from)
        .or_else(spectra_core::guardian::org::system_path);
    #[cfg(not(debug_assertions))]
    let path = spectra_core::guardian::org::system_path();
    let policy = match path {
        Some(path) => spectra_core::guardian::org::OrgPolicy::load(&path),
        None => spectra_core::guardian::org::OrgPolicy::default(),
    };
    let event = match policy.state {
        "active" => Some("org-policy-active"),
        "locked" => Some("org-policy-locked"),
        _ => None,
    };
    let subject = policy.path.clone().unwrap_or_default();
    if let Ok(mut gate) = app.state::<Runs>().gate.lock() {
        gate.guardian.org = policy;
    }
    if let Some(event) = event {
        let _ = record(app, event, &subject);
    }
}
