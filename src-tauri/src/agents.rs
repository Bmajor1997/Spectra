//! Spectra-managed agent runs through the agents' official command-line
//! interfaces.
//!
//! * Claude Code: `claude -p --output-format stream-json --verbose`
//!   (`--resume <session>` to continue a conversation).
//! * Codex: `codex exec --experimental-json --cd <root>`
//!   (`resume <thread>` to continue), as `@openai/codex-sdk` does.
//!
//! A run starts only when the user submits a prompt. The prompt is written to
//! the CLI's stdin, never placed on a command line. By default Spectra passes
//! no permission, approval or sandbox setting: each agent applies the user's
//! own configuration. Print mode cannot ask, so an agent with default settings
//! is refused its edits; the developer can allow one run to edit files
//! ([`Access::Edit`]), which Guardian's window names before it is approved.
//! Spectra sees only what the documented output stream reports.

use crate::proc::ManagedChild;
use crate::registry::RepoId;
use serde::Serialize;
use spectra_agents::claude_stream::ClaudeStreamParser;
use spectra_agents::codex::CodexStreamParser;
use spectra_agents::{AgentEvent, AgentKind, EventKind};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter};

/// Longest prompt Spectra will forward (characters).
pub const MAX_PROMPT: usize = 32_000;

type ResumeMap = HashMap<(RepoId, AgentKind, u16), Resume>;

#[derive(Default)]
pub struct Runs {
    pub(crate) next: AtomicU64,
    pub(crate) cells: Mutex<HashMap<u64, Arc<crate::execution::Flight>>>,
    pub gate: Mutex<crate::interlock::Interlock>,
    pub(crate) cloud_dialog: Mutex<()>,
    pub(crate) children: Mutex<HashMap<u64, Arc<Mutex<ManagedChild>>>>,
    /// Conversation to continue, per repository, agent and session.
    resume: Arc<Mutex<ResumeMap>>,
}

/// The session to continue, and which conversation it belongs to. "New
/// conversation" starts a new generation; a run started in an earlier one
/// (still running when the user reset) can no longer restore its session.
#[derive(Default, Clone, Debug, PartialEq)]
struct Resume {
    generation: u64,
    session: Option<String>,
}

impl Resume {
    fn reset(&mut self) {
        self.generation += 1;
        self.session = None;
    }

    /// Record a run's session, only if the run belongs to this generation.
    fn record(&mut self, generation: u64, session: String) -> bool {
        if generation != self.generation {
            return false;
        }
        self.session = Some(session);
        true
    }
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Availability {
    pub agent: AgentKind,
    pub found: bool,
    pub version: Option<String>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct RunEvent {
    run_id: u64,
    repo_id: RepoId,
    slot: u16,
    event: AgentEvent,
    /// Repository-relative path for file events inside the repository.
    rel_path: Option<String>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct RunEnded {
    run_id: u64,
    repo_id: RepoId,
    slot: u16,
    agent: AgentKind,
    ok: bool,
    stopped: bool,
    /// The CLI refused some of what the agent tried, so its work may be missing.
    refused: bool,
    detail: Option<String>,
}

pub fn program(agent: AgentKind) -> &'static str {
    match agent {
        AgentKind::ClaudeCode => "claude",
        AgentKind::Codex => "codex",
    }
}

/// Find an executable on PATH. On Windows, npm installs `.cmd` shims, which
/// `Command::new("codex")` would not find by itself.
pub fn locate(name: &str) -> Option<PathBuf> {
    let exts: &[&str] = if cfg!(windows) {
        &["exe", "cmd", "bat"]
    } else {
        &[""]
    };
    let path = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path) {
        if !dir.is_absolute() {
            continue;
        }
        for ext in exts {
            let p = if ext.is_empty() {
                dir.join(name)
            } else {
                dir.join(format!("{name}.{ext}"))
            };
            if p.is_file() {
                return Some(p);
            }
        }
    }
    None
}

/// Session / thread ids come from the agent's own output; only a conservative
/// character set is ever passed back as an argument.
pub fn safe_id(id: &str) -> bool {
    // Must not start with '-', or the CLI would read it as an option.
    id.len() <= 128
        && id.chars().next().is_some_and(|c| c.is_ascii_alphanumeric())
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// What one run may do to files, from the approval the developer gave for it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Access {
    /// The user's own CLI settings decide; Spectra passes nothing.
    Settings,
    /// Launched read-only, and stopped if it reports changing a file.
    ReadOnly,
    /// The developer allowed this run to edit files in the repository.
    Edit,
}

impl Access {
    /// Read-only always wins. What another agent wrote never brings edit access.
    pub fn of(read_only: bool, may_edit: bool, relayed: bool) -> Self {
        match (read_only, may_edit && !relayed) {
            (true, _) => Access::ReadOnly,
            (false, true) => Access::Edit,
            (false, false) => Access::Settings,
        }
    }

