//! The Assignment Board's native side (master brief §18, §19, §25).
//!
//! The web page proposes; this module validates with `spectra_core::assignments`,
//! asks Guardian before anything that widens what agents may do, saves the
//! board in Spectra's local data and links agent runs to assignments. It also
//! applies each assignment's autonomy level: to Relay (Observer refuses
//! handoffs; conversations need Collaborative and a participant on the other
//! side) and to launches (read-only runs, offline-only runs). Files changed
//! outside the scope are recorded and journaled as observed: monitored CLIs
//! are not contained, so nothing here claims they were prevented.
use std::path::PathBuf;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use spectra_agents::AgentKind;
use spectra_core::assignments::{
    Action, Assignment, Column, Draft, Level, Outcome, Participant, Role, Store,
};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::authorization::{Ask, Risk};
use crate::registry::RepoId;
use crate::{guardian, root_of, AppState, CommandError};

fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or_default()
}

pub struct Assignments {
    store: Mutex<Option<Store>>,
    /// Identifies this launch of Spectra: run numbers restart with it.
    launch: u64,
}

impl Default for Assignments {
    fn default() -> Self {
        Self {
            store: Mutex::new(None),
            launch: now(),
        }
    }
}

fn dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_local_data_dir()
        .map_err(|_| "No local data directory".into())
}

/// Run `f` on the loaded store; save afterwards when `save` is set. The store
/// lock is taken before Guardian's and never while holding it.
fn with<R>(
    app: &AppHandle,
    save: bool,
    f: impl FnOnce(&mut Store) -> Result<R, String>,
) -> Result<R, String> {
    let state = app.state::<Assignments>();
    let mut lock = state.store.lock().map_err(|_| "Assignments unavailable")?;
    // Load once; a file that could not be read is tried again (nothing was
    // saved over it meanwhile).
    if lock.as_ref().is_none_or(|s| s.unreadable.is_some()) {
        let first = lock.is_none();
        let (store, warning) = Store::load(&dir(app)?, now());
        *lock = Some(store);
        if let (true, Some(w)) = (first, warning) {
            let _ = guardian::record(app, "assignments-unreadable", &w);
        }
    }
    let store = lock.as_mut().ok_or("Assignments unavailable")?;
    if !save {
        return f(store);
    }
    // A change that cannot be saved is undone, so the board never shows what
    // the file does not hold.
    let before = store.clone();
    let out = f(store).and_then(|out| store.save(&dir(app)?).map(|()| out));
    if out.is_err() {
        *store = before;
    }
    out
}

/// Save after recording something that already happened (a run ended, a
/// file was touched). The record stays in memory even if the save fails;
/// the failure is journaled.
fn keep_saved(app: &AppHandle, store: &Store) {
    if let Err(e) = dir(app).and_then(|d| store.save(&d)) {
        let _ = guardian::record(app, "assignments-save-failed", &e);
    }
}

fn changed(app: &AppHandle, repo: &str) {
    let _ = app.emit("assignments-changed", repo.to_owned());
}

fn provider(agent: AgentKind) -> &'static str {
    match agent {
        AgentKind::Codex => "codex",
        AgentKind::ClaudeCode => "claude-code",
    }
}

