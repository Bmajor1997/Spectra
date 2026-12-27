//! Scoped agent conversations through Relay (Guardian redesign §6–§7).
//!
//! The developer approves a conversation once in Guardian's window. After
//! that, Spectra itself carries each reply to the other agent as a new run:
//! the prompt is built natively (`talk::envelope`), screened by fixed rules,
//! and admitted by Guardian only if it is exactly the turn it prepared. The
//! web page cannot supply or alter a turn's text. Any stop, pause, quarantine,
//! held message, time limit or turn budget ends the conversation.
use std::path::PathBuf;

use serde::Serialize;
use spectra_agents::AgentKind;
use spectra_core::assignments::{Participant, Role};
use spectra_core::guardian::talk::{self, Next, TalkInfo};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::agents::Runs;
use crate::authorization::{Ask, Risk};
use crate::registry::RepoId;
use crate::{guardian, root_of, AppState, CommandError};

fn agent_of(provider: &str) -> AgentKind {
    if provider == "codex" {
        AgentKind::Codex
    } else {
        AgentKind::ClaudeCode
    }
}

fn name(provider: &str) -> &'static str {
    if provider == "codex" {
        "Codex"
    } else {
        "Claude Code"
    }
}

/// Shown to the UI so the turn appears in the recipient's conversation.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct TurnStarted {
    repo_id: RepoId,
    agent: AgentKind,
    slot: u16,
    run_id: u64,
    prompt: String,
    talk: u64,
}

fn revision_key(root: &std::path::Path) -> String {
    // The same form `guardian::assignment` digests for agent runs.
    spectra_core::guardian::digest(format!("{:?}", Some(spectra_core::git::revision(root))))
}

