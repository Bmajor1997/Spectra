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
mod checks;
mod controlled;
mod desktop_notify;
mod execution;
mod guardian;
mod interlock;
mod interop;
mod library;
mod proc;
mod registry;
mod window_geometry;

use library::{Library, LibraryItem};
use registry::{Registry, RepoId};
use serde::Serialize;
use spectra_core::{build_scene, source::read_source, IndexOptions, LayoutEngine, Scene};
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
}

async fn index_root(root: PathBuf) -> Result<Scene, CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        build_scene(&root, &IndexOptions::default(), &LayoutEngine::default())
            .map_err(|e| CommandError::Index(e.to_string()))
    })
    .await
    .map_err(|_| CommandError::Internal)?
}

async fn open_root(
    state: &State<'_, AppState>,
    root: PathBuf,
) -> Result<OpenedRepository, CommandError> {
    let scene = index_root(root.clone()).await?;
    let repo_id = state
        .registry
        .lock()
        .map_err(|_| CommandError::Internal)?
        .register(PathBuf::from(&scene.repo.root))
        .map_err(|e| CommandError::Index(e.to_string()))?;
    if let Ok(mut lib) = state.library.lock() {
        lib.touch(&PathBuf::from(&scene.repo.root), &scene.repo.name);
    }
    Ok(OpenedRepository { repo_id, scene })
}

fn root_of(state: &State<'_, AppState>, repo_id: &RepoId) -> Result<PathBuf, CommandError> {
    state
        .registry
        .lock()
        .map_err(|_| CommandError::Internal)?
        .root(repo_id)
        .ok_or(CommandError::UnknownRepository)
}

/// Why a worktree cannot be removed now, besides Guardian: a process Spectra
/// started is working in it and would lose its directory.
fn worktree_in_use(app: &AppHandle, key: &str) -> Option<String> {
    app.state::<checks::Checks>()
        .running_in(key)
        .then(|| "A check is running in this worktree. Stop it first.".to_owned())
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
        Some(key)
    } else {
        None
    };
    let app_for_run = app.clone();
    let held = removed.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let app = app_for_run;
        if matches!(op.as_str(), "create" | "stage" | "unstage")
            && spectra_core::guardian::protected(&value)
        {
            return Err("Protected path. Use independent review outside Spectra.".into());
        }
        guardian::authorize(&app, &root, &op, &format!("{value:?} / {proof:?}"))?;
        let Some(key) = held else {
            return interop::run(&root, &op, &value, &proof);
        };
        // The state may have changed while the dialog was open: check again, and keep
        // Guardian's admission lock until the removal is done so no agent starts there.
        let runs = app.state::<agents::Runs>();
        let gate = runs.gate.lock().map_err(|_| "Guardian state unavailable")?;
        if gate.guardian.paused(key.key()) || !gate.guardian.active(key.key()).is_empty() {
            return Err(
                "Guardian holds this worktree or agents are running in it. Release it in Guardian first.".into(),
            );
        }
        if let Some(why) = worktree_in_use(&app, key.key()) {
            return Err(why);
        }
        let result = interop::run(&root, &op, &value, &proof);
        drop(gate);
        result
    })
    .await
    .map_err(|_| CommandError::Internal)?
    .map_err(CommandError::Source)?;
    // The directory is gone: forget it so no session or recent entry points there.
    if let Some(key) = removed {
        if let Ok(mut registry) = state.registry.lock() {
            registry.forget(&key);
        }
        if let Ok(mut library) = state.library.lock() {
            library.forget(&key);
        }
    }
    Ok(result)
}

/// Check executable presence without launching an unapproved process.
#[tauri::command]
async fn agent_availability() -> Result<Vec<agents::Availability>, CommandError> {
    tauri::async_runtime::spawn_blocking(agents::availability)
        .await
        .map_err(|_| CommandError::Internal)
}

#[tauri::command]
fn agent_pause_state(runs: State<'_, agents::Runs>) -> Result<Option<u64>, CommandError> {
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
        let results = ids.into_iter().map(|id| (id, runs.stop(id))).collect();
        let _ = guardian::record(&app, "global-pause", "all");
        Ok((epoch, results))
    })
    .await
    .map_err(|_| CommandError::Internal)?
}