fn subject(id: u64, repo: &str) -> String {
    format!("assignment {id} in {repo}")
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Card {
    #[serde(flatten)]
    assignment: Assignment,
    column: Column,
    blocked_by: Vec<u64>,
    /// The run that justifies "verified", if any.
    verified_by: Option<u64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BoardView {
    items: Vec<Card>,
    launch: u64,
}

#[tauri::command]
pub fn assignments_list(app: AppHandle, repo_id: RepoId) -> Result<BoardView, CommandError> {
    let launch = app.state::<Assignments>().launch;
    with(&app, false, |s| {
        let board = s.board(repo_id.key());
        let items = board
            .items
            .iter()
            .map(|a| Card {
                column: a.column(&board.items),
                blocked_by: a.blocked_by(&board.items).iter().map(|b| b.id).collect(),
                verified_by: (a.status == spectra_core::assignments::Status::Verified)
                    .then(|| a.independent_verification().map(|r| r.run))
                    .flatten(),
                assignment: a.clone(),
            })
            .collect();
        Ok(BoardView { items, launch })
    })
    .map_err(CommandError::Agent)
}

/// Guardian's offline profile can run on this computer (Linux with bubblewrap).
fn offline_available() -> bool {
    cfg!(target_os = "linux") && std::path::Path::new("/usr/bin/bwrap").is_file()
}

/// Why a level cannot be used on this computer, if it cannot.
fn unavailable(level: Level) -> Option<&'static str> {
    let rules = level.rules();
    if !rules.supported {
        Some("Not offered by Spectra.")
    } else if rules.isolated_only && !offline_available() {
        Some("Needs Guardian's offline profile, which runs only on Linux with bubblewrap.")
    } else {
        None
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LevelInfo {
    #[serde(flatten)]
    rules: spectra_core::assignments::Rules,
    unavailable: Option<&'static str>,
}

/// The autonomy levels, their rules and whether each can be used here.
#[tauri::command]
pub fn assignment_levels() -> Vec<LevelInfo> {
    spectra_core::assignments::LEVELS
        .iter()
        .map(|&l| LevelInfo {
            rules: l.rules(),
            unavailable: unavailable(l),
        })
        .collect()
}

fn usable(d: &Draft) -> Result<(), String> {
    match unavailable(d.level) {
        Some(why) => Err(format!(
            "The {:?} level cannot be used here. {why}",
            d.level
        )),
        None => Ok(()),
    }
}

fn describe(d: &Draft) -> Vec<String> {
    vec![
        format!(
            "Participants: {}",
            d.participants
                .iter()
                .map(Participant::label)
                .collect::<Vec<_>>()
                .join(", ")
        ),
        format!("Paths in scope: {}", d.scope.join(", ")),
        format!("Autonomy level: {:?}. {}", d.level, d.level.rules().summary),
    ]
}

fn draft_ask(title: &str, summary: String, d: &Draft, why: String) -> Ask {
    Ask {
        title: title.into(),
        summary,
        initiator: "You, from the Assignment Board".into(),
        action: format!("Authorize assignment \"{}\"", d.title),
        why,
        resources: describe(d),
        risk: Risk::Moderate,
        execution: "Nothing runs now. Each agent run under the assignment is still approved separately.".into(),
        privileges: "No new privileges: an assignment limits which sessions may work on it and how they may communicate. Agents' own permission settings still apply.".into(),
        approve: "The assignment is saved on the board.".into(),
        deny: "Nothing changes.".into(),
        policy: "Brief §19 and §25: only you create or widen assignments; communication is authorized separately from execution.".into(),
        quote: Some(d.objective.clone()),
        session: None,
        technical: vec![("Dependencies".into(), format!("{:?}", d.depends_on))],
    }
}

/// Create an assignment after Guardian's window confirms it.
#[tauri::command]
pub async fn assignment_create(
    app: AppHandle,
    repo_id: RepoId,
    draft: Draft,
) -> Result<u64, CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        let d = with(&app, false, |s| s.board(repo_id.key()).check(&draft, None))?;
        usable(&d)?;
        let ask = draft_ask(
            "Assignment authorization required",
            format!("Create assignment \"{}\" for this repository.", d.title),
            &d,
            "Assignments decide which agent sessions may work on what.".into(),
        );
        if !guardian::confirm(&app, ask) {
            guardian::record(&app, "assignment-denied", repo_id.key())?;
            return Err("Cancelled".to_owned());
        }
        let id = with(&app, true, |s| s.board(repo_id.key()).create(d, now()))?;
        guardian::record(&app, "assignment-created", &subject(id, repo_id.key()))?;
        changed(&app, repo_id.key());
        Ok(id)
    })
    .await
    .map_err(|_| CommandError::Internal)?
    .map_err(CommandError::Agent)
}