/// Start the turn Guardian prepared. Called from the run-reader thread when a
/// turn ends, and once after the developer approves a conversation.
pub fn start_turn(app: &AppHandle, repo_id: RepoId, root: PathBuf, next: Next) {
    let runs = app.state::<Runs>();
    let agent = agent_of(&next.to.provider);
    let revision = Some(spectra_core::git::revision(&root));
    let mut assignment =
        guardian::assignment(&repo_id, agent, next.to.slot, &revision, next.parent);
    let subject = format!("talk {} → {}", next.talk, talk::label(&next.to));
    let admitted = (|| {
        let gate = runs.gate.lock().map_err(|_| "Guardian unavailable")?;
        let ticket = gate.ticket()?;
        assignment.isolated = !gate.guardian.monitored(repo_id.key());
        let permit = gate
            .guardian
            .request(assignment, &next.prompt, next.resume)?;
        Ok::<_, String>((ticket, permit))
    })();
    let to = Participant {
        provider: next.to.provider.clone(),
        slot: next.to.slot,
    };
    // The assignment the conversation's runs belong to decides whether it may go on.
    // A developer's message in a group carries no run, so no assignment's.
    let within = match next.parent {
        Some(parent) => crate::assignments::talk_allowed(app, repo_id.key(), parent, &to),
        None => Ok(None),
    };
    let started = admitted
        .and_then(|admitted| within.map(|w| (admitted, w)))
        .and_then(|((ticket, permit), within)| {
            let _ = guardian::record(app, "talk-turn", &subject);
            let start = || {
                runs.start(
                    app.clone(),
                    repo_id.clone(),
                    next.to.slot,
                    root,
                    agent,
                    next.prompt.clone(),
                    next.resume,
                    ticket,
                    permit,
                    // Approving a conversation never gives its agents edit access.
                    crate::agents::Access::Settings,
                )
            };
            match within {
                None => start(),
                Some(id) => crate::assignments::linked_start(
                    app,
                    repo_id.key(),
                    id,
                    to,
                    Role::Work,
                    None,
                    start,
                ),
            }
        });
    match started {
        Ok(run_id) => {
            let _ = app.emit(
                "relay-turn",
                TurnStarted {
                    repo_id,
                    agent,
                    slot: next.to.slot,
                    run_id,
                    prompt: next.prompt,
                    talk: next.talk,
                },
            );
        }
        Err(e) => {
            if let Ok(mut gate) = runs.gate.lock() {
                gate.guardian.talk_failed(
                    next.talk,
                    &format!("Guardian did not start the next turn: {e}"),
                );
            }
            let _ = guardian::record(app, "talk-turn-refused", &format!("{subject}: {e}"));
            let _ = app.emit("relay-turn-refused", next.talk);
        }
    }
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenTalk {
    source_run: u64,
    to_slot: u16,
    purpose: String,
    objective: String,
    turns: u8,
}

/// Ask the developer, once, to let two agents talk; then start the first turn.
#[tauri::command]
pub async fn relay_talk_open(
    app: AppHandle,
    state: State<'_, AppState>,
    repo_id: RepoId,
    request: OpenTalk,
) -> Result<u64, CommandError> {
    let root = root_of(&state, &repo_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let runs = app.state::<Runs>();
        let (reply, from, isolated, ticket) = {
            let gate = runs.gate.lock().map_err(|_| "Guardian unavailable")?;
            let reply = gate
                .guardian
                .response(request.source_run)
                .ok_or("That reply is no longer available. Ask again.")?
                .to_owned();
            let from = gate
                .guardian
                .talks_source(request.source_run)
                .ok_or("That reply is no longer available. Ask again.")?;
            (
                reply,
                from,
                !gate.guardian.monitored(repo_id.key()),
                gate.human_epoch(),
            )
        };
        if from.repo != repo_id.key() {
            return Err("That reply belongs to another worktree".to_owned());
        }
        let other = if from.provider == "codex" { "claude-code" } else { "codex" };
        let within = crate::assignments::talk_allowed(
            &app,
            repo_id.key(),
            request.source_run,
            &Participant {
                provider: other.into(),
                slot: request.to_slot,
            },
        )?;
        let to = format!(
            "{}-{:02}",
            if other == "codex" { "CX" } else { "CL" },
            request.to_slot
        );
        let ask = Ask {
            title: "Agent conversation authorization required".into(),
            summary: format!(
                "Spectra is requesting permission to let {} ({}) and {to} ({}) talk for up to {} turns.",
                talk::label(&from),
                name(&from.provider),
                name(other),
                request.turns
            ),
            initiator: "You, from Relay".into(),
            action: format!(
                "Carry replies between the two agents without asking for each message. Purpose: {}. Objective: {}",
                request.purpose, request.objective
            ),
            why: "Each turn starts an agent run, so the conversation as a whole needs your approval.".into(),
            resources: vec![
                format!("Up to {} agent runs in this worktree, one at a time", request.turns),
                if isolated {
                    "Each run is isolated: offline, with no access to your worktree".into()
                } else {
                    "Each run is unsandboxed: the agents' own tools and permission settings apply".into()
                },
            ],
            risk: if isolated { Risk::High } else { Risk::Critical },
            execution: if isolated {
                "Isolated: offline, Linux only.".into()
            } else {
                "Not sandboxed: Guardian monitors the conversation but does not contain the runs.".into()
            },
            privileges: "No new privileges. A message grants no permission: what an agent may do is still decided by its own settings and by Guardian for each operation.".into(),
            approve: format!(
                "Up to {} turns run automatically within 30 minutes. Guardian screens every message and holds the conversation if one looks dangerous. Stop ends it at any time.",
                request.turns
            ),
            deny: "Nothing is sent.".into(),
            policy: "Guardian §6: communication is authorized separately from execution. Any stop, pause or quarantine ends the conversation.".into(),
            quote: Some(reply),
            session: None,
            technical: vec![
                ("Source run".into(), request.source_run.to_string()),
                ("Worktree".into(), root.display().to_string()),
                ("Screening".into(), "Fixed rules in spectra-core guardian::talk::screen".into()),
                (
                    "Assignment".into(),
                    within.map_or("None".into(), |id| {
                        format!("#{id}: Collaborative, both sessions are participants")
                    }),
                ),
            ],
        };
        guardian::record(&app, "talk-request", repo_id.key())?;
        if !guardian::confirm(&app, ask) {
            guardian::record(&app, "talk-denied", repo_id.key())?;
            return Err("Cancelled".into());
        }
        let next = {
            let mut gate = runs.gate.lock().map_err(|_| "Guardian unavailable")?;
            if gate.human_epoch() != ticket {
                return Err("Stop state changed. Ask again.".into());
            }
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or_default();
            gate.guardian.open_talk(
                repo_id.key(),
                request.source_run,
                request.to_slot,
                &request.purpose,
                &request.objective,
                request.turns,
                &revision_key(&root),
                now,
            )?
        };
        let id = next.talk;
        guardian::record(&app, "talk-open", &format!("{id}/{}", repo_id.key()))?;
        start_turn(&app, repo_id, root, next);
        Ok(id)
    })
    .await
    .map_err(|_| CommandError::Internal)?
    .map_err(CommandError::Agent)
}

