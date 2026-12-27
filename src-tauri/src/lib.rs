//! Spectra desktop shell.
//!
//! Security model (see docs/SECURITY.md):
//! * The webview never supplies filesystem paths that grant access. A
//!   repository becomes accessible only when the user picks it in a native
//!   dialog (or passes it on the command line); its canonical root is then
//!   registered under an opaque `repoId`.
//! * Every subsequent command names a `repoId` plus a repository-relative
//!   path, which `spectra_core::security` resolves inside the registered root.
//! * Repositories opened before are kept in a local library and reopened by
//!   opaque key; only natively authorised roots (and git worktrees of them)
//!   are ever added to it.
//! * Indexing and file IO run off the main thread.
//! * Agent runs start only from a prompt the user submits; the agents' own
//!   permission settings apply unchanged (see `agents.rs`).
//! * Verification checks run one program the user typed, without a shell,
//!   only when the user presses Run (see `checks.rs`).

mod agents;
mod assignments;
mod audit_anchor;
mod authorization;
mod background;
mod center;
mod checks;
mod ci;
mod closing;
mod connections;
mod controlled;
mod dap;
mod desktop_notify;
mod execution;
mod findings;
mod genesis;
mod guardian;
mod history;
mod interlock;
mod interop;
mod keystore;
mod library;
mod lsp;
mod observe;
mod panels;
mod proc;
mod registry;
mod relay_log;
mod spatial_store;
mod talks;
mod timeline;
mod unsaved;
mod updater;
mod usage;
mod watcher;
mod window_geometry;

use library::{Library, LibraryItem};
use registry::{Registry, RepoId};
use serde::Serialize;
use spectra_core::scene::build_scene_with;
use spectra_core::spatial::Memory;
use spectra_core::{source::read_source, IndexOptions, LayoutEngine, Scene};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;

#[derive(Debug, thiserror::Error)]
pub enum CommandError {
    #[error("unknown repository")]
    UnknownRepository,
    #[error("that folder is no longer available; it may have been moved or deleted")]
    Unavailable,
    #[error("not a worktree of the open repository")]
    NotAWorktree,
    #[error("{0}")]
    Index(String),
    #[error("{0}")]
    Source(String),
    #[error("{0}")]
    Agent(String),
    #[error("{0}")]
    Check(String),
    #[error("internal error")]
    Internal,
}

impl Serialize for CommandError {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&self.to_string())
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenedRepository {
    pub repo_id: RepoId,
    pub scene: Scene,
}

pub struct AppState {
    registry: Mutex<Registry>,
    initial: Mutex<Option<PathBuf>>,
    library: Mutex<Library>,
    /// Star positions of each open repository, so a rescan keeps existing stars
    /// in place; also saved to disk (spatial_store) for the next session.
    layouts: Mutex<HashMap<RepoId, Memory>>,
}

/// Index and lay out `root`, keeping every star `memory` knows where it was,
/// then remember the new positions (and save them if anything changed).
/// `memory` is None on open: it is read from disk.
async fn index_root(
    root: PathBuf,
    memory: Option<Memory>,
) -> Result<(Scene, Memory), CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut memory = memory.unwrap_or_else(|| spatial_store::load(&root));
        let (scene, positions) = build_scene_with(
            &root,
            &IndexOptions::default(),
            &LayoutEngine::default(),
            &memory.known(),
        )
        .map_err(|e| CommandError::Index(e.to_string()))?;
        if memory.record(&positions, spatial_store::today()) {
            spatial_store::save(&root, &memory);
        }
        Ok((scene, memory))
    })
    .await
    .map_err(|_| CommandError::Internal)?
}

async fn open_root(
    app: &AppHandle,
    state: &State<'_, AppState>,
    root: PathBuf,
) -> Result<OpenedRepository, CommandError> {
    let (scene, positions) = index_root(root.clone(), None).await?;
    let repo_id = state
        .registry
        .lock()
        .map_err(|_| CommandError::Internal)?
        .register(PathBuf::from(&scene.repo.root))
        .map_err(|e| CommandError::Index(e.to_string()))?;
    if let Ok(mut layouts) = state.layouts.lock() {
        layouts.insert(repo_id.clone(), positions);
    }
    if let Ok(mut lib) = state.library.lock() {
        lib.touch(&PathBuf::from(&scene.repo.root), &scene.repo.name);
    }
    timeline::seen(
        app,
        repo_id.key(),
        scene.repo.branch.as_deref(),
        scene.repo.head.as_deref(),
    );
    Ok(OpenedRepository { repo_id, scene })
}

pub(crate) fn root_of(
    state: &State<'_, AppState>,
    repo_id: &RepoId,
) -> Result<PathBuf, CommandError> {
    state
        .registry
        .lock()
        .map_err(|_| CommandError::Internal)?
        .root(repo_id)
        .ok_or(CommandError::UnknownRepository)
}

/// Why a worktree cannot be removed now, besides Guardian: a process Spectra
/// started is working in it and would lose its directory. (Language servers
/// only read it; they are stopped once it is removed.)
fn worktree_in_use(app: &AppHandle, key: &str) -> Option<String> {
    if app.state::<checks::Checks>().running_in(key) {
        return Some("A check is running in this worktree. Stop it first.".to_owned());
    }
    app.state::<dap::Sessions>()
        .running_in(key)
        .then(|| "A debug session is open in this worktree. Stop it first.".to_owned())
}

/// Ends a worktree's "being removed" mark however the removal ends.
struct Removing<'a> {
    runs: &'a agents::Runs,
    key: &'a str,
}

impl Drop for Removing<'_> {
    fn drop(&mut self) {
        if let Ok(mut gate) = self.runs.gate.lock() {
            gate.end_removal(self.key);
        }
    }
}