    /// Whether refused actions mean that work may be missing. A read-only run is meant to be refused changes.
    fn work_missing(self, refused: bool) -> bool {
        refused && self != Access::ReadOnly
    }

    /// The CLI's own documented setting for it.
    pub fn args(self, agent: AgentKind) -> &'static [&'static str] {
        match (self, agent) {
            (Access::Settings, _) => &[],
            (Access::ReadOnly, AgentKind::ClaudeCode) => &["--permission-mode", "plan"],
            (Access::ReadOnly, AgentKind::Codex) => &["--sandbox", "read-only"],
            (Access::Edit, AgentKind::ClaudeCode) => &["--permission-mode", "acceptEdits"],
            (Access::Edit, AgentKind::Codex) => &["--sandbox", "workspace-write"],
        }
    }
}

/// Command-line arguments for one run. Never contains the prompt.
pub fn args(agent: AgentKind, root: &Path, resume: Option<&str>, access: Access) -> Vec<String> {
    let resume = resume.filter(|r| safe_id(r));
    let mut a: Vec<String> = match agent {
        AgentKind::ClaudeCode => ["-p", "--output-format", "stream-json", "--verbose"]
            .map(String::from)
            .to_vec(),
        AgentKind::Codex => vec![
            "exec".into(),
            "--experimental-json".into(),
            "--cd".into(),
            root.to_string_lossy().into_owned(),
        ],
    };
    a.extend(access.args(agent).iter().map(|s| (*s).to_owned()));
    if let Some(r) = resume {
        match agent {
            AgentKind::ClaudeCode => a.extend(["--resume".into(), r.into()]),
            AgentKind::Codex => a.extend(["resume".into(), r.into(), "-".into()]),
        }
    }
    a
}

pub fn availability() -> Vec<Availability> {
    [AgentKind::ClaudeCode, AgentKind::Codex]
        .into_iter()
        .map(|agent| {
            // Discovery must never execute a program just because it is on PATH.
            let found = locate(program(agent)).is_some();
            Availability {
                agent,
                found,
                version: None,
            }
        })
        .collect()
}

/// Map a path an agent reported to a repository-relative one, if it is inside the root.
pub fn rel_path(root: &Path, reported: &str) -> Option<String> {
    let p = Path::new(reported);
    let rel = if p.is_absolute() {
        spectra_core::security::to_rel(root, p).or_else(|| {
            // The agent may report a non-canonical spelling of the root.
            let canon = p
                .parent()
                .and_then(|d| d.canonicalize().ok())?
                .join(p.file_name()?);
            spectra_core::security::to_rel(root, &canon)
        })?
    } else {
        spectra_core::security::normalize_rel(reported).ok()?
    };
    (!rel.is_empty()).then_some(rel)
}

/// Longest an agent run may take, in minutes.
pub const RUN_MINUTES: u64 = 15;
/// Most output an agent run may write, in bytes.
pub const STDOUT_LIMIT: u64 = 8 * 1024 * 1024;
pub const STDERR_LIMIT: u64 = 2 * 1024 * 1024;

enum Parser {
    Claude(ClaudeStreamParser),
    Codex(CodexStreamParser),
}

impl Parser {
    fn parse(&mut self, line: &str) -> Vec<AgentEvent> {
        match self {
            Parser::Claude(p) => p.parse_line(line),
            Parser::Codex(p) => p.parse_line(line),
        }
    }
    fn conversation(&self) -> Option<String> {
        match self {
            Parser::Claude(p) => p.session_id().map(str::to_string),
            Parser::Codex(p) => p.thread_id().map(str::to_string),
        }
    }
    /// A change Codex reported as not applied, and did not make later.
    fn unapplied(&self) -> bool {
        matches!(self, Parser::Codex(p) if p.unapplied())
    }
}