/// This worktree's conversations.
/// Async, as are all commands that take Guardian's gate (see center.rs).
#[tauri::command]
pub async fn relay_talks(
    runs: State<'_, Runs>,
    repo_id: RepoId,
) -> Result<Vec<TalkInfo>, CommandError> {
    let mut gate = runs.gate.lock().map_err(|_| CommandError::Internal)?;
    Ok(gate.guardian.talks(repo_id.key()))
}

/// End a conversation and stop its current turn. Only reduces what is allowed.
#[tauri::command]
pub async fn relay_talk_stop(
    app: AppHandle,
    runs: State<'_, Runs>,
    repo_id: RepoId,
    talk: u64,
) -> Result<(), CommandError> {
    let current = {
        let mut gate = runs.gate.lock().map_err(|_| CommandError::Internal)?;
        if !gate
            .guardian
            .talks(repo_id.key())
            .iter()
            .any(|t| t.id == talk)
        {
            return Err(CommandError::Agent("No such conversation".into()));
        }
        gate.guardian.end_talk(talk, "Stopped by you").flatten()
    };
    if let Some(run) = current {
        runs.stop(run);
    }
    guardian::record(&app, "talk-stopped", &format!("{talk}/{}", repo_id.key()))
        .map_err(CommandError::Agent)
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Member {
    provider: String,
    slot: u16,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenGroup {
    members: Vec<Member>,
    purpose: String,
    objective: String,
    rounds: u8,
    /// Turns for each agent, in member order; `rounds` each when absent.
    #[serde(default)]
    budgets: Option<Vec<u8>>,
    message: String,
}

fn now_ms() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or_default()
}

/// What the developer is asked before a group's message goes out.
#[allow(clippy::too_many_arguments)]
fn group_ask(
    members: &[String],
    turns: usize,
    isolated: bool,
    purpose: &str,
    objective: &str,
    message: &str,
    root: &std::path::Path,
    continuing: Option<u64>,
) -> Ask {
    Ask {
        title: "Group conversation authorization required".into(),
        summary: format!(
            "Spectra is requesting permission to send your message to {} and let them talk with you for up to {turns} turns.",
            members.join(", ")
        ),
        initiator: "You, from the Communication workspace".into(),
        action: format!(
            "Send your message to {} first, then carry each reply to the agent it names or the next in order, without asking for each message. Purpose: {purpose}. Objective: {objective}",
            members[0]
        ),
        why: "Each turn starts an agent run, so the conversation as a whole needs your approval.".into(),
        resources: vec![
            format!("Up to {turns} agent runs in this worktree, one at a time"),
            if isolated {
                "Each run is isolated: offline, with no access to your worktree".into()
            } else {
                "Each run is unsandboxed: the agents' own tools and permission settings apply".into()
            },
        ],
        risk: if isolated { Risk::High } else { Risk::Critical },
        execution: if isolated {
            "Isolated: offline, Linux only.".into()
        } else {
            "Not sandboxed: Guardian monitors the conversation but does not contain the runs.".into()
        },
        privileges: "No new privileges. A message grants no permission: what an agent may do is still decided by its own settings and by Guardian for each operation.".into(),
        approve: format!(
            "Up to {turns} turns run automatically within 30 minutes. Guardian screens every agent reply and holds the group if one looks dangerous. Stop ends it at any time."
        ),
        deny: "Nothing is sent.".into(),
        policy: "Guardian §6: communication is authorized separately from execution. Any stop, pause or quarantine ends the conversation.".into(),
        quote: Some(message.to_owned()),
        session: None,
        technical: vec![
            ("Agents, in turn order".into(), members.join(", ")),
            (
                "Group".into(),
                continuing.map_or("New".into(), |id| format!("Continuing conversation {id}")),
            ),
            ("Worktree".into(), root.display().to_string()),
            ("Screening".into(), "Fixed rules in spectra-core guardian::talk::screen".into()),
            ("Assignment".into(), "None: group turns are not linked to an assignment".into()),
        ],
    }
}

/// Ask the developer, once, to send their message to a group of agents and
/// let them talk; then start the first turn.
#[tauri::command]
pub async fn relay_group_open(
    app: AppHandle,
    state: State<'_, AppState>,
    repo_id: RepoId,
    request: OpenGroup,
) -> Result<u64, CommandError> {
    let root = root_of(&state, &repo_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let runs = app.state::<Runs>();
        let members: Vec<spectra_core::guardian::Session> = request
            .members
            .iter()
            .map(|m| spectra_core::guardian::Session {
                repo: repo_id.key().to_owned(),
                provider: m.provider.clone(),
                slot: m.slot,
            })
            .collect();
        let budgets = request
            .budgets
            .clone()
            .unwrap_or_else(|| vec![request.rounds; members.len()]);
        let revision = revision_key(&root);
        let (isolated, ticket) = {
            let gate = runs.gate.lock().map_err(|_| "Guardian unavailable")?;
            // Checked before asking, so an invalid request never reaches the dialog.
            gate.guardian.group_check(
                repo_id.key(),
                &members,
                &request.purpose,
                &request.objective,
                &budgets,
                &request.message,
            )?;
            (!gate.guardian.monitored(repo_id.key()), gate.human_epoch())
        };
        let labels: Vec<String> = members.iter().map(talk::label).collect();
        let ask = group_ask(
            &labels,
            budgets.iter().map(|b| *b as usize).sum(),
            isolated,
            &request.purpose,
            request.objective.trim(),
            request.message.trim(),
            &root,
            None,
        );
        guardian::record(&app, "group-request", repo_id.key())?;
        if !guardian::confirm(&app, ask) {
            guardian::record(&app, "group-denied", repo_id.key())?;
            return Err("Cancelled".into());
        }
        let next = {
            let mut gate = runs.gate.lock().map_err(|_| "Guardian unavailable")?;
            if gate.human_epoch() != ticket {
                return Err("Stop state changed. Ask again.".into());
            }
            if revision_key(&root) != revision {
                return Err("The worktree changed while you were deciding. Ask again.".into());
            }
            gate.guardian.open_group(
                repo_id.key(),
                members,
                &request.purpose,
                &request.objective,
                &budgets,
                &request.message,
                &revision,
                now_ms(),
            )?
        };
        let id = next.talk;
        guardian::record(&app, "group-open", &format!("{id}/{}", repo_id.key()))?;
        start_turn(&app, repo_id, root, next);
        Ok(id)
    })
    .await
    .map_err(|_| CommandError::Internal)?
    .map_err(CommandError::Agent)
}