#[tauri::command]
async fn interoperate(
    app: AppHandle,
    state: State<'_, AppState>,
    repo_id: RepoId,
    op: String,
    value: String,
    proof: String,
) -> Result<String, CommandError> {
    let root = root_of(&state, &repo_id)?;
    // A worktree Guardian holds (paused or quarantined, its changes awaiting
    // review) or with agent runs is never removed: that would destroy the
    // evidence or pull the directory from under a running process.
    let removed = if op == "worktree-remove" {
        let target = interop::worktree_target(&root, &value).map_err(CommandError::Source)?;
        let key = RepoId::for_root(&target);
        let runs = app.state::<agents::Runs>();
        let gate = runs.gate.lock().map_err(|_| CommandError::Internal)?;
        if gate.guardian.paused(key.key()) || !gate.guardian.active(key.key()).is_empty() {
            return Err(CommandError::Source(
                "Guardian holds this worktree or agents are running in it. Release it in Guardian first.".into(),
            ));
        }
        drop(gate);
        if let Some(why) = worktree_in_use(&app, key.key()) {
            return Err(CommandError::Source(why));
        }
        Some((key, target))
    } else {
        None
    };
    let app_for_run = app.clone();
    let held = removed.as_ref().map(|(key, _)| key.clone());
    let result = tauri::async_runtime::spawn_blocking(move || {
        let app = app_for_run;
        if matches!(
            op.as_str(),
            "create" | "stage" | "unstage" | "hunk-stage" | "hunk-unstage"
        ) && spectra_core::guardian::protected(&value)
        {
            return Err("Protected path. Use independent review outside Spectra.".into());
        }
        // For a single change, show its text in the native dialog so the
        // person approves what will be applied, not only an opaque proof.
        let change = if matches!(op.as_str(), "hunk-stage" | "hunk-unstage") {
            Some(interop::hunk_preview(&root, &op, &value, &proof)?)
        } else {
            None
        };
        // Named from the index itself, not from what the window listed.
        let (files, left) = match op.as_str() {
            "commit" => (interop::staged_files(&root)?, vec![]),
            "stage-all" => {
                let all = interop::stageable(&root)?;
                if all.files.is_empty() {
                    return Err(if all.left.is_empty() {
                        "Nothing to stage.".into()
                    } else {
                        format!("Nothing that can be staged here. Left out: {}", some(&all.left))
                    });
                }
                if !guardian::nameable(&all.files) {
                    return Err(format!(
                        "{} files are too many to name in one approval. Stage them in smaller groups.",
                        all.files.len()
                    ));
                }
                (all.files, all.left)
            }
            _ => (vec![], vec![]),
        };
        let details = match &change {
            Some(text) => format!("{value:?} / {proof:?}\nChange:\n{text}"),
            // For the journal; the approval has them all.
            None if op == "stage-all" => format!("{} files: {}", files.len(), some(&files)),
            None => format!("{value:?} / {proof:?}"),
        };
        let mut ask = guardian::describe_git(&root, &op, &value, &proof, &details, &files, change);
        if !left.is_empty() {
            ask.why = format!(
                "{} Left out, {} of the changed files: protected, in conflict, or not a plain file.",
                ask.why,
                left.len()
            );
        }
        guardian::authorize_ask(&app, &root, &op, &details, ask)?;
        if op == "stage-all" {
            let gone = interop::stage_files(&root, &files)?;
            let n = files.len() - gone.len();
            let mut staged = format!("Staged {n} {}.", if n == 1 { "file" } else { "files" });
            if !gone.is_empty() {
                staged.push_str(&format!(" Gone since you were asked: {}.", some(&gone)));
            }
            return Ok(if left.is_empty() {
                staged
            } else {
                format!("{staged} Left out, as they are protected, in conflict, or not a plain file: {}", some(&left))
            });
        }
        let Some(key) = held else {
            return interop::run(&root, &op, &value, &proof);
        };
        // The state may have changed while the prompt was open: check again, and
        // mark the worktree as being removed so Guardian admits no agent there.
        // The gate itself is not held while git removes the folder, which can take
        // a while: everything else that needs Guardian keeps working meanwhile.
        if let Some(why) = worktree_in_use(&app, key.key()) {
            return Err(why);
        }
        let runs = app.state::<agents::Runs>();
        let _removing = {
            let mut gate = runs.gate.lock().map_err(|_| "Guardian state unavailable")?;
            if gate.guardian.paused(key.key()) || !gate.guardian.active(key.key()).is_empty() {
                return Err(
                    "Guardian holds this worktree or agents are running in it. Release it in Guardian first.".into(),
                );
            }
            if !gate.begin_removal(key.key()) {
                return Err("This worktree is already being removed.".into());
            }
            Removing { runs: &runs, key: key.key() }
        };
        interop::run(&root, &op, &value, &proof)
    })
    .await
    .map_err(|_| CommandError::Internal)?
    .map_err(CommandError::Source)?;
    // The directory is gone: forget it so no session or recent entry points there.
    if let Some((key, target)) = removed {
        // Its saved star positions describe a folder that no longer exists.
        spatial_store::forget(&target);
        findings::forget(key.key());
        if let Ok(mut registry) = state.registry.lock() {
            registry.forget(&key);
        }
        if let Ok(mut library) = state.library.lock() {
            library.forget(&key);
        }
        if let Ok(mut layouts) = state.layouts.lock() {
            layouts.remove(&key);
        }
        // Editor Genesis stops walking it (its saved history stays until cleared or replaced).
        app.state::<genesis::Watchers>().forget(key.key());
        // Language servers that read it have nothing left to read.
        let _ = lsp::stop(&app.state::<lsp::Sessions>(), key.key(), None);
    }
    Ok(result)
}

/// The first names of a list, and how many more there are.
fn some(names: &[String]) -> String {
    const SHOWN: usize = 20;
    let mut out = names
        .iter()
        .take(SHOWN)
        .map(|n| format!("{n:?}"))
        .collect::<Vec<_>>()
        .join(", ");
    if names.len() > SHOWN {
        out.push_str(&format!(" and {} more", names.len() - SHOWN));
    }
    out
}

/// Check executable presence without launching an unapproved process.
#[tauri::command]
async fn agent_availability() -> Result<Vec<agents::Availability>, CommandError> {
    tauri::async_runtime::spawn_blocking(agents::availability)
        .await
        .map_err(|_| CommandError::Internal)
}

#[tauri::command]
async fn agent_pause_state(runs: State<'_, agents::Runs>) -> Result<Option<u64>, CommandError> {
    Ok(runs
        .gate
        .lock()
        .map_err(|_| CommandError::Internal)?
        .state())
}