/// Edit an assignment. Narrowing edits apply directly; anything that lets
/// agents do more is confirmed in Guardian's window first.
#[tauri::command]
pub async fn assignment_update(
    app: AppHandle,
    repo_id: RepoId,
    id: u64,
    draft: Draft,
) -> Result<(), CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        let (old, d) = with(&app, false, |s| {
            let b = s.board(repo_id.key());
            let d = b.check(&draft, Some(id))?;
            let old = b
                .items
                .iter()
                .find(|a| a.id == id)
                .cloned()
                .ok_or("No such assignment")?;
            Ok((old, d))
        })?;
        if d.level != old.level {
            usable(&d)?;
        }
        let wider = with(&app, false, |s| {
            Ok(spectra_core::assignments::widens(
                &old,
                &d,
                &s.board(repo_id.key()).items,
            ))
        })?;
        if !wider.is_empty() {
            let ask = draft_ask(
                "Assignment change authorization required",
                format!("This change to assignment {id} {}.", wider.join(", ")),
                &d,
                "Changes that let agents do more need your approval.".into(),
            );
            if !guardian::confirm(&app, ask) {
                guardian::record(&app, "assignment-denied", &subject(id, repo_id.key()))?;
                return Err("Cancelled".to_owned());
            }
        }
        with(&app, true, |s| {
            let b = s.board(repo_id.key());
            // The assignment may have changed while the window was open.
            let now_old = b
                .items
                .iter()
                .find(|a| a.id == id)
                .ok_or("No such assignment")?;
            if now_old.updated_ms != old.updated_ms {
                return Err("The assignment changed meanwhile. Review again.".into());
            }
            b.edit(id, d, now())
        })?;
        guardian::record(
            &app,
            if wider.is_empty() {
                "assignment-changed"
            } else {
                "assignment-widened"
            },
            &subject(id, repo_id.key()),
        )?;
        changed(&app, repo_id.key());
        Ok(())
    })
    .await
    .map_err(|_| CommandError::Internal)?
    .map_err(CommandError::Agent)
}

/// Change an assignment's status. Accepting a verification is confirmed in
/// Guardian's window and needs an independent verification run.
#[tauri::command]
pub async fn assignment_transition(
    app: AppHandle,
    repo_id: RepoId,
    id: u64,
    action: Action,
) -> Result<(), CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        if action == Action::Verify {
            let (title, who, run) = with(&app, false, |s| {
                let a = s
                    .board(repo_id.key())
                    .items
                    .iter()
                    .find(|a| a.id == id)
                    .ok_or("No such assignment")?;
                let v = a.independent_verification().ok_or(
                    "Verification needs a successful verification run by a session that did not do the work",
                )?;
                Ok((a.title.clone(), v.who.label(), v.run))
            })?;
            let ask = Ask {
                title: "Accept verification".into(),
                summary: format!("Mark assignment {id} \"{title}\" verified."),
                initiator: "You, from the Assignment Board".into(),
                action: format!("Accept the verification run #{run} by {who}"),
                why: "An agent's own report of success is not verification. Spectra checked that this run is by a session that did not do the work, ran after completion and exited successfully; whether its findings are right is your judgement.".into(),
                resources: vec![],
                risk: Risk::Moderate,
                execution: "Nothing runs.".into(),
                privileges: "None.".into(),
                approve: "The assignment moves to Verified.".into(),
                deny: "It stays Completed.".into(),
                policy: "Brief §19: self-reported completion is not independently verified success.".into(),
                quote: None,
                session: None,
                technical: vec![],
            };
            if !guardian::confirm(&app, ask) {
                return Err("Cancelled".to_owned());
            }
        }
        with(&app, true, |s| s.board(repo_id.key()).act(id, action, now()))?;
        guardian::record(
            &app,
            if action == Action::Verify {
                "assignment-verified"
            } else {
                "assignment-state"
            },
            &format!("{}: {action:?}", subject(id, repo_id.key())),
        )?;
        changed(&app, repo_id.key());
        Ok(())
    })
    .await
    .map_err(|_| CommandError::Internal)?
    .map_err(CommandError::Agent)
}

/// What a launch under an assignment carries into the authorization window.
pub struct Task {
    pub id: u64,
    pub title: String,
    pub role: Role,
    pub scope: Vec<String>,
    pub level: Level,
    /// The assignment's terms when the run was asked for (`Assignment::terms`).
    pub terms: String,
}

impl Task {
    /// Launched with the CLI's own read-only setting and stopped on a reported write.
    pub fn read_only(&self) -> bool {
        self.role == Role::Verify || self.level.rules().read_only
    }
    pub fn isolated_only(&self) -> bool {
        self.level.rules().isolated_only
    }
}

impl Task {
    pub fn technical(&self) -> (String, String) {
        (
            "Assignment".into(),
            format!(
                "#{} {} · {:?} level · {} · scope {}",
                self.id,
                self.title,
                self.level,
                if self.role == Role::Verify {
                    "verification"
                } else {
                    "work"
                },
                self.scope.join(", ")
            ),
        )
    }
}