fn stderr_tail(mut stream: impl Read) -> String {
    let mut end = std::collections::VecDeque::new();
    let mut chunk = [0u8; 4096];
    while let Ok(n) = stream.read(&mut chunk) {
        if n == 0 {
            break;
        }
        end.extend(&chunk[..n]);
        let excess = end.len().saturating_sub(800 * 4);
        end.drain(..excess);
    }
    let text = String::from_utf8_lossy(end.make_contiguous());
    text.chars()
        .skip(text.chars().count().saturating_sub(800))
        .collect::<String>()
        .trim()
        .to_string()
}

impl Runs {
    pub fn forget_conversation(&self, repo: &RepoId, agent: AgentKind, slot: u16) {
        if let Ok(mut m) = self.resume.lock() {
            m.entry((repo.clone(), agent, slot)).or_default().reset();
        }
    }

    /// Start an approved run. A run that cannot start after its approval is
    /// added to the activity timeline with the reason.
    #[expect(
        clippy::too_many_arguments,
        reason = "native run includes an independent session address"
    )]
    pub fn start(
        &self,
        app: AppHandle,
        repo_id: RepoId,
        slot: u16,
        root: PathBuf,
        agent: AgentKind,
        prompt: String,
        continue_conversation: bool,
        ticket: u64,
        permit: spectra_core::guardian::Permit,
        access: Access,
    ) -> Result<u64, String> {
        let (repo, who) = (
            repo_id.key().to_owned(),
            crate::timeline::label(&permit.assignment().session.provider, slot),
        );
        let result = self.start_approved(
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
        );
        if let Err(why) = &result {
            crate::timeline::record(
                &app,
                &repo,
                spectra_core::timeline::Entry::new(
                    crate::timeline::now(),
                    "Agent",
                    "launch-failed",
                    "Not started",
                    "low",
                    &who,
                    spectra_core::timeline::Source::Observed,
                    why,
                ),
            );
        }
        result
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "native run includes an independent session address"
    )]
    fn start_approved(
        &self,
        app: AppHandle,
        repo_id: RepoId,
        slot: u16,
        root: PathBuf,
        agent: AgentKind,
        prompt: String,
        continue_conversation: bool,
        ticket: u64,
        permit: spectra_core::guardian::Permit,
        access: Access,
    ) -> Result<u64, String> {
        if !(1..=999).contains(&slot) {
            return Err("invalid session".into());
        }
        let prompt = prompt.trim();
        if prompt.is_empty() {
            return Err("the prompt is empty".into());
        }
        if prompt.chars().count() > MAX_PROMPT {
            return Err(format!("the prompt is longer than {MAX_PROMPT} characters"));
        }
        let exe = locate(program(agent)).ok_or_else(|| {
            format!(
                "{} was not found on PATH; install it and sign in with its own CLI first",
                program(agent)
            )
        })?;
        let exe = exe
            .canonicalize()
            .map_err(|_| "Cannot verify executable location")?;
        if exe.starts_with(&root) {
            return Err("Refusing repository-local agent executable".into());
        }
        let assignment = permit.assignment().clone();
        let isolated = assignment.isolated;
        let mut command = if isolated {
            spectra_core::guardian::isolation::offline(&exe)?
        } else {
            let mut cmd = crate::proc::command(&exe);
            cmd.current_dir(&root).env(crate::observe::MANAGED, "1");
            cmd
        };
        let mut guard = self.gate.lock().map_err(|_| "Agent lock failed")?;
        guard.check(ticket)?;
        let run_id = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        let subject = format!("{run_id}/{assignment:?}");
        guard
            .guardian
            .admit(run_id, permit, prompt, continue_conversation)?;
        if let Err(err) = guard.guardian.journal.append(
            if assignment.parent.is_some() {
                "relay-approved"
            } else {
                "launch-approved"
            },
            &subject,
        ) {
            guard.guardian.finish(run_id, false, vec![]);
            return Err(err);
        }
        if !continue_conversation {
            self.forget_conversation(&repo_id, agent, slot);
        }
        let current = self
            .resume
            .lock()
            .ok()
            .and_then(|m| m.get(&(repo_id.clone(), agent, slot)).cloned())
            .unwrap_or_default();
        let generation = current.generation;
        let resume = current.session.filter(|_| continue_conversation);
        // Its own process group / tree, so Stop ends the agent's tool subprocesses too.
        let mut child = command
            .args(args(
                agent,
                if isolated { Path::new("/work") } else { &root },
                resume.as_deref(),
                access,
            ))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .inspect(crate::proc::guard)
            .map_err(|e| {
                guard.guardian.finish(run_id, false, vec![]);
                format!("could not start {}: {e}", program(agent))
            })?;
        crate::usage::started(
            &app,
            run_id,
            repo_id.key(),
            crate::timeline::label(&assignment.session.provider, slot),
            agent,
            &child,
        );
        let mut stdin = child.stdin.take().ok_or("no stdin")?;
        let stdout = child.stdout.take().ok_or("no stdout")?;
        let stderr = child.stderr.take().ok_or("no stderr")?;
        let error_app = app.clone();
        let err_tail = std::thread::spawn(move || {
            let mut stream = stderr.take(STDERR_LIMIT);
            let text = stderr_tail(&mut stream);
            if stream.limit() == 0 {
                contain(&error_app, run_id, "stderr limit");
            }
            if spectra_core::guardian::sensitive(&text) {
                "[sensitive diagnostic removed]".to_owned()
            } else {
                text
            }
        });
        let child = Arc::new(Mutex::new(ManagedChild::new(child)));
        self.children
            .lock()
            .map_err(|_| "internal error")?
            .insert(run_id, child.clone());

        drop(guard);
        let monitor = app.clone();
        let tracked = Arc::downgrade(&child);
        std::thread::spawn(move || {
            for second in 0..RUN_MINUTES * 60 {
                std::thread::sleep(std::time::Duration::from_secs(1));
                if tracked.strong_count() == 0 {
                    return;
                }
                // Measured every two seconds; the ceiling is read each time,
                // so a change applies to runs already going.
                if second % 2 == 1 {
                    let ceiling = app_runs(&monitor)
                        .and_then(|r| r.gate.lock().ok().map(|g| g.guardian.memory_ceiling_mib()))
                        .unwrap_or(0);
                    if crate::usage::sample(&monitor, run_id, ceiling) {
                        contain(&monitor, run_id, "Memory ceiling exceeded");
                        return;
                    }
                }
            }
            contain(&monitor, run_id, "15 minute timeout");
        });
        if let Err(error) = stdin
            .write_all(prompt.as_bytes())
            .and_then(|_| stdin.flush())
        {
            drop(stdin);
            self.stop(run_id);
            if let Ok(mut c) = child.lock() {
                let _ = c.wait();
            }
            if let Ok(mut map) = self.children.lock() {
                map.remove(&run_id);
            }
            if let Ok(mut gate) = self.gate.lock() {
                gate.guardian.finish(run_id, false, vec![]);
            }
            crate::usage::ended(&app, run_id, "failed");
            return Err(format!("could not send the prompt: {error}"));
        }
        drop(stdin);
        let resume_map = self.resume.clone();
        let (turn_repo, turn_root) = (repo_id.clone(), root.clone());
        // Isolated runs see the repository copy at /work and report paths there.
        let reported_root = if isolated {
            PathBuf::from("/work")
        } else {
            root.clone()
        };
        let mut reports = crate::timeline::RunReports::new(
            repo_id.key(),
            run_id,
            crate::timeline::label(&assignment.session.provider, slot),
        );
        std::thread::spawn(move || {
            let provisional = format!("spectra-run-{run_id}");
            let mut parser = match agent {
                AgentKind::ClaudeCode => Parser::Claude(ClaudeStreamParser::new(provisional)),
                AgentKind::Codex => Parser::Codex(CodexStreamParser::new(provisional)),
            };
            let mut failed = false;
            let mut stopped_for_write = false;
            // Claude Code lists what it refused. The Codex parser knows which patches were never applied.
            let mut denied = false;
            let mut receipts = Vec::new();
            // The last reply, carried to the other agent if this run is a conversation turn.
            let mut last: Option<String> = None;
            let mut output = BufReader::new(stdout);
            let mut total = 0;
            let mut count = 0;
            'output: loop {
                let mut line = String::new();
                let read = (&mut output).take(262145).read_line(&mut line);
                if matches!(read, Ok(0)) {
                    break;
                }
                total += line.len();
                count += 1;
                crate::usage::output(&app, run_id, total as u64);
                if let Some(r) = spectra_core::usage::reported(line.trim_end()) {
                    crate::usage::reported(&app, run_id, r);
                }
                if read.is_err()
                    || line.len() > 262144
                    || total as u64 > STDOUT_LIMIT
                    || count > 20000
                {
                    failed = true;
                    contain(&app, run_id, "Malformed or excessive stdout");
                    break;
                }
                for event in parser.parse(line.trim_end()) {
                    if let EventKind::AgentMessage { text } = &event.kind {
                        if receipts.len() < 64
                            && spectra_core::guardian::unsafe_text(text).is_none()
                        {
                            receipts.push(spectra_core::guardian::digest(text));
                        }
                        if !text.trim().is_empty() {
                            last = Some(text.clone());
                        }
                    }
                    if let EventKind::AgentMessage { text } = &event.kind {
                        // Withheld by the timeline itself if it looks sensitive.
                        reports.message(&app, text);
                    }
                    let found = match &event.kind {
                        EventKind::AgentMessage { text } => {
                            spectra_core::guardian::unsafe_text(text)
                        }
                        _ => None,
                    }
                    .or_else(|| {
                        spectra_core::guardian::unsafe_text(
                            &serde_json::to_string(&event.kind).unwrap_or_default(),
                        )
                    });
                    if let Some(found) = found {
                        failed = true;
                        contain(
                            &app,
                            run_id,
                            &format!("The agent's output contains {found}"),
                        );
                        break 'output;
                    }
                    failed |= matches!(event.kind, EventKind::TurnFailed { .. });
                    match &event.kind {
                        EventKind::PermissionDenied { .. } => denied = true,
                        _ => {}
                    }
                    let rel_path = match &event.kind {
                        EventKind::FileTouched { path, .. } => rel_path(&reported_root, path),
                        _ => None,
                    };
                    if let EventKind::FileTouched { op, .. } = &event.kind {
                        if op.is_mutation() {
                            reports.file(&app, *op, rel_path.as_deref());
                        }
                    }
                    if matches!(&event.kind, EventKind::FileTouched { op, .. } if op.is_mutation())
                    {
                        // Assignment scope: recorded and journaled, not prevented.
                        crate::assignments::touched(
                            &app,
                            repo_id.key(),
                            run_id,
                            rel_path.as_deref(),
                        );
                        if access == Access::ReadOnly && !stopped_for_write {
                            // The CLI was launched read-only; stop it on the first reported write.
                            stopped_for_write = true;
                            // A read-only run that wrote never counts as a success.
                            failed = true;
                            if let Some(runs) = app_runs(&app) {
                                if let Ok(mut gate) = runs.gate.lock() {
                                    let _ = gate.guardian.journal.append(
                                        "read-only-write",
                                        &format!(
                                            "{subject} wrote {}",
                                            rel_path
                                                .as_deref()
                                                .unwrap_or("(outside the repository)")
                                        ),
                                    );
                                }
                                runs.stop(run_id);
                            }
                        }
                    }
                    let _ = app.emit(
                        "agent-event",
                        RunEvent {
                            run_id,
                            slot,
                            repo_id: repo_id.clone(),
                            event,
                            rel_path,
                        },
                    );
                }
                if let (Some(c), Ok(mut m)) = (parser.conversation(), resume_map.lock()) {
                    m.entry((repo_id.clone(), agent, slot))
                        .or_default()
                        .record(generation, c);
                }
            }
            drop(output);
            reports.finish(&app);
            // A last measurement while the processes may still be there.
            crate::usage::sample(&app, run_id, 0);
            let (status, stopped, tail) = crate::proc::finish_run(&child, err_tail);
            let ok = !stopped && !failed && status.is_some_and(|s| s.success());
            let refused = access.work_missing(denied || parser.unapplied());
            crate::usage::ended(
                &app,
                run_id,
                if stopped {
                    "stopped"
                } else if ok && refused {
                    "incomplete"
                } else if ok {
                    "completed"
                } else {
                    "failed"
                },
            );
            let detail = (!ok && !tail.is_empty()).then_some(tail);
            let mut next = None;
            if let Some(runs) = app_runs(&app) {
                if let Ok(mut gate) = runs.gate.lock() {
                    next = gate.guardian.finish_with(run_id, ok, receipts, last);
                    let _ = gate.guardian.journal.append(
                        if stopped {
                            "interrupt-exit"
                        } else if ok && refused {
                            "process-incomplete"
                        } else if ok {
                            "process-success"
                        } else {
                            "process-failed"
                        },
                        &subject,
                    );
                }
            }
            crate::assignments::run_ended(
                &app,
                repo_id.key(),
                run_id,
                if stopped {
                    spectra_core::assignments::Outcome::Stopped
                } else if ok && refused {
                    spectra_core::assignments::Outcome::Incomplete
                } else if ok {
                    spectra_core::assignments::Outcome::Succeeded
                } else {
                    spectra_core::assignments::Outcome::Failed
                },
            );
            let _ = app.emit(
                "agent-run-ended",
                RunEnded {
                    run_id,
                    slot,
                    repo_id,
                    agent,
                    ok,
                    stopped,
                    refused: ok && refused,
                    detail,
                },
            );
            if let Some(runs) = app_runs(&app) {
                if let Ok(mut m) = runs.children.lock() {
                    m.remove(&run_id);
                }
            }
            // A conversation turn ended: carry the reply to the other agent.
            if let Some(next) = next {
                crate::talks::start_turn(&app, turn_repo, turn_root, next);
            }
        });
        Ok(run_id)
    }

    pub fn shutdown(&self) -> Result<(), String> {
        self.gate.lock().unwrap_or_else(|e| e.into_inner()).pause();
        let cells: Vec<_> = self
            .cells
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .values()
            .cloned()
            .collect();
        for cell in &cells {
            cell.cancel();
        }
        let active = std::mem::take(&mut *self.children.lock().unwrap_or_else(|e| e.into_inner()));
        for child in active.into_values() {
            child.lock().unwrap_or_else(|e| e.into_inner()).interrupt();
        }
        let failures: Vec<_> = cells.iter().filter_map(|c| c.cleanup().err()).collect();
        if failures.is_empty() {
            Ok(())
        } else {
            Err(failures.join("\n"))
        }
    }

    /// Stop a run Spectra started (the user pressed Stop).
    pub fn stop(&self, run_id: u64) -> bool {
        if let Some(cell) = self.cells.lock().ok().and_then(|m| m.get(&run_id).cloned()) {
            return cell.cancel();
        }
        let child = self
            .children
            .lock()
            .ok()
            .and_then(|m| m.get(&run_id).cloned());
        child.is_some_and(|c| c.lock().map(|mut c| c.interrupt()).unwrap_or(false))
    }
}