type StopReport = (u64, Vec<(u64, bool)>);

#[tauri::command]
async fn pause_agents(app: AppHandle) -> Result<StopReport, CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        let runs = app.state::<agents::Runs>();
        let mut gate = runs.gate.lock().map_err(|_| CommandError::Internal)?;
        let epoch = gate.pause();
        let mut ids: Vec<_> = runs
            .children
            .lock()
            .map_err(|_| CommandError::Internal)?
            .keys()
            .copied()
            .collect();
        ids.extend(
            runs.cells
                .lock()
                .map_err(|_| CommandError::Internal)?
                .keys()
                .copied(),
        );
        drop(gate);
        let results: Vec<_> = ids.into_iter().map(|id| (id, runs.stop(id))).collect();
        for (id, _) in results.iter().filter(|(_, sent)| !sent) {
            let repo = runs
                .gate
                .lock()
                .ok()
                .and_then(|g| g.guardian.repo_of(*id).map(str::to_owned));
            if let Some(repo) = repo {
                let _ = guardian::record(&app, "signal-unconfirmed", &format!("{repo}/{id}"));
            }
        }
        let _ = guardian::record(&app, "global-pause", "all");
        Ok((epoch, results))
    })
    .await
    .map_err(|_| CommandError::Internal)?
}

#[tauri::command]
async fn resume_agents(app: AppHandle, epoch: u64) -> Result<(), CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut ask = authorization::notice(
            "Resume agent dispatch",
            "Allow new agent prompts again after an emergency stop?",
            authorization::Risk::High,
            "Global pause epoch".into(),
        );
        ask.approve = "New prompts can be started. Stopped runs do not restart.".into();
        ask.deny = "Agent dispatch stays paused.".into();
        if !guardian::confirm(&app, ask) {
            return Err(CommandError::Agent("Cancelled".into()));
        }
        guardian::record(&app, "resume-consent", "all").map_err(CommandError::Agent)?;
        app.state::<agents::Runs>()
            .gate
            .lock()
            .map_err(|_| CommandError::Internal)?
            .resume(epoch)
            .map_err(CommandError::Agent)
    })
    .await
    .map_err(|_| CommandError::Internal)?
}

/// Start an agent run in an open repository with the user's prompt.
#[tauri::command]
#[expect(
    clippy::too_many_arguments,
    reason = "Tauri command takes independent IPC fields"
)]
async fn start_agent_run(
    app: AppHandle,
    state: State<'_, AppState>,
    runs: State<'_, agents::Runs>,
    repo_id: RepoId,
    agent: spectra_agents::AgentKind,
    slot: u16,
    prompt: String,
    continue_conversation: bool,
    revision: Option<(Option<String>, Option<String>)>,
    relay_from: Option<u64>,
    may_edit: Option<bool>,
) -> Result<u64, CommandError> {
    let root = root_of(&state, &repo_id)?;
    let ticket = runs
        .gate
        .lock()
        .map_err(|_| CommandError::Internal)?
        .ticket()
        .map_err(CommandError::Agent)?;
    tauri::async_runtime::spawn_blocking(move || {
        launch(
            &app,
            root,
            repo_id,
            agent,
            slot,
            prompt,
            continue_conversation,
            revision,
            relay_from,
            ticket,
            None,
            may_edit.unwrap_or(false),
        )
    })
    .await
    .map_err(|_| CommandError::Internal)?
    .map_err(CommandError::Agent)
}