/// Ask the developer, once, to send their next message to an ended group and
/// give it more rounds; then start the first turn.
#[tauri::command]
pub async fn relay_group_continue(
    app: AppHandle,
    state: State<'_, AppState>,
    repo_id: RepoId,
    talk: u64,
    rounds: u8,
    message: String,
) -> Result<(), CommandError> {
    let root = root_of(&state, &repo_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let runs = app.state::<Runs>();
        let revision = revision_key(&root);
        let (info, isolated, ticket) = {
            let mut gate = runs.gate.lock().map_err(|_| "Guardian unavailable")?;
            gate.guardian
                .continue_check(repo_id.key(), talk, rounds, &message, &revision)?;
            let info = gate
                .guardian
                .talks(repo_id.key())
                .into_iter()
                .find(|t| t.id == talk && t.group)
                .ok_or("No such group conversation")?;
            (
                info,
                !gate.guardian.monitored(repo_id.key()),
                gate.human_epoch(),
            )
        };
        let ask = group_ask(
            &info.members,
            rounds as usize * info.members.len(),
            isolated,
            &info.purpose,
            &info.objective,
            message.trim(),
            &root,
            Some(talk),
        );
        guardian::record(&app, "group-request", repo_id.key())?;
        if !guardian::confirm(&app, ask) {
            guardian::record(&app, "group-denied", repo_id.key())?;
            return Err("Cancelled".into());
        }
        let next = {
            let mut gate = runs.gate.lock().map_err(|_| "Guardian unavailable")?;
            if gate.human_epoch() != ticket {
                return Err("Stop state changed. Ask again.".into());
            }
            if revision_key(&root) != revision {
                return Err("The worktree changed while you were deciding. Ask again.".into());
            }
            gate.guardian
                .continue_group(repo_id.key(), talk, rounds, &message, &revision)?
        };
        guardian::record(&app, "group-continue", &format!("{talk}/{}", repo_id.key()))?;
        start_turn(&app, repo_id, root, next);
        Ok(())
    })
    .await
    .map_err(|_| CommandError::Internal)?
    .map_err(CommandError::Agent)
}

