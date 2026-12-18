//! Spectra-managed agent runs through the agents' official command-line
//! interfaces.
//!
//! * Claude Code: `claude -p --output-format stream-json --verbose`
//!   (`--resume <session>` to continue a conversation).
//! * Codex: `codex exec --experimental-json --cd <root>`
//!   (`resume <thread>` to continue), as `@openai/codex-sdk` does.
//!
//! A run starts only when the user submits a prompt. The prompt is written to
//! the CLI's stdin, never placed on a command line. Spectra passes no
//! permission, approval or sandbox overrides: each agent applies the user's
//! own configuration, so provider approvals stay exactly as the user set
//! them. Spectra sees only what the documented output stream reports.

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
    next: AtomicU64,
    pub gate: Mutex<crate::interlock::Interlock>,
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
    detail: Option<String>,
}

fn program(agent: AgentKind) -> &'static str {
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

/// Arguments for a run. Never contains the prompt.
pub fn args(agent: AgentKind, root: &Path, resume: Option<&str>) -> Vec<String> {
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
            let version = locate(program(agent)).and_then(|exe| {
                let out = crate::proc::command(&exe)
                    .arg("--version")
                    .stdin(Stdio::null())
                    .output()
                    .ok()?;
                out.status.success().then(|| {
                    String::from_utf8_lossy(&out.stdout)
                        .lines()
                        .next()
                        .unwrap_or("")
                        .trim()
                        .chars()
                        .take(80)
                        .collect()
                })
            });
            Availability {
                agent,
                found: version.is_some(),
                version,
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
        let guard = self.gate.lock().map_err(|_| "Agent lock failed")?;
        guard.check(ticket)?;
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
        let mut child = crate::proc::command(&exe)
            .args(args(agent, &root, resume.as_deref()))
            .current_dir(&root)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("could not start {}: {e}", program(agent)))?;
        let mut stdin = child.stdin.take().ok_or("no stdin")?;
        let stdout = child.stdout.take().ok_or("no stdout")?;
        let stderr = child.stderr.take().ok_or("no stderr")?;
        let err_tail = std::thread::spawn(move || stderr_tail(stderr));
        let run_id = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        let child = Arc::new(Mutex::new(ManagedChild::new(child)));
        self.children
            .lock()
            .map_err(|_| "internal error")?
            .insert(run_id, child.clone());

        drop(guard);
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
            return Err(format!("could not send the prompt: {error}"));
        }
        drop(stdin);
        let resume_map = self.resume.clone();
        std::thread::spawn(move || {
            let provisional = format!("spectra-run-{run_id}");
            let mut parser = match agent {
                AgentKind::ClaudeCode => Parser::Claude(ClaudeStreamParser::new(provisional)),
                AgentKind::Codex => Parser::Codex(CodexStreamParser::new(provisional)),
            };
            let mut failed = false;
            for line in BufReader::new(stdout).lines() {
                let Ok(line) = line else { break };
                for event in parser.parse(&line) {
                    failed |= matches!(event.kind, EventKind::TurnFailed { .. });
                    let rel_path = match &event.kind {
                        EventKind::FileTouched { path, .. } => rel_path(&root, path),
                        _ => None,
                    };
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
            // Never hold the child lock while waiting for a process that closed
            // stdout early. Stop and app shutdown both need access to it.
            let (status, stopped) = loop {
                let result = child.lock().unwrap_or_else(|err| err.into_inner()).poll();
                if let Some(done) = result {
                    break done;
                }
                std::thread::sleep(std::time::Duration::from_millis(50));
            };
            let tail = err_tail.join().unwrap_or_default();
            let ok = !stopped && !failed && status.is_some_and(|s| s.success());
            let detail = (!ok && !tail.is_empty()).then_some(tail);
            let _ = app.emit(
                "agent-run-ended",
                RunEnded {
                    run_id,
                    slot,
                    repo_id,
                    agent,
                    ok,
                    stopped,
                    detail,
                },
            );
            if let Some(runs) = app_runs(&app) {
                if let Ok(mut m) = runs.children.lock() {
                    m.remove(&run_id);
                }
            }
        });
        Ok(run_id)
    }

    pub fn shutdown(&self) {
        let active = std::mem::take(&mut *self.children.lock().unwrap_or_else(|e| e.into_inner()));
        for child in active.into_values() {
            child.lock().unwrap_or_else(|e| e.into_inner()).interrupt();
        }
    }

    /// Stop a run Spectra started (the user pressed Stop).
    pub fn stop(&self, run_id: u64) -> bool {
        let child = self
            .children
            .lock()
            .ok()
            .and_then(|m| m.get(&run_id).cloned());
        child.is_some_and(|c| c.lock().map(|mut c| c.interrupt()).unwrap_or(false))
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
    fn arguments_never_carry_the_prompt_or_overrides() {
        let root = Path::new("/repo");
        let c = args(AgentKind::ClaudeCode, root, None);
        assert_eq!(c, ["-p", "--output-format", "stream-json", "--verbose"]);
        let x = args(AgentKind::Codex, root, Some("th_1"));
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
            args(AgentKind::ClaudeCode, root, Some("x; rm -rf /")).len(),
            4
        );
        assert_eq!(args(AgentKind::Codex, root, Some("--sandbox")).len(), 4);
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