/// Authorize and start one agent run: from the console, a Relay handoff or an
/// assignment on the board (`task`). `may_edit` is the developer's choice for
/// this run; it is shown in the approval and ignored for a handoff.
#[allow(clippy::too_many_arguments)]
pub(crate) fn launch(
    app: &AppHandle,
    root: std::path::PathBuf,
    repo_id: RepoId,
    agent: spectra_agents::AgentKind,
    slot: u16,
    prompt: String,
    continue_conversation: bool,
    revision: Option<(Option<String>, Option<String>)>,
    relay_from: Option<u64>,
    ticket: u64,
    task: Option<assignments::Task>,
    may_edit: bool,
) -> Result<u64, String> {
    let app = app.clone();
    {
        let this = spectra_core::assignments::Participant {
            provider: match agent {
                spectra_agents::AgentKind::Codex => "codex".into(),
                spectra_agents::AgentKind::ClaudeCode => "claude-code".into(),
            },
            slot,
        };
        let relayed = match relay_from {
            Some(from) => assignments::handoff_allowed(&app, repo_id.key(), from, &this)?,
            None => None,
        };
        let outside = relayed.as_ref().and_then(|r| r.note(&this));
        // A handoff from an assignment's run keeps that assignment's level.
        let relayed_rules = relayed.as_ref().map(|r| (r.id, r.level.rules()));
        let read_only = task.as_ref().is_some_and(assignments::Task::read_only)
            || relayed_rules.as_ref().is_some_and(|(_, r)| r.read_only);
        let access = agents::Access::of(read_only, may_edit, relay_from.is_some());
        let prompt = prompt.trim().to_owned();
        let assignment = guardian::assignment(&repo_id, agent, slot, &revision, relay_from);
        let permit = guardian::request(&app, assignment, &prompt, continue_conversation)?;
        let profile = if permit.assignment().isolated {
            "OFFLINE · Linux only, no network or worktree access"
        } else {
            "MONITOR ONLY · unsandboxed, CLI may access credentials, files, network and incur costs"
        };
        let started = std::time::Instant::now();
        let isolated = permit.assignment().isolated;
        let offline_only = task
            .as_ref()
            .filter(|t| t.isolated_only())
            .map(|t| t.id)
            .or(relayed_rules
                .filter(|(_, r)| r.isolated_only)
                .map(|(id, _)| id));
        if let Some(id) = offline_only.filter(|_| !isolated) {
            let _ = guardian::record(
                &app,
                "assignment-run-refused",
                &format!(
                    "assignment {id} in {}: Controlled needs the offline profile",
                    repo_id.key()
                ),
            );
            return Err(format!(
                "Assignment {id} is Controlled: its runs need Guardian's offline profile, and this worktree is in monitored mode."
            ));
        }
        let name = match agent {
            spectra_agents::AgentKind::ClaudeCode => "Claude Code",
            spectra_agents::AgentKind::Codex => "Codex",
        };
        let ask = authorization::Ask {
            title: "Agent run authorization required".into(),
            summary: format!(
                "Spectra is requesting permission to send this prompt to {name} (slot {slot}).{}",
                outside.as_deref().map(|o| format!(" {o}.")).unwrap_or_default()
            ),
            initiator: match (relay_from, &task) {
                (Some(run), _) => format!("Relay handoff from agent run #{run}"),
                (None, Some(t)) => format!(
                    "You, from the Assignment Board ({} for assignment {})",
                    if t.role == spectra_core::assignments::Role::Verify { "verification" } else { "work" },
                    t.id
                ),
                (None, None) => "You, from the agent console".into(),
            },
            action: format!(
                "Start one {name} run{}{}",
                if access == agents::Access::Edit { " that may edit files without asking again" } else { "" },
                if continue_conversation { ", continuing the conversation" } else { "" }
            ),
            why: "Each agent prompt is approved so agents act only on instructions you accept.".into(),
            resources: vec![if isolated {
                "A copy of this repository in an isolated container".into()
            } else {
                "This worktree and anything the agent's tools can reach".into()
            }],
            risk: if isolated { authorization::Risk::High } else { authorization::Risk::Critical },
            execution: format!(
                "{}{}",
                if isolated {
                    "Isolated: offline, Linux only, no access to your worktree."
                } else {
                    "Not sandboxed: Guardian monitors the run but does not contain it."
                },
                if access == agents::Access::Edit {
                    " Edits allowed: launched with the CLI's own setting for editing files in the repository (Claude Code --permission-mode acceptEdits, Codex --sandbox workspace-write). Rules in your own CLI settings that deny something still apply."
                } else if read_only {
                    " Read-only: launched with the CLI's own read-only setting (Claude Code --permission-mode plan, Codex --sandbox read-only), and stopped if it reports changing a file."
                } else {
                    " Your own CLI settings decide what it may change. With default settings it cannot ask, so its edits are refused."
                }
            ),
            privileges: if isolated {
                "Limited to the container.".into()
            } else {
                "Your account's: the agent's tools can read and change files, use your credentials, reach the network and incur provider charges.".into()
            },
            approve: "The prompt is sent once; you can stop the run at any time.".into(),
            deny: "Nothing is sent.".into(),
            policy: "Guardian C1/C3: agent prompts need explicit authorization; quoted content is untrusted.".into(),
            quote: Some(prompt.clone()),
            session: None,
            technical: [
                ("Profile".into(), profile.into()),
                ("Worktree".into(), format!("{}", root.display())),
                ("Branch and HEAD".into(), format!("{revision:?}")),
                ("Relay source run".into(), format!("{relay_from:?}")),
                ("Read-only launch".into(), read_only.to_string()),
                ("Access arguments".into(), match access.args(agent) { [] => "none".into(), a => a.join(" ") }),
            ]
            .into_iter()
            .chain(task.as_ref().map(assignments::Task::technical))
            .collect(),
        };
        if !guardian::confirm(&app, ask) {
            guardian::record(&app, "launch-denied", repo_id.key())?;
            return Err("Cancelled".to_owned());
        }
        if root.canonicalize().ok().as_ref() != Some(&root)
            || revision.as_ref() != Some(&spectra_core::git::revision(&root))
            || started.elapsed().as_secs() >= 120
        {
            return Err("Approval expired or workspace changed. Refresh and review again.".into());
        }
        let key = repo_id.key().to_owned();
        let start = || {
            app.state::<agents::Runs>().start(
                app.clone(),
                repo_id,
                slot,
                root,
                agent,
                prompt,
                continue_conversation,
                ticket,
                permit,
                access,
            )
        };
        match (task, relayed) {
            (Some(t), _) => {
                assignments::linked_start(&app, &key, t.id, this, t.role, Some(&t.terms), start)
            }
            // A handoff to a participant is work under the same assignment.
            (None, Some(r)) if r.participant => assignments::linked_start(
                &app,
                &key,
                r.id,
                this,
                spectra_core::assignments::Role::Work,
                None,
                start,
            ),
            // A handoff outside the participants is not linked to the assignment,
            // but the recipient may change its work: it is recorded as a worker
            // first, so it can never verify that work independently.
            (None, Some(r)) => {
                assignments::handed_off_to(&app, &key, r.id, this)?;
                start()
            }
            (None, None) => start(),
        }
    }
}

/// Run a verification command the user typed, in the repository root.
/// Language servers already on PATH (looked up, never executed).
#[tauri::command]
fn lsp_servers() -> Vec<lsp::ServerInfo> {
    lsp::available()
}

/// Start a known language server for a repository after native approval.
/// Server output arrives as `lsp-message` events; `lsp-exit` when it stops.
#[tauri::command]
async fn lsp_start(
    app: AppHandle,
    state: State<'_, AppState>,
    repo_id: RepoId,
    server: String,
) -> Result<u64, CommandError> {
    let root = root_of(&state, &repo_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let sessions = app.state::<lsp::Sessions>();
        lsp::start(&app, &sessions, repo_id.key(), &root, &server)
    })
    .await
    .map_err(|_| CommandError::Internal)?
    .map_err(CommandError::Source)
}

#[tauri::command]
fn lsp_send(
    sessions: State<'_, lsp::Sessions>,
    session: u64,
    message: serde_json::Value,
) -> Result<(), CommandError> {
    lsp::send(&sessions, session, message).map_err(CommandError::Source)
}

#[tauri::command]
fn lsp_stop(
    sessions: State<'_, lsp::Sessions>,
    repo_id: RepoId,
    session: Option<u64>,
) -> Result<(), CommandError> {
    lsp::stop(&sessions, repo_id.key(), session).map_err(CommandError::Source)
}

/// The debug adapters on PATH (looked up, never executed).
#[tauri::command]
fn debug_available() -> dap::DebuggerInfo {
    dap::available()
}