/// Ask the developer, once, to add their message to a group that is talking.
/// Each agent receives it with the other messages at its next turn.
#[tauri::command]
pub async fn relay_group_note(
    app: AppHandle,
    state: State<'_, AppState>,
    repo_id: RepoId,
    talk: u64,
    message: String,
) -> Result<(), CommandError> {
    let root = root_of(&state, &repo_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let runs = app.state::<Runs>();
        let (info, ticket) = {
            let mut gate = runs.gate.lock().map_err(|_| "Guardian unavailable")?;
            gate.guardian.note_check(repo_id.key(), talk, &message)?;
            let info = gate
                .guardian
                .talks(repo_id.key())
                .into_iter()
                .find(|t| t.id == talk && t.group)
                .ok_or("No such group conversation")?;
            (info, gate.human_epoch())
        };
        let ask = Ask {
            title: "Add your message to the group".into(),
            summary: format!(
                "Spectra is requesting permission to add your message to the conversation of {}.",
                info.members.join(", ")
            ),
            initiator: "You, from the Communication workspace".into(),
            action: "Give your message to each agent with the other messages at its next turn. It adds no turns.".into(),
            why: "Your messages enter a group only after you approve them, so agents can tell them apart from each other's.".into(),
            resources: vec![format!("The group's remaining turns ({} of {} used)", info.used, info.turns)],
            risk: Risk::Moderate,
            execution: "No new runs: the group's approved turns carry it.".into(),
            privileges: "No new privileges. A message grants no permission.".into(),
            approve: "Each agent receives your message at its next turn. If no turns are left, it is delivered when you carry the group on.".into(),
            deny: "Nothing is added.".into(),
            policy: "Guardian §6: only messages you approved are marked as yours.".into(),
            quote: Some(message.trim().to_owned()),
            session: None,
            technical: vec![
                ("Group".into(), format!("Conversation {talk}")),
                ("Worktree".into(), root.display().to_string()),
            ],
        };
        guardian::record(&app, "group-request", repo_id.key())?;
        if !guardian::confirm(&app, ask) {
            guardian::record(&app, "group-denied", repo_id.key())?;
            return Err("Cancelled".into());
        }
        {
            let mut gate = runs.gate.lock().map_err(|_| "Guardian unavailable")?;
            if gate.human_epoch() != ticket {
                return Err("Stop state changed. Ask again.".into());
            }
            gate.guardian.note_group(repo_id.key(), talk, &message)?;
        }
        guardian::record(&app, "group-note", &format!("{talk}/{}", repo_id.key()))
    })
    .await
    .map_err(|_| CommandError::Internal)?
    .map_err(CommandError::Agent)
}