/// The prompt for a run under an assignment, built natively from the board.
fn prompt(a: &Assignment, role: Role, instructions: &str) -> String {
    let role_text = match role {
        Role::Work => "You are a participant doing this work.",
        Role::Verify => "You are an independent reviewer who did not do this work. Review only: do not change files. Report whether the objective is met, what you checked and anything that is wrong or missing.",
    };
    let rules = a.level.rules();
    let mode = format!(
        "Autonomy level: {:?}. {}{}",
        a.level,
        rules.summary,
        if role == Role::Verify || rules.read_only {
            " This run is read-only."
        } else {
            ""
        }
    );
    let mut p = format!(
        "Spectra assignment #{} \"{}\".\n{role_text}\n\nObjective (written by the developer):\n{}\n\nStay within these repository paths: {}.\n{mode}",
        a.id,
        a.title,
        a.objective,
        a.scope.join(", ")
    );
    if !instructions.trim().is_empty() {
        p.push_str("\n\nInstructions:\n");
        p.push_str(instructions.trim());
    }
    p
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunRequest {
    id: u64,
    agent: AgentKind,
    slot: u16,
    role: Role,
    instructions: String,
    revision: Option<(Option<String>, Option<String>)>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Started {
    run_id: u64,
    /// The prompt Spectra built and sent, for the session's transcript.
    prompt: String,
}

/// Start a work or verification run under an assignment. The run is
/// authorized like any agent run, in Guardian's window.
#[tauri::command]
pub async fn assignment_run(
    app: AppHandle,
    state: State<'_, AppState>,
    runs: State<'_, crate::agents::Runs>,
    repo_id: RepoId,
    request: RunRequest,
) -> Result<Started, CommandError> {
    let root = root_of(&state, &repo_id)?;
    let ticket = runs
        .gate
        .lock()
        .map_err(|_| CommandError::Internal)?
        .ticket()
        .map_err(CommandError::Agent)?;
    tauri::async_runtime::spawn_blocking(move || {
        let who = Participant {
            provider: provider(request.agent).into(),
            slot: request.slot,
        };
        let admitted = with(&app, false, |s| {
            let a = s
                .board(repo_id.key())
                .admits(request.id, &who, request.role)?;
            Ok((
                prompt(a, request.role, &request.instructions),
                a.title.clone(),
                a.scope.clone(),
                a.level,
                a.terms(),
            ))
        });
        let (text, title, scope, level, terms) = match admitted {
            Ok(v) => v,
            Err(e) => {
                let _ = guardian::record(
                    &app,
                    "assignment-run-refused",
                    &format!(
                        "{}: {} {e}",
                        subject(request.id, repo_id.key()),
                        who.label()
                    ),
                );
                return Err(e);
            }
        };
        let task = Task {
            id: request.id,
            title,
            role: request.role,
            scope,
            level,
            terms,
        };
        crate::launch(
            &app,
            root,
            repo_id,
            request.agent,
            request.slot,
            text.clone(),
            false,
            request.revision,
            None,
            ticket,
            Some(task),
        )
        .map(|run_id| Started {
            run_id,
            prompt: text,
        })
    })
    .await
    .map_err(|_| CommandError::Internal)?
    .map_err(CommandError::Agent)
}

/// Start a run linked to an assignment. The board is locked across the start,
/// so the run's end (recorded from its reader thread) always finds it.
pub fn linked_start(
    app: &AppHandle,
    repo: &str,
    id: u64,
    who: Participant,
    role: Role,
    terms: Option<&str>,
    start: impl FnOnce() -> Result<u64, String>,
) -> Result<u64, String> {
    let launch = app.state::<Assignments>().launch;
    let data = dir(app)?;
    let run = with(app, false, |s| {
        let b = s.board(repo);
        let a = b.admits(id, &who, role)?;
        // Approved under other terms: the prompt and the checks before the
        // window no longer describe this assignment.
        if terms.is_some_and(|t| t != a.terms()) {
            return Err(format!(
                "Assignment {id} changed while Guardian's window was open. Start the run again."
            ));
        }
        // Check the board can be saved before anything starts: after the
        // process is running, a failed save must not hide it.
        s.save(&data)?;
        let b = s.board(repo);
        let run = start()?;
        b.started(id, run, launch, who, role, now())?;
        keep_saved(app, s);
        Ok(run)
    })?;
    changed(app, repo);
    Ok(run)
}

/// Remember a non-participant that receives a handoff from one of the
/// assignment's runs as a worker, before its run starts, so it can never count
/// as the assignment's independent verifier. Refuses the start if that cannot
/// be saved.
pub fn handed_off_to(app: &AppHandle, repo: &str, id: u64, who: Participant) -> Result<(), String> {
    let data = dir(app)?;
    with(app, false, |s| {
        s.board(repo).handed_off_to(id, who, now())?;
        s.save(&data)
    })?;
    changed(app, repo);
    Ok(())
}

/// From the run reader thread when a run ends. Not called while Guardian's lock is held.
pub fn run_ended(app: &AppHandle, repo: &str, run: u64, outcome: Outcome) {
    let launch = app.state::<Assignments>().launch;
    if let Ok(true) = with(app, false, |s| {
        let hit = s.board(repo).ended(run, launch, outcome, now());
        if hit {
            keep_saved(app, s);
        }
        Ok(hit)
    }) {
        changed(app, repo);
    }
}

/// From the run reader thread for each file the agent reported touching.
pub fn touched(app: &AppHandle, repo: &str, run: u64, path: Option<&str>) {
    let launch = app.state::<Assignments>().launch;
    let hit = with(app, false, |s| {
        let hit = s.board(repo).touched(run, launch, path);
        if hit.is_some() {
            keep_saved(app, s);
        }
        Ok(hit)
    });
    if let Ok(Some((id, who))) = hit {
        let _ = guardian::record(
            app,
            "assignment-out-of-scope",
            &format!(
                "{}: {who} run #{run} touched {}",
                subject(id, repo),
                path.unwrap_or(spectra_core::assignments::OUTSIDE_REPOSITORY)
            ),
        );
        changed(app, repo);
    }
}

fn refuse_relay(app: &AppHandle, id: u64, repo: &str, why: &str) -> String {
    let _ = guardian::record(
        app,
        "assignment-relay-refused",
        &format!("{}: {why}", subject(id, repo)),
    );
    format!("Assignment {id}: {why}")
}

/// A one-off handoff from `from_run` to `to` (approved in its own window).
/// Refused when the run's assignment allows no handoffs or is not active.
/// Returns a note for the window when `to` is outside the assignment.
/// A Relay handoff from a run under an assignment.
pub struct Relayed {
    pub id: u64,
    pub level: Level,
    /// The target is a participant: the run is linked to the assignment.
    pub participant: bool,
}

impl Relayed {
    /// Shown in Guardian's window when the target is not a participant.
    pub fn note(&self, to: &Participant) -> Option<String> {
        (!self.participant).then(|| {
            format!(
                "{} is not a participant: this run is outside assignment {}, and {} is recorded as having worked on it, so it cannot verify it",
                to.label(),
                self.id,
                to.label()
            )
        })
    }
}

pub fn handoff_allowed(
    app: &AppHandle,
    repo: &str,
    from_run: u64,
    to: &Participant,
) -> Result<Option<Relayed>, String> {
    let launch = app.state::<Assignments>().launch;
    let found = with(app, false, |s| {
        Ok(s.board(repo)
            .of_run(from_run, launch)
            .map(|a| (a.id, a.level, a.status, a.participants.contains(to))))
    })?;
    match found {
        None => Ok(None),
        Some((id, level, ..)) if !level.rules().handoffs => Err(refuse_relay(
            app,
            id,
            repo,
            &format!("the {level:?} level allows no handoffs"),
        )),
        Some((id, _, status, _)) if status != spectra_core::assignments::Status::Active => {
            Err(refuse_relay(app, id, repo, "the assignment is not active"))
        }
        // The handed-off run keeps the source assignment's execution rules.
        Some((id, level, _, participant)) => Ok(Some(Relayed {
            id,
            level,
            participant,
        })),
    }
}

/// A conversation turn from `from_run` to `to`. Returns the assignment the
/// next turn belongs to, if any. Conversations from an assignment's runs need
/// the Collaborative level, an active assignment and a participant on the other side.
pub fn talk_allowed(
    app: &AppHandle,
    repo: &str,
    from_run: u64,
    to: &Participant,
) -> Result<Option<u64>, String> {
    let launch = app.state::<Assignments>().launch;
    let found = with(app, false, |s| {
        Ok(s.board(repo)
            .of_run(from_run, launch)
            .map(|a| (a.id, a.level, a.status, a.participants.contains(to))))
    })?;
    match found {
        None => Ok(None),
        Some((id, level, _, _)) if !level.rules().conversations => Err(refuse_relay(
            app,
            id,
            repo,
            &format!("the {level:?} level allows no agent conversations"),
        )),
        Some((id, _, status, _)) if status != spectra_core::assignments::Status::Active => {
            Err(refuse_relay(app, id, repo, "the assignment is not active"))
        }
        Some((id, _, _, false)) => Err(refuse_relay(
            app,
            id,
            repo,
            &format!("{} is not a participant", to.label()),
        )),
        Some((id, ..)) => Ok(Some(id)),
    }
}