/// Programs a debugger can run: native executables built inside a repository
/// (GDB, LLDB), or Go main packages (Delve).
#[tauri::command]
async fn debug_programs(
    state: State<'_, AppState>,
    repo_id: RepoId,
    kind: Option<dap::Kind>,
) -> Result<Vec<String>, CommandError> {
    let root = root_of(&state, &repo_id)?;
    tauri::async_runtime::spawn_blocking(move || match kind {
        Some(dap::Kind::Delve) => dap::go_programs(&root),
        _ => dap::programs(&root),
    })
    .await
    .map_err(|_| CommandError::Internal)
}

/// Debug a Python file (debugpy), a built executable (GDB, LLDB), a Go package
/// (Delve) or a JavaScript file (js-debug) after native approval.
/// Adapter output arrives as `dap-message` events; `dap-exit` when it stops.
#[tauri::command]
async fn debug_start(
    app: AppHandle,
    state: State<'_, AppState>,
    repo_id: RepoId,
    program: String,
    kind: Option<dap::Kind>,
) -> Result<u64, CommandError> {
    let root = root_of(&state, &repo_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let sessions = app.state::<dap::Sessions>();
        dap::start(
            &app,
            &sessions,
            repo_id.key(),
            &root,
            &program,
            kind.unwrap_or(dap::Kind::Python),
        )
    })
    .await
    .map_err(|_| CommandError::Internal)?
    .map_err(CommandError::Source)
}

#[tauri::command]
fn debug_send(
    sessions: State<'_, dap::Sessions>,
    session: u64,
    message: serde_json::Value,
) -> Result<(), CommandError> {
    dap::send(&sessions, session, message).map_err(CommandError::Source)
}

#[tauri::command]
fn debug_stop(
    sessions: State<'_, dap::Sessions>,
    repo_id: RepoId,
    session: Option<u64>,
) -> Result<(), CommandError> {
    dap::stop(&sessions, repo_id.key(), session).map_err(CommandError::Source)
}

/// The result arrives as a `check-ended` event.
#[tauri::command]
async fn run_check(
    app: AppHandle,
    state: State<'_, AppState>,
    repo_id: RepoId,
    command: String,
) -> Result<u64, CommandError> {
    let root = root_of(&state, &repo_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        guardian::authorize(&app, &root, "check", &command)?;
        app.state::<checks::Checks>()
            .start(app.clone(), repo_id, root, command)
    })
    .await
    .map_err(|_| CommandError::Internal)?
    .map_err(CommandError::Check)
}

/// Switch the main window to or from the compact activity monitor. Native,
/// so the webview needs no window-sizing or always-on-top permissions.
#[tauri::command]
fn set_compact_window(window: tauri::WebviewWindow, compact: bool, always_on_top: bool) {
    window_geometry::set_compact(&window, compact, always_on_top);
}

#[tauri::command]
fn stop_check(checks: State<'_, checks::Checks>, run_id: u64) -> bool {
    checks.stop(run_id)
}

#[tauri::command]
async fn stop_agent_run(
    app: AppHandle,
    runs: State<'_, agents::Runs>,
    run_id: u64,
) -> Result<bool, CommandError> {
    let sent = runs.stop(run_id);
    let _ = guardian::record(
        &app,
        if sent {
            "stop-signal"
        } else {
            "stop-unconfirmed"
        },
        &run_id.to_string(),
    );
    Ok(sent)
}

/// The next run with this agent starts a new conversation.
/// Async so that waiting for Guardian's gate never blocks the main thread.
#[tauri::command]
async fn new_agent_conversation(
    runs: State<'_, agents::Runs>,
    repo_id: RepoId,
    agent: spectra_agents::AgentKind,
    slot: u16,
) -> Result<(), CommandError> {
    if let Ok(mut gate) = runs.gate.lock() {
        gate.guardian
            .reset(&guardian::assignment(&repo_id, agent, slot, &(), None).session);
        runs.forget_conversation(&repo_id, agent, slot);
    }
    Ok(())
}

/// Repositories opened before (favourites first, then most recent).
#[tauri::command]
fn list_library(state: State<'_, AppState>) -> Result<Vec<LibraryItem>, CommandError> {
    Ok(state
        .library
        .lock()
        .map_err(|_| CommandError::Internal)?
        .items())
}

/// Reopen a repository from the library. Only roots that were authorised
/// natively before can be reached this way.
#[tauri::command]
async fn open_library_repository(
    app: AppHandle,
    state: State<'_, AppState>,
    key: RepoId,
) -> Result<OpenedRepository, CommandError> {
    let root = state
        .library
        .lock()
        .map_err(|_| CommandError::Internal)?
        .root(&key)
        .ok_or(CommandError::UnknownRepository)?;
    if !root.is_dir() {
        return Err(CommandError::Unavailable);
    }
    open_root(&app, &state, root).await
}

#[tauri::command]
fn set_repository_favorite(
    state: State<'_, AppState>,
    key: RepoId,
    favorite: bool,
) -> Result<(), CommandError> {
    let mut lib = state.library.lock().map_err(|_| CommandError::Internal)?;
    lib.set_favorite(&key, favorite)
        .then_some(())
        .ok_or(CommandError::UnknownRepository)
}

/// Remove a repository from Spectra's list. The folder is not touched.
#[tauri::command]
fn forget_repository(state: State<'_, AppState>, key: RepoId) -> Result<(), CommandError> {
    let mut lib = state.library.lock().map_err(|_| CommandError::Internal)?;
    lib.forget(&key)
        .then_some(())
        .ok_or(CommandError::UnknownRepository)
}

/// Open another git worktree of an open repository. The path must be one
/// that `git worktree list` reports for that repository right now.
#[tauri::command]
async fn open_worktree(
    app: AppHandle,
    state: State<'_, AppState>,
    repo_id: RepoId,
    path: String,
) -> Result<OpenedRepository, CommandError> {
    let root = state
        .registry
        .lock()
        .map_err(|_| CommandError::Internal)?
        .root(&repo_id)
        .ok_or(CommandError::UnknownRepository)?;
    let wanted = PathBuf::from(&path);
    let target = tauri::async_runtime::spawn_blocking(move || {
        let wanted = wanted.canonicalize().ok()?;
        spectra_core::git::GitState::read(&root)
            .worktrees
            .into_iter()
            .filter_map(|w| w.path.canonicalize().ok())
            .find(|p| *p == wanted)
    })
    .await
    .map_err(|_| CommandError::Internal)?
    .ok_or(CommandError::NotAWorktree)?;
    open_root(&app, &state, target).await
}