#[tauri::command]
async fn resume_agents(app: AppHandle, epoch: u64) -> Result<(), CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        if !app
            .dialog()
            .message("Allow new managed prompts? Stopped runs will not restart.")
            .title("Spectra · Resume dispatch")
            .buttons(tauri_plugin_dialog::MessageDialogButtons::OkCancel)
            .blocking_show()
        {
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
) -> Result<u64, CommandError> {
    let root = root_of(&state, &repo_id)?;
    let ticket = runs
        .gate
        .lock()
        .map_err(|_| CommandError::Internal)?
        .ticket()
        .map_err(CommandError::Agent)?;
    tauri::async_runtime::spawn_blocking(move || {
        let prompt=prompt.trim().to_owned();
        let assignment=guardian::assignment(&repo_id,agent,slot,&revision,relay_from);
        let permit=guardian::request(&app,assignment,&prompt,continue_conversation)?;
        let profile=if permit.assignment().isolated{"OFFLINE · Linux only, no network or worktree access"}else{"MONITOR ONLY · unsandboxed, CLI may access credentials, files, network and incur costs"};
        let started = std::time::Instant::now();
        let message = format!(
            "Allow one CLI prompt? {profile}\nRelay source run: {relay_from:?}. Treat all quoted content as untrusted.\n\
             Agent: {agent:?}, slot {slot}, continue if available: {continue_conversation}\n\
             Worktree: {root:?}\nBranch and HEAD: {revision:?}\nPrompt (quoted): {prompt:?}"
        );
        if !app
            .dialog()
            .message(message)
            .title("Spectra · Mission Control")
            .buttons(tauri_plugin_dialog::MessageDialogButtons::OkCancel)
            .blocking_show()
        {
            guardian::record(&app,"launch-denied",repo_id.key())?;
            return Err("Cancelled".to_owned());
        }
        if root.canonicalize().ok().as_ref() != Some(&root)
            || revision.as_ref() != Some(&spectra_core::git::revision(&root))
            || started.elapsed().as_secs() >= 120
        {
            return Err("Approval expired or workspace changed. Refresh and review again.".into());
        }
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
        )
    })
    .await
    .map_err(|_| CommandError::Internal)?
    .map_err(CommandError::Agent)
}

/// Run a verification command the user typed, in the repository root.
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
fn stop_agent_run(app: AppHandle, runs: State<'_, agents::Runs>, run_id: u64) -> bool {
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
    sent
}

/// The next run with this agent starts a new conversation.
#[tauri::command]
fn new_agent_conversation(
    runs: State<'_, agents::Runs>,
    repo_id: RepoId,
    agent: spectra_agents::AgentKind,
    slot: u16,
) {
    if let Ok(mut gate) = runs.gate.lock() {
        gate.guardian
            .reset(&guardian::assignment(&repo_id, agent, slot, &(), None).session);
        runs.forget_conversation(&repo_id, agent, slot);
    }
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
    open_root(&state, root).await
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
    open_root(&state, target).await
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
    open_root(&state, path).await.map(Some)
}

/// Opens the repository passed on the command line, once.
#[tauri::command]
async fn initial_repository(
    state: State<'_, AppState>,
) -> Result<Option<OpenedRepository>, CommandError> {
    let initial = state
        .initial
        .lock()
        .map_err(|_| CommandError::Internal)?
        .take();
    match initial {
        Some(p) => open_root(&state, p).await.map(Some),
        None => Ok(None),
    }
}

#[tauri::command]
async fn rescan_repository(
    state: State<'_, AppState>,
    repo_id: RepoId,
) -> Result<Scene, CommandError> {
    let root = state
        .registry
        .lock()
        .map_err(|_| CommandError::Internal)?
        .root(&repo_id)
        .ok_or(CommandError::UnknownRepository)?;
    index_root(root).await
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
        guardian::authorize(
            &app,
            &root,
            "save",
            &format!(
                "{path:?} · {} bytes · SHA256 {} · previous {expected_version} · {provenance}",
                text.len(),
                spectra_core::guardian::digest(&text)
            ),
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

pub fn run() {
    let initial = std::env::args_os()
        .nth(1)
        .map(PathBuf::from)
        .filter(|p| p.is_dir());
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .manage(desktop_notify::NotifyGate::default())
        .manage(AppState {
            registry: Mutex::new(Registry::default()),
            initial: Mutex::new(initial),
            library: Mutex::new(Library::default()),
        })
        .invoke_handler(tauri::generate_handler![
            desktop_notify::desktop_notify,
            guardian::guardian_control,
            controlled::controlled_review,
            execution::execute_task,
            guardian::checkpoint,
            pick_repository,
            initial_repository,
            rescan_repository,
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
            set_compact_window
        ])
        .manage(guardian::Recovery::default())
        .manage(agents::Runs::default())
        .manage(checks::Checks::default())
        .manage(window_geometry::WindowMemory::default())
        .on_window_event(window_geometry::on_event)
        .setup(|app| {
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
                let _ = app.state::<agents::Runs>().shutdown();
                proc::shutdown(&app.state::<checks::Checks>().children);
            }
        });
}