fn contain(app: &AppHandle, id: u64, why: &str) {
    if let Some(runs) = app_runs(app) {
        if let Ok(mut lock) = runs.gate.lock() {
            if let Some(session) = lock.guardian.incident(id, why) {
                let affected = lock.guardian.active(&session.repo);
                let _ = lock.guardian.journal.append("hold-high", &session.repo);
                let _ = lock
                    .guardian
                    .journal
                    .append("quarantine", &format!("{id}/{session:?}"));
                drop(lock);
                for other in affected {
                    runs.stop(other);
                }
                runs.forget_conversation(
                    &RepoId::from_key(session.repo),
                    if session.provider == "codex" {
                        AgentKind::Codex
                    } else {
                        AgentKind::ClaudeCode
                    },
                    session.slot,
                );
            }
        }
        runs.stop(id);
    }
}

fn app_runs(app: &AppHandle) -> Option<tauri::State<'_, Runs>> {
    use tauri::Manager;
    app.try_state::<Runs>()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn long_stderr_retains_only_the_last_characters() {
        let text = format!("{}final", "🟢".repeat(100_000));
        let end = stderr_tail(text.as_bytes());
        assert_eq!(end.chars().count(), 800);
        assert!(end.ends_with("final"));
    }

    #[test]
    fn a_read_only_run_that_is_refused_changes_misses_nothing() {
        assert!(!Access::ReadOnly.work_missing(true));
        for access in [Access::Settings, Access::Edit] {
            assert!(access.work_missing(true));
            assert!(!access.work_missing(false));
        }
    }

    #[test]
    fn arguments_never_carry_the_prompt_or_overrides() {
        let root = Path::new("/repo");
        let c = args(AgentKind::ClaudeCode, root, None, Access::Settings);
        assert_eq!(c, ["-p", "--output-format", "stream-json", "--verbose"]);
        let x = args(AgentKind::Codex, root, Some("th_1"), Access::Settings);
        assert_eq!(
            x,
            [
                "exec",
                "--experimental-json",
                "--cd",
                "/repo",
                "resume",
                "th_1",
                "-"
            ]
        );
        for a in c.iter().chain(&x) {
            for banned in [
                "dangerously",
                "bypass",
                "approval",
                "sandbox",
                "permission",
                "full-auto",
                "yolo",
            ] {
                assert!(!a.contains(banned), "{a}");
            }
        }
    }

    #[test]
    fn read_only_runs_add_only_the_clis_own_read_only_setting() {
        let root = Path::new("/repo");
        assert_eq!(
            args(AgentKind::ClaudeCode, root, None, Access::ReadOnly),
            [
                "-p",
                "--output-format",
                "stream-json",
                "--verbose",
                "--permission-mode",
                "plan"
            ]
        );
        assert_eq!(
            args(AgentKind::Codex, root, Some("th_1"), Access::ReadOnly),
            [
                "exec",
                "--experimental-json",
                "--cd",
                "/repo",
                "--sandbox",
                "read-only",
                "resume",
                "th_1",
                "-"
            ]
        );
    }

    #[test]
    fn an_edit_run_allows_edits_and_nothing_wider() {
        let root = Path::new("/repo");
        let claude = args(AgentKind::ClaudeCode, root, Some("s1"), Access::Edit);
        assert_eq!(
            claude[4..],
            ["--permission-mode", "acceptEdits", "--resume", "s1"]
        );
        let codex = args(AgentKind::Codex, root, None, Access::Edit);
        assert_eq!(codex[4..], ["--sandbox", "workspace-write"]);
        for a in claude.iter().chain(&codex) {
            for banned in ["dangerously", "bypass", "full-access", "yolo"] {
                assert!(!a.contains(banned), "{a}");
            }
        }
    }

    #[test]
    fn only_the_developers_own_choice_gives_edit_access() {
        assert_eq!(Access::of(false, true, false), Access::Edit);
        assert_eq!(Access::of(false, false, false), Access::Settings);
        // A message from another agent never brings it, and read-only wins.
        assert_eq!(Access::of(false, true, true), Access::Settings);
        assert_eq!(Access::of(true, true, false), Access::ReadOnly);
        assert_eq!(Access::of(true, false, true), Access::ReadOnly);
    }

    #[test]
    fn a_reset_conversation_is_not_restored_by_a_run_still_going() {
        let mut r = Resume::default();
        let before = r.generation;
        assert!(r.record(before, "s1".into()));
        r.reset();
        assert_eq!(r.session, None);
        // The run started before the reset reports its session again.
        assert!(!r.record(before, "s1".into()));
        assert_eq!(r.session, None);
        // A run started after the reset is recorded.
        assert!(r.record(r.generation, "s2".into()));
        assert_eq!(r.session.as_deref(), Some("s2"));
    }

    #[test]
    fn unsafe_resume_ids_are_dropped() {
        let root = Path::new("/repo");
        assert_eq!(
            args(
                AgentKind::ClaudeCode,
                root,
                Some("x; rm -rf /"),
                Access::Settings
            )
            .len(),
            4
        );
        assert_eq!(
            args(AgentKind::Codex, root, Some("--sandbox"), Access::Settings).len(),
            4
        );
        assert!(safe_id("0f3c-ab_9"));
        assert!(!safe_id(""));
        assert!(!safe_id(&"a".repeat(129)));
        assert!(!safe_id("-x"));
    }

    #[test]
    fn reported_paths_map_into_the_repository_only() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        std::fs::create_dir(root.join("src")).unwrap();
        let inside = root.join("src").join("a.ts");
        assert_eq!(
            rel_path(&root, inside.to_str().unwrap()).as_deref(),
            Some("src/a.ts")
        );
        assert_eq!(rel_path(&root, "src/a.ts").as_deref(), Some("src/a.ts"));
        assert_eq!(rel_path(&root, "../outside.ts"), None);
        assert_eq!(rel_path(&root, "/etc/passwd"), None);
        assert_eq!(rel_path(&root, root.to_str().unwrap()), None);
    }
}