/// Shows a native folder picker. The chosen folder is the user's explicit
/// authorisation for Spectra to index and read it.
#[tauri::command]
async fn pick_repository(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Option<OpenedRepository>, CommandError> {
    let (tx, rx) = std::sync::mpsc::channel();
    app.dialog()
        .file()
        .set_title("Open repository")
        .pick_folder(move |p| {
            let _ = tx.send(p);
        });
    let picked = tauri::async_runtime::spawn_blocking(move || rx.recv().ok().flatten())
        .await
        .map_err(|_| CommandError::Internal)?;
    let Some(path) = picked.and_then(|p| p.into_path().ok()) else {
        return Ok(None);
    };
    open_root(&app, &state, path).await.map(Some)
}

/// Opens the repository passed on the command line, once.
#[tauri::command]
async fn initial_repository(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Option<OpenedRepository>, CommandError> {
    let initial = state
        .initial
        .lock()
        .map_err(|_| CommandError::Internal)?
        .take();
    match initial {
        Some(p) => open_root(&app, &state, p).await.map(Some),
        None => Ok(None),
    }
}

#[tauri::command]
async fn rescan_repository(
    app: AppHandle,
    state: State<'_, AppState>,
    repo_id: RepoId,
) -> Result<Scene, CommandError> {
    let root = state
        .registry
        .lock()
        .map_err(|_| CommandError::Internal)?
        .root(&repo_id)
        .ok_or(CommandError::UnknownRepository)?;
    let known = state
        .layouts
        .lock()
        .map_err(|_| CommandError::Internal)?
        .get(&repo_id)
        .cloned();
    let (scene, positions) = index_root(root, known).await?;
    if let Ok(mut layouts) = state.layouts.lock() {
        layouts.insert(repo_id.clone(), positions);
    }
    timeline::seen(
        &app,
        repo_id.key(),
        scene.repo.branch.as_deref(),
        scene.repo.head.as_deref(),
    );
    Ok(scene)
}

#[tauri::command]
async fn read_source_file(
    state: State<'_, AppState>,
    repo_id: RepoId,
    path: String,
) -> Result<spectra_core::source::SourceFile, CommandError> {
    let root = state
        .registry
        .lock()
        .map_err(|_| CommandError::Internal)?
        .root(&repo_id)
        .ok_or(CommandError::UnknownRepository)?;
    tauri::async_runtime::spawn_blocking(move || {
        read_source(&root, &path).map_err(|e| CommandError::Source(e.to_string()))
    })
    .await
    .map_err(|_| CommandError::Internal)?
}

/// Save an edit the user made in the source view. Refused if the file
/// changed on disk since `expected_version` (the UI then offers a diff).
#[tauri::command]
async fn write_source_file(
    app: AppHandle,
    state: State<'_, AppState>,
    repo_id: RepoId,
    path: String,
    text: String,
    expected_version: String,
) -> Result<spectra_core::source::SourceFile, CommandError> {
    let root = root_of(&state, &repo_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        if spectra_core::guardian::protected(&path) {
            return Err(CommandError::Source(
                "Guardian protects this configuration. Use independent review.".into(),
            ));
        }
        let before = read_source(&root, &path).map_err(|e| CommandError::Source(e.to_string()))?;
        if before.version != expected_version {
            return Err(CommandError::Source("File changed on disk".into()));
        }
        let recovery = app.state::<guardian::Recovery>();
        let key = guardian::draft_key(repo_id.key(), &path, &expected_version, &text);
        let assignment = recovery
            .drafts
            .lock()
            .map_err(|_| CommandError::Internal)?
            .iter()
            .rev()
            .find(|(k, _)| k == &key)
            .map(|(_, a)| a.clone());
        let provenance = assignment
            .as_deref()
            .unwrap_or("No exact controlled draft match");
        guardian::authorize_save(
            &app,
            &root,
            &path,
            &format!(
                "{path:?} · {} bytes · SHA256 {} · previous {expected_version} · {provenance}",
                text.len(),
                spectra_core::guardian::digest(&text)
            ),
            assignment.is_some(),
        )
        .map_err(CommandError::Source)?;
        if let Some(origin) = &assignment {
            guardian::record(&app, "cell-checkpoint-intent", origin)
                .map_err(CommandError::Source)?;
        }
        let mut backups = recovery
            .backups
            .lock()
            .map_err(|_| CommandError::Internal)?;
        let saved = spectra_core::source::write_source(&root, &path, &text, &expected_version)
            .map_err(|e| CommandError::Source(e.to_string()))?;
        timeline::saved(&app, repo_id.key(), &path);
        if backups.len() == 8 {
            backups.pop_front();
        }
        backups.push_back(guardian::Backup {
            repo: repo_id,
            path,
            version: saved.version.clone(),
            text: before.text,
            assignment,
        });
        Ok(saved)
    })
    .await
    .map_err(|_| CommandError::Internal)?
}

/// Current content version of a file, for external-change detection.
#[tauri::command]
async fn source_file_version(
    state: State<'_, AppState>,
    repo_id: RepoId,
    path: String,
) -> Result<String, CommandError> {
    let root = root_of(&state, &repo_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        spectra_core::source::source_version(&root, &path)
            .map_err(|e| CommandError::Source(e.to_string()))
    })
    .await
    .map_err(|_| CommandError::Internal)?
}

/// Which window may call which Spectra command. The main window may call
/// any; Guardian's authorization windows only the two commands that read and
/// answer their own request. Every other window, and any command added later,
/// is refused by default. (Plugin commands are governed by the capability files.)
fn window_may_call(window: &str, command: &str) -> bool {
    window == "main"
        || (window.starts_with(authorization::PREFIX)
            && matches!(command, "guardian_request" | "guardian_decide"))
        || panels::Panel::from_label(window).is_some_and(|p| panels::may_call(p, command))
}

pub use observe::RELAY_FLAG;

/// The hook relay's entry point (see observe.rs).
pub fn observe_relay(agent: &str) -> i32 {
    observe::relay(agent)
}

/// Start watching a repository for Editor Genesis (once) and return what
/// has been recorded since. Later changes arrive as `genesis-changes`.
#[tauri::command]
async fn genesis_watch(
    app: AppHandle,
    state: State<'_, AppState>,
    repo_id: RepoId,
) -> Result<genesis::Overview, CommandError> {
    let root = root_of(&state, &repo_id)?;
    // The first walk reads and hashes up to the entry limit: off the async
    // runtime, so other commands are not held behind it.
    let key = repo_id.key().to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        genesis::watch(&app, &app.state::<genesis::Watchers>(), &key, root)
    })
    .await
    .map_err(|_| CommandError::Internal)
}

/// The text of a version Editor Genesis kept, or `None` once it is dropped.
#[tauri::command]
fn genesis_version(
    watchers: State<'_, genesis::Watchers>,
    repo_id: RepoId,
    id: u64,
) -> Option<String> {
    genesis::version(&watchers, repo_id.key(), id)
}

/// Delete a repository's Editor Genesis history, saved and in memory, after a
/// native confirmation. Watching goes on.
#[tauri::command]
async fn genesis_clear(
    app: AppHandle,
    state: State<'_, AppState>,
    repo_id: RepoId,
) -> Result<(), CommandError> {
    let root = root_of(&state, &repo_id)?;
    let key = repo_id.key().to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let ok = app
            .dialog()
            .message(format!(
                "Clear Editor Genesis history for {}?\n\nThis deletes the changes and file versions Spectra saved on this device, including those from earlier launches. It does not change the repository's files.",
                root.display()
            ))
            .title("Spectra · Editor Genesis")
            .buttons(tauri_plugin_dialog::MessageDialogButtons::OkCancel)
            .blocking_show();
        if !ok {
            return Err("Cancelled".to_owned());
        }
        app.state::<genesis::Watchers>().clear(&key)
    })
    .await
    .map_err(|_| CommandError::Internal)?
    .map_err(CommandError::Agent)
}

/// A file's text in the last commit, to compare a change against.
#[tauri::command]
async fn genesis_committed(
    state: State<'_, AppState>,
    repo_id: RepoId,
    path: String,
) -> Result<Option<String>, CommandError> {
    let root = root_of(&state, &repo_id)?;
    tauri::async_runtime::spawn_blocking(move || spectra_core::genesis::committed(&root, &path))
        .await
        .map_err(|_| CommandError::Internal)
}

/// Sessions started outside Spectra that its hooks have reported.
#[tauri::command]
fn observe_status(observer: State<'_, observe::Observer>) -> observe::Status {
    observer.status()
}

/// Whether Spectra's observation hooks are in each agent settings file.
#[tauri::command]
fn observe_targets(
    state: State<'_, AppState>,
    repo_id: RepoId,
) -> Result<Vec<observe::TargetState>, CommandError> {
    Ok(observe::states(&root_of(&state, &repo_id)?))
}

/// The exact change installing or removing the hooks would make.
#[tauri::command]
fn observe_plan(
    state: State<'_, AppState>,
    repo_id: RepoId,
    target: observe::Target,
    install: bool,
) -> Result<observe::Plan, CommandError> {
    observe::plan(target, &root_of(&state, &repo_id)?, install).map_err(CommandError::Agent)
}

/// Write a reviewed change, after Guardian's approval.
#[tauri::command]
async fn observe_apply(
    app: AppHandle,
    state: State<'_, AppState>,
    repo_id: RepoId,
    target: observe::Target,
    install: bool,
    fingerprint: String,
) -> Result<observe::TargetState, CommandError> {
    let root = root_of(&state, &repo_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        observe::apply(&app, &root, target, install, &fingerprint)
    })
    .await
    .map_err(|_| CommandError::Internal)?
    .map_err(CommandError::Agent)
}

impl AppState {
    /// Every open repository and its root.
    pub(crate) fn roots(&self) -> Vec<(RepoId, PathBuf)> {
        self.registry.lock().map(|r| r.all()).unwrap_or_default()
    }
}

pub fn run() {
    let initial = std::env::args_os()
        .nth(1)
        .map(PathBuf::from)
        .filter(|p| p.is_dir());
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        // Configured with no key: only Spectra's own update commands, with the
        // key compiled in, use it. The webview has no updater permission.
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(updater::Pending::default())
        .manage(desktop_notify::NotifyGate::default())
        .manage(usage::Usage::default())
        .manage(genesis::Watchers::default())
        .manage(audit_anchor::AuditAnchor::default())
        .manage(AppState {
            registry: Mutex::new(Registry::default()),
            initial: Mutex::new(initial),
            library: Mutex::new(Library::default()),
            layouts: Mutex::new(HashMap::new()),
        })
        .invoke_handler({
            let handler: fn(tauri::ipc::Invoke<tauri::Wry>) -> bool = tauri::generate_handler![
                connections::agent_connections,
                observe_status,
                observe_targets,
                observe_plan,
                observe_apply,
                timeline::timeline_read,
                findings::findings_read,
                findings::findings_accept_loss,
                panels::glue::panel_state,
                panels::glue::panel_open,
                panels::glue::panel_close,
                panels::glue::panel_dock,
                panels::glue::panel_context,
                panels::glue::panel_timeline,
                panels::glue::panel_reveal,
                panels::glue::displays_now,
                panels::glue::window_to_display,
                timeline::timeline_clear,
                desktop_notify::desktop_notify,
                guardian::guardian_control,
                lsp_servers,
                lsp_start,
                lsp_send,
                lsp_stop,
                authorization::guardian_request,
                authorization::guardian_decide,
                talks::relay_talk_open,
                talks::relay_talks,
                talks::relay_talk_stop,
                talks::relay_group_open,
                talks::relay_group_continue,
                talks::relay_group_note,
                usage::resource_usage,
                ci::ci_failures,
                center::guardian_activity,
                assignments::assignments_list,
                assignments::assignment_create,
                assignments::assignment_update,
                assignments::assignment_transition,
                assignments::assignment_run,
                assignments::assignment_levels,
                center::guardian_pending,
                center::guardian_audit,
                center::guardian_policies,
                center::guardian_protects,
                debug_available,
                debug_programs,
                debug_start,
                debug_send,
                debug_stop,
                controlled::controlled_review,
                execution::execute_task,
                guardian::checkpoint,
                pick_repository,
                initial_repository,
                rescan_repository,
                watcher::watch_repository,
                history::conversation_history,
                history::notice_history,
                updater::update_info,
                updater::update_check,
                updater::update_install,
                relay_log::relay_log,
                genesis_watch,
                genesis_version,
                genesis_committed,
                genesis_clear,
                audit_anchor::guardian_anchor_check,
                audit_anchor::guardian_anchor_accept,
                read_source_file,
                list_library,
                open_library_repository,
                set_repository_favorite,
                forget_repository,
                open_worktree,
                interoperate,
                agent_availability,
                pause_agents,
                resume_agents,
                agent_pause_state,
                start_agent_run,
                stop_agent_run,
                new_agent_conversation,
                write_source_file,
                source_file_version,
                run_check,
                stop_check,
                set_compact_window,
                closing::ready_to_close,
                background::glue::get_window_behavior,
                background::glue::set_window_behavior,
                unsaved::set_unsaved
            ];
            move |invoke: tauri::ipc::Invoke<tauri::Wry>| {
                if !window_may_call(invoke.message.webview().label(), invoke.message.command()) {
                    invoke
                        .resolver
                        .reject("This command is not available to this window");
                    return true;
                }
                handler(invoke)
            }
        })
        .manage(guardian::Recovery::default())
        .manage(watcher::Watching::default())
        .manage(agents::Runs::default())
        .manage(assignments::Assignments::default())
        .manage(checks::Checks::default())
        .manage(timeline::Heads::default())
        .manage(lsp::Sessions::default())
        .manage(dap::Sessions::default())
        .manage(authorization::Pending::default())
        .manage(window_geometry::WindowMemory::default())
        .manage(background::Background::default())
        .manage(panels::glue::Panels::default())
        .manage(closing::Closing::default())
        .manage(unsaved::Unsaved::default())
        .on_window_event(|win, event| {
            window_geometry::on_event(win, event);
            background::on_event(win, event);
            panels::glue::on_event(win, event);
            // A close held to ask about unsaved edits is not also held for the
            // saves, whose timeout would otherwise close the window anyway.
            if !unsaved::on_event(win, event) {
                closing::on_event(win, event);
            }
        })
        .setup(|app| {
            if let Ok(dir) = app.path().app_local_data_dir() {
                app.state::<genesis::Watchers>()
                    .save_in(dir.join("genesis"));
                audit_anchor::start(app.handle());
                findings::init(dir.clone());
                spatial_store::init(dir);
            }
            if let Ok(dir) = app.path().app_config_dir() {
                if let Ok(mut lib) = app.state::<AppState>().library.lock() {
                    *lib = Library::load(dir.join("repositories.json"));
                }
            }
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.set_title("Spectra");
                // The window starts hidden; fit it to the monitor's work area
                // (or restore a still-visible saved placement), then show it.
                window_geometry::apply(&w);
            }
            guardian::load_org_policy(app.handle());
            background::setup(app);
            app.manage(observe::start(app.handle()));
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Spectra")
        .run(|app, event| {
            if let tauri::RunEvent::ExitRequested { ref api, .. } = event {
                if let Err(reason) = app.state::<agents::Runs>().shutdown() {
                    api.prevent_exit();
                    app.dialog()
                        .message(reason)
                        .title("Guardian · exit paused")
                        .show(|_| {});
                }
            }
            if matches!(event, tauri::RunEvent::Exit) {
                shutdown(app);
            }
        });
}

/// End everything Spectra started, as it exits (also before an update's
/// installer ends the process on Windows, where no Exit event follows).
pub(crate) fn shutdown(app: &AppHandle) {
    let _ = app.state::<agents::Runs>().shutdown();
    app.state::<genesis::Watchers>().save_all();
    audit_anchor::last_check(app);
    proc::shutdown(&app.state::<checks::Checks>().children);
    app.state::<lsp::Sessions>().shutdown();
    app.state::<dap::Sessions>().shutdown();
    if let Some(o) = app.try_state::<observe::Observer>() {
        observe::stop(&o);
    }
}

#[cfg(test)]
mod window_tests {
    use super::window_may_call;

    #[test]
    fn guardian_windows_call_only_their_own_two_commands() {
        assert!(window_may_call("main", "start_agent_run"));
        assert!(window_may_call("guardian-7", "guardian_request"));
        assert!(window_may_call("guardian-7", "guardian_decide"));
        assert!(!window_may_call("guardian-7", "panel_timeline"));
        assert!(window_may_call("panel-timeline", "panel_timeline"));
        assert!(!window_may_call("panel-timeline", "start_agent_run"));
        assert!(!window_may_call("panel-other", "panel_context"));
        assert!(!window_may_call("guardian-7", "start_agent_run"));
        assert!(!window_may_call("guardian-7", "guardian_control"));
        assert!(!window_may_call("other", "guardian_request"));
        assert!(!window_may_call("mainx", "start_agent_run"));
    }

    #[test]
    fn only_the_main_window_checks_or_accepts_the_audit_checkpoint() {
        for command in ["guardian_anchor_check", "guardian_anchor_accept"] {
            assert!(window_may_call("main", command));
            for other in ["panel-security", "guardian-7"] {
                assert!(!window_may_call(other, command), "{other} {command}");
            }
        }
    }

    #[test]
    fn only_the_main_window_reads_editor_genesis() {
        for command in [
            "genesis_watch",
            "genesis_version",
            "genesis_committed",
            "genesis_clear",
        ] {
            assert!(window_may_call("main", command));
            for other in ["panel-timeline", "panel-security", "guardian-7"] {
                assert!(!window_may_call(other, command), "{other} {command}");
            }
        }
    }
}
