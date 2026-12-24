//! Observing Claude Code and Codex sessions started outside Spectra (master
//! brief §27), through the agents' documented lifecycle hooks.
//!
//! - **Observation only.** A hook runs `spectra --observe-relay <agent>`,
//!   which forwards the hook's JSON to this Spectra over 127.0.0.1 with a
//!   per-launch token and prints nothing, so it never answers a permission
//!   question or changes what the agent does. Spectra cannot pause, stop or
//!   restrict these sessions, and Guardian does not control them.
//! - **Nothing is installed silently.** [`plan`] shows the exact change to the
//!   agent's settings file; [`apply`] writes it only if the file is unchanged
//!   since that review and Guardian's native dialog approves it (asked every
//!   time). Removal takes out only Spectra's own entries.
//! - **Little is kept.** Hook payloads (prompts, tool inputs, file contents)
//!   are parsed and dropped. The web view gets the event type, the agent, the
//!   session, and a repository-relative path; the session list keeps a short
//!   description (a tool name and path, or a command's program name only).
//!   The transcript path the hooks send is ignored.
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::{Ipv4Addr, TcpListener, TcpStream},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, AtomicUsize, Ordering},
        Mutex,
    },
    time::Duration,
};

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use spectra_agents::{claude::parse_hook_for, AgentEvent, AgentKind, EventKind, FileOp};
use tauri::{AppHandle, Emitter, Manager};

use crate::registry::RepoId;

/// The argument that makes the Spectra executable a hook relay.
pub const RELAY_FLAG: &str = "--observe-relay";
/// Set for the agents Spectra starts, and so for their hooks. Their runs are
/// followed where they are started: the relay does not report them as sessions
/// that were started outside.
pub const MANAGED: &str = "SPECTRA_MANAGED";
/// Spectra's bundle identifier: its local data folder's name.
const IDENTIFIER: &str = "dev.spectra.desktop";
const HEADER: &str = "SPECTRA-OBSERVE/1";
/// Largest hook payload accepted (a Write's file content is in it).
const MAX_BODY: usize = 8 * 1024 * 1024;
const MAX_SESSIONS: usize = 200;
/// Connections handled at once; more are closed unread.
const MAX_CONNECTIONS: usize = 16;

/// The user's home folder.
fn home() -> Option<PathBuf> {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
}

fn absolute_var(name: &str) -> Option<PathBuf> {
    std::env::var_os(name)
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
}

/// Spectra's local data folder, found the same way by the app and by the
/// relay (which runs without Tauri).
fn data_dir() -> Option<PathBuf> {
    let base = if cfg!(windows) {
        absolute_var("LOCALAPPDATA")
    } else if cfg!(target_os = "macos") {
        home().map(|h| h.join("Library/Application Support"))
    } else {
        absolute_var("XDG_DATA_HOME").or_else(|| home().map(|h| h.join(".local/share")))
    }?;
    Some(base.join(IDENTIFIER))
}

fn endpoint_file() -> Option<PathBuf> {
    data_dir().map(|d| d.join("observe.json"))
}

#[derive(Serialize, Deserialize)]
struct Endpoint {
    version: u32,
    port: u16,
    token: String,
}

fn agent_name(agent: AgentKind) -> &'static str {
    match agent {
        AgentKind::ClaudeCode => "claude-code",
        AgentKind::Codex => "codex",
    }
}

fn agent_from(name: &str) -> Option<AgentKind> {
    match name {
        "claude-code" => Some(AgentKind::ClaudeCode),
        "codex" => Some(AgentKind::Codex),
        _ => None,
    }
}

// ---------------------------------------------------------------- relay

/// The hook side: forward stdin to Spectra if it is running, print nothing,
/// and always succeed, so a hook never blocks or changes the agent's work.
pub fn relay(agent: &str) -> i32 {
    if agent_from(agent).is_none() || std::env::var_os(MANAGED).is_some() {
        return 0;
    }
    let mut body = Vec::new();
    if std::io::stdin()
        .take(MAX_BODY as u64 + 1)
        .read_to_end(&mut body)
        .is_err()
        || body.len() > MAX_BODY
    {
        return 0;
    }
    let Some(endpoint) = endpoint_file()
        .and_then(|f| std::fs::read(f).ok())
        .and_then(|b| serde_json::from_slice::<Endpoint>(&b).ok())
        .filter(|e| e.version == 1)
    else {
        return 0; // Spectra is not running.
    };
    send(&endpoint, agent, &body);
    0
}

fn send(endpoint: &Endpoint, agent: &str, body: &[u8]) {
    let addr = (Ipv4Addr::LOCALHOST, endpoint.port).into();
    if let Ok(mut s) = TcpStream::connect_timeout(&addr, Duration::from_millis(300)) {
        let _ = s.set_write_timeout(Some(Duration::from_secs(2)));
        let _ = s.write_all(format!("{HEADER} {} {agent}\n", endpoint.token).as_bytes());
        let _ = s.write_all(body);
    }
}

// ------------------------------------------------------------- listener

/// What the session list shows about one observed session.
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Seen {
    agent: AgentKind,
    session_id: String,
    /// The open repository its working folder is in, if any.
    repo_id: Option<RepoId>,
    first_at: u64,
    last_at: u64,
    /// "idle", "working", "waiting" or "ended", from the hook events.
    state: &'static str,
    /// The latest activity: a tool and repository-relative path, or a
    /// command's program name only.
    last: String,
    tools: u32,
    files: u32,
}

/// One event for the web view.
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
struct Observed {
    agent: AgentKind,
    session_id: String,
    repo_id: Option<RepoId>,
    /// The event's type (`fileTouched`, `toolStarted`, …).
    kind: &'static str,
    rel_path: Option<String>,
    op: Option<FileOp>,
    at: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    listening: bool,
    sessions: Vec<Seen>,
    /// Connections refused (wrong token, too large, malformed).
    refused: u64,
}

pub struct Observer {
    token: String,
    listening: bool,
    sessions: Mutex<Vec<Seen>>,
    refused: AtomicU64,
    active: AtomicUsize,
}

impl Default for Observer {
    fn default() -> Self {
        Observer {
            token: String::new(),
            listening: false,
            sessions: Mutex::default(),
            refused: AtomicU64::new(0),
            active: AtomicUsize::new(0),
        }
    }
}

fn token() -> Option<String> {
    let mut b = [0u8; 32];
    getrandom::fill(&mut b).ok()?;
    Some(b.iter().map(|x| format!("{x:02x}")).collect())
}

/// Write the endpoint file readable by this user only.
fn write_endpoint(path: &Path, e: &Endpoint) -> std::io::Result<()> {
    std::fs::create_dir_all(path.parent().ok_or(std::io::ErrorKind::NotFound)?)?;
    let tmp = path.with_extension("json.tmp");
    let _ = std::fs::remove_file(&tmp);
    let mut o = std::fs::OpenOptions::new();
    o.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        o.mode(0o600);
    }
    let mut f = o.open(&tmp)?;
    f.write_all(&serde_json::to_vec(e)?)?;
    f.sync_all()?;
    drop(f);
    std::fs::rename(&tmp, path)
}

/// Start listening for relayed hooks (on 127.0.0.1, any free port).
pub fn start(app: &AppHandle) -> Observer {
    let (Some(token), Some(file)) = (token(), endpoint_file()) else {
        return Observer::default();
    };
    let Ok(listener) = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)) else {
        return Observer::default();
    };
    let Ok(port) = listener.local_addr().map(|a| a.port()) else {
        return Observer::default();
    };
    if write_endpoint(
        &file,
        &Endpoint {
            version: 1,
            port,
            token: token.clone(),
        },
    )
    .is_err()
    {
        return Observer::default();
    }
    let app = app.clone();
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            // The endpoint is published before `start` returns and the
            // observer is managed: a hook that connects in that moment is
            // dropped (its relay gives up quietly), never a panic that would
            // end observation for the launch.
            let Some(observer) = app.try_state::<Observer>() else {
                continue;
            };
            if observer.active.load(Ordering::Relaxed) >= MAX_CONNECTIONS {
                observer.refused.fetch_add(1, Ordering::Relaxed);
                continue;
            }
            observer.active.fetch_add(1, Ordering::Relaxed);
            let app = app.clone();
            std::thread::spawn(move || {
                let Some(observer) = app.try_state::<Observer>() else {
                    return;
                };
                if receive(&app, &observer, stream).is_none() {
                    observer.refused.fetch_add(1, Ordering::Relaxed);
                }
                observer.active.fetch_sub(1, Ordering::Relaxed);
            });
        }
    });
    Observer {
        token,
        listening: true,
        ..Observer::default()
    }
}

/// Remove the endpoint file (on exit), if it is still this Spectra's.
pub fn stop(observer: &Observer) {
    let Some(file) = endpoint_file() else { return };
    let ours = std::fs::read(&file)
        .ok()
        .and_then(|b| serde_json::from_slice::<Endpoint>(&b).ok())
        .is_some_and(|e| e.token == observer.token);
    if ours {
        let _ = std::fs::remove_file(file);
    }
}

/// Equal without leaking where two tokens differ.
fn same(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |d, (x, y)| d | (x ^ y)) == 0
}

/// One relayed hook payload, if the token is this Spectra's.
fn read_relayed(stream: TcpStream, expected: &str) -> Option<(AgentKind, Value)> {
    stream.set_read_timeout(Some(Duration::from_secs(3))).ok()?;
    let mut r = BufReader::new(stream);
    let mut line = String::new();
    (&mut r).take(256).read_line(&mut line).ok()?;
    let mut parts = line.trim_end().split(' ');
    let (Some(HEADER), Some(token), Some(agent), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return None;
    };
    if expected.is_empty() || !same(token, expected) {
        return None;
    }
    let agent = agent_from(agent)?;
    let mut body = Vec::new();
    r.take(MAX_BODY as u64 + 1).read_to_end(&mut body).ok()?;
    if body.len() > MAX_BODY {
        return None;
    }
    Some((agent, serde_json::from_slice(&body).ok()?))
}

/// Read one relayed hook. None when it is refused.
fn receive(app: &AppHandle, observer: &Observer, stream: TcpStream) -> Option<()> {
    let (agent, payload) = read_relayed(stream, &observer.token)?;
    let events = parse_hook_for(agent, &payload).ok()?;
    let cwd = payload
        .get("cwd")
        .and_then(Value::as_str)
        .map(PathBuf::from);
    let roots = app
        .try_state::<crate::AppState>()
        .map(|s| s.roots())
        .unwrap_or_default();
    let repo = cwd.as_deref().and_then(|c| repository_of(&roots, c));
    for event in events {
        let rel = match &event.kind {
            EventKind::FileTouched { path, .. } => repo.as_ref().and_then(|(_, root)| {
                let p = Path::new(path);
                // Codex reports patch paths relative to its working folder.
                let full = match (p.is_absolute(), &cwd) {
                    (false, Some(c)) => c.join(p),
                    _ => p.to_path_buf(),
                };
                crate::agents::rel_path(root, &full.to_string_lossy())
            }),
            _ => None,
        };
        let repo_id = repo.as_ref().map(|(id, _)| id.clone());
        observer.note(&event, repo_id.clone(), rel.as_deref());
        let _ = app.emit(
            "observed-event",
            Observed {
                agent,
                session_id: event.session_id.clone(),
                repo_id,
                kind: kind_name(&event.kind),
                op: match &event.kind {
                    EventKind::FileTouched { op, .. } => Some(*op),
                    _ => None,
                },
                rel_path: rel,
                at: event.received_at,
            },
        );
    }
    Some(())
}

/// The open repository a working folder is in (the innermost one).
fn repository_of(roots: &[(RepoId, PathBuf)], cwd: &Path) -> Option<(RepoId, PathBuf)> {
    let real = cwd.canonicalize().ok()?;
    roots
        .iter()
        .filter(|(_, root)| real.starts_with(root))
        .max_by_key(|(_, root)| root.components().count())
        .cloned()
}

fn kind_name(k: &EventKind) -> &'static str {
    match k {
        EventKind::SessionStarted { .. } => "sessionStarted",
        EventKind::SessionEnded { .. } => "sessionEnded",
        EventKind::TurnStarted => "turnStarted",
        EventKind::TurnCompleted { .. } => "turnCompleted",
        EventKind::TurnFailed { .. } => "turnFailed",
        EventKind::ToolStarted { .. } => "toolStarted",
        EventKind::ToolCompleted { .. } => "toolCompleted",
        EventKind::FileTouched { .. } => "fileTouched",
        EventKind::CommandStarted { .. } => "commandStarted",
        EventKind::CommandCompleted { .. } => "commandCompleted",
        EventKind::PermissionRequested { .. } => "permissionRequested",
        EventKind::PermissionDenied { .. } => "permissionDenied",
        EventKind::Notification { .. } => "notification",
        EventKind::AgentMessage { .. } => "agentMessage",
        EventKind::Error { .. } => "error",
    }
}

/// A command's program name, without its arguments (which can hold secrets).
fn program_of(command: &str) -> String {
    let first = command.split_whitespace().next().unwrap_or("");
    let name = first.rsplit(['/', '\\']).next().unwrap_or(first);
    let name: String = name.chars().filter(|c| !c.is_control()).take(40).collect();
    if name.is_empty() {
        "a command".into()
    } else {
        name
    }
}

impl Observer {
    fn note(&self, event: &AgentEvent, repo_id: Option<RepoId>, rel: Option<&str>) {
        let Ok(mut list) = self.sessions.lock() else {
            return;
        };
        let at = event.received_at;
        let i = match list
            .iter()
            .position(|s| s.agent == event.agent && s.session_id == event.session_id)
        {
            Some(i) => i,
            None => {
                if list.len() >= MAX_SESSIONS {
                    // The session heard from longest ago goes first.
                    if let Some(old) = (0..list.len()).min_by_key(|&i| list[i].last_at) {
                        list.remove(old);
                    }
                }
                list.push(Seen {
                    agent: event.agent,
                    session_id: event.session_id.chars().take(128).collect(),
                    repo_id: repo_id.clone(),
                    first_at: at,
                    last_at: at,
                    state: "idle",
                    last: String::new(),
                    tools: 0,
                    files: 0,
                });
                list.len() - 1
            }
        };
        let s = &mut list[i];
        s.last_at = at;
        if repo_id.is_some() {
            s.repo_id = repo_id;
        }
        match &event.kind {
            EventKind::SessionStarted { .. } => {
                s.state = "idle";
                s.last = "Session started".into();
            }
            EventKind::SessionEnded { .. } => {
                s.state = "ended";
                s.last = "Session ended".into();
            }
            EventKind::TurnStarted => {
                s.state = "working";
                s.last = "Prompt received".into();
            }
            EventKind::TurnCompleted { .. } => {
                s.state = "idle";
                s.last = "Turn finished".into();
            }
            EventKind::TurnFailed { .. } => {
                s.state = "idle";
                s.last = "Turn failed".into();
            }
            EventKind::ToolStarted { tool, .. } => {
                s.state = "working";
                s.tools += 1;
                s.last = tool.chars().take(60).collect();
            }
            EventKind::FileTouched { op, .. } => {
                s.files += 1;
                s.last = format!(
                    "{} {}",
                    match op {
                        FileOp::Read => "Read",
                        FileOp::Search => "Searched",
                        FileOp::Create => "Created",
                        FileOp::Write => "Wrote",
                        FileOp::Edit => "Edited",
                        FileOp::Delete => "Deleted",
                    },
                    rel.unwrap_or("a file outside the repository")
                );
            }
            EventKind::CommandStarted { command } => {
                s.last = format!("Ran {}", program_of(command));
            }
            EventKind::Notification {
                notification_type, ..
            } => {
                if matches!(
                    notification_type.as_deref(),
                    Some("idle_prompt" | "permission_prompt")
                ) {
                    s.state = "waiting";
                    s.last = if notification_type.as_deref() == Some("permission_prompt") {
                        "Waiting for a permission answer in the agent".into()
                    } else {
                        "Waiting for input in the agent".into()
                    };
                }
            }
            _ => {}
        }
    }

    pub fn status(&self) -> Status {
        let mut sessions = self.sessions.lock().map(|l| l.clone()).unwrap_or_default();
        sessions.sort_by_key(|s| std::cmp::Reverse(s.last_at));
        Status {
            listening: self.listening,
            sessions,
            refused: self.refused.load(Ordering::Relaxed),
        }
    }
}

// ------------------------------------------------------------ installer

/// Where Spectra's hooks go.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Target {
    /// `~/.claude/settings.json` (or `$CLAUDE_CONFIG_DIR/settings.json`): every Claude Code session.
    ClaudeUser,
    /// `<repository>/.claude/settings.local.json`: Claude Code sessions in this repository.
    ClaudeProject,
    /// `~/.codex/hooks.json` (or `$CODEX_HOME/hooks.json`): every Codex session.
    CodexUser,
}

impl Target {
    fn agent(self) -> AgentKind {
        match self {
            Target::ClaudeUser | Target::ClaudeProject => AgentKind::ClaudeCode,
            Target::CodexUser => AgentKind::Codex,
        }
    }
    /// The lifecycle events hooked, and whether each takes a tool matcher.
    fn events(self) -> &'static [(&'static str, bool)] {
        match self.agent() {
            AgentKind::ClaudeCode => &[
                ("SessionStart", false),
                ("SessionEnd", false),
                ("UserPromptSubmit", false),
                ("PreToolUse", true),
                ("PostToolUse", true),
                ("PostToolUseFailure", true),
                ("Stop", false),
                ("StopFailure", false),
                ("Notification", false),
            ],
            AgentKind::Codex => &[
                ("SessionStart", false),
                ("SessionEnd", false),
                ("UserPromptSubmit", false),
                ("PreToolUse", true),
                ("PostToolUse", true),
                ("Stop", false),
            ],
        }
    }
    pub fn path(self, root: &Path) -> Option<PathBuf> {
        match self {
            Target::ClaudeUser => absolute_var("CLAUDE_CONFIG_DIR")
                .or_else(|| home().map(|h| h.join(".claude")))
                .map(|d| d.join("settings.json")),
            Target::ClaudeProject => Some(root.join(".claude").join("settings.local.json")),
            Target::CodexUser => absolute_var("CODEX_HOME")
                .or_else(|| home().map(|h| h.join(".codex")))
                .map(|d| d.join("hooks.json")),
        }
    }
}

/// The hook command: this Spectra executable as a relay. Both agents run it
/// through a shell, so a path that a shell would expand is refused.
fn relay_command(exe: &Path, agent: AgentKind) -> Result<String, String> {
    let p = exe.to_string_lossy();
    if p.contains(['"', '$', '`', '\\', '\n', '\r', '!']) && !cfg!(windows) {
        return Err(format!(
            "Spectra's path cannot be used safely in a hook command: {p}"
        ));
    }
    if p.contains(['"', '\n', '\r', '%', '`', '$']) && cfg!(windows) {
        return Err(format!(
            "Spectra's path cannot be used safely in a hook command: {p}"
        ));
    }
    Ok(format!("\"{p}\" {RELAY_FLAG} {}", agent_name(agent)))
}

/// Whether a hook handler is one of Spectra's (any Spectra executable).
fn ours(handler: &Value) -> bool {
    handler
        .get("command")
        .and_then(Value::as_str)
        .is_some_and(|c| c.contains(&format!(" {RELAY_FLAG} ")))
}

/// The settings with every Spectra handler taken out; empty groups and events
/// that only held Spectra's handlers go too. Nothing else changes.
fn without_ours(settings: &mut Map<String, Value>) {
    let Some(Value::Object(hooks)) = settings.get_mut("hooks") else {
        return;
    };
    let names: Vec<String> = hooks.keys().cloned().collect();
    for name in names {
        let Some(Value::Array(groups)) = hooks.get_mut(&name) else {
            continue;
        };
        let before = groups.len();
        let mut touched = false;
        for g in groups.iter_mut() {
            if let Some(Value::Array(handlers)) = g.get_mut("hooks") {
                let n = handlers.len();
                handlers.retain(|h| !ours(h));
                touched |= handlers.len() != n;
            }
        }
        if touched {
            groups.retain(|g| {
                g.get("hooks")
                    .and_then(Value::as_array)
                    .is_none_or(|h| !h.is_empty())
            });
            if groups.is_empty() && before > 0 {
                hooks.remove(&name);
            }
        }
    }
    if hooks.is_empty() {
        settings.remove("hooks");
    }
}

fn with_ours(settings: &mut Map<String, Value>, target: Target, command: &str) {
    without_ours(settings);
    let hooks = settings
        .entry("hooks")
        .or_insert_with(|| Value::Object(Map::new()));
    if !hooks.is_object() {
        *hooks = Value::Object(Map::new());
    }
    let Value::Object(hooks) = hooks else { return };
    for (event, matcher) in target.events() {
        let handler = json!({"type": "command", "command": command, "timeout": 10});
        let group = if *matcher {
            json!({"matcher": "*", "hooks": [handler]})
        } else {
            json!({"hooks": [handler]})
        };
        match hooks.entry(*event).or_insert_with(|| Value::Array(vec![])) {
            Value::Array(groups) => groups.push(group),
            other => *other = Value::Array(vec![group]),
        }
    }
}

/// Installed state of one target.
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TargetState {
    target: Target,
    agent: AgentKind,
    /// The file, with the home folder shortened to `~`.
    path: String,
    /// "absent", "installed", "outdated" (another Spectra path, or events
    /// missing) or "unreadable".
    state: &'static str,
    detail: Option<String>,
}

fn shorten(p: &Path) -> String {
    match home().and_then(|h| p.strip_prefix(&h).ok().map(Path::to_path_buf)) {
        Some(rest) => format!("~/{}", rest.to_string_lossy()),
        None => p.to_string_lossy().into_owned(),
    }
}

/// A settings file as an object: None when it does not exist.
fn read_settings(path: &Path) -> Result<(String, Option<Map<String, Value>>), String> {
    let text = match std::fs::read_to_string(path) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok((String::new(), None)),
        Err(e) => return Err(format!("{} could not be read: {e}", shorten(path))),
    };
    if text.trim().is_empty() {
        return Ok((text, Some(Map::new())));
    }
    match serde_json::from_str::<Value>(&text) {
        Ok(Value::Object(m)) => Ok((text, Some(m))),
        _ => Err(format!(
            "{} is not a JSON object; Spectra does not change it. Fix it in the agent first.",
            shorten(path)
        )),
    }
}

fn state_of(target: Target, settings: &Map<String, Value>, command: &str) -> &'static str {
    let hooks = settings.get("hooks").and_then(Value::as_object);
    let handlers = |event: &str| -> Vec<String> {
        hooks
            .and_then(|h| h.get(event))
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|g| g.get("hooks").and_then(Value::as_array))
            .flatten()
            .filter(|h| ours(h))
            .filter_map(|h| h.get("command").and_then(Value::as_str).map(str::to_owned))
            .collect()
    };
    let found: Vec<Vec<String>> = target.events().iter().map(|(e, _)| handlers(e)).collect();
    if found.iter().all(Vec::is_empty) {
        "absent"
    } else if found.iter().all(|h| h.len() == 1 && h[0] == command) {
        "installed"
    } else {
        "outdated"
    }
}

pub fn states(root: &Path) -> Vec<TargetState> {
    let exe = std::env::current_exe().ok();
    [Target::ClaudeUser, Target::ClaudeProject, Target::CodexUser]
        .into_iter()
        .filter_map(|t| {
            let path = t.path(root)?;
            let command = exe.as_deref().map(|e| relay_command(e, t.agent()));
            let read = no_links_in_repository(t, root).and_then(|()| read_settings(&path));
            let (state, detail) = match (read, command) {
                (Err(e), _) => ("unreadable", Some(e)),
                (_, Some(Err(e))) => ("unreadable", Some(e)),
                (_, None) => ("unreadable", Some("Spectra's own path is not known".into())),
                (Ok((_, None)), _) => ("absent", None),
                (Ok((_, Some(m))), Some(Ok(c))) => (state_of(t, &m, &c), None),
            };
            Some(TargetState {
                target: t,
                agent: t.agent(),
                path: shorten(&path),
                state,
                detail,
            })
        })
        .collect()
}

/// A reviewed change to one settings file.
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    target: Target,
    path: String,
    install: bool,
    before: String,
    after: String,
    /// Identifies `before`; the change is written only if the file still has it.
    fingerprint: String,
    changes: bool,
    /// Spectra handler entries before and after the change.
    ours_before: usize,
    ours_after: usize,
    /// Whether the rest of the file is rewritten with different whitespace.
    reformatted: bool,
}

/// How many Spectra handler entries the settings hold.
fn count_ours(settings: &Map<String, Value>) -> usize {
    settings
        .get("hooks")
        .and_then(Value::as_object)
        .into_iter()
        .flat_map(|h| h.values())
        .filter_map(Value::as_array)
        .flatten()
        .filter_map(|g| g.get("hooks").and_then(Value::as_array))
        .flatten()
        .filter(|h| ours(h))
        .count()
}

fn fingerprint(text: &str) -> String {
    format!("{:016x}", spectra_core::id::fnv1a64(text.as_bytes()))
}

fn render(m: &Map<String, Value>) -> String {
    let mut s = serde_json::to_string_pretty(m).unwrap_or_else(|_| "{}".into());
    s.push('\n');
    s
}

/// A repository's own Claude Code settings are written only where they appear
/// to be. A `.claude` folder or settings file inside the repository that is a
/// link (or a Windows junction) could send the write, and the approval naming
/// the in-repository path, to any file the link names, such as the user-wide
/// settings. The repository's content is untrusted, so such a link is refused.
fn no_links_in_repository(target: Target, root: &Path) -> Result<(), String> {
    if target != Target::ClaudeProject {
        return Ok(());
    }
    let dir = root.join(".claude");
    for (p, what) in [
        (dir.clone(), "folder"),
        (dir.join("settings.local.json"), "file"),
    ] {
        if let Ok(meta) = std::fs::symlink_metadata(&p) {
            if meta.file_type().is_symlink() {
                return Err(format!(
                    "{} is a link in this repository. Spectra does not change repository settings through a link, because it could point anywhere. Replace it with a real {what} first.",
                    shorten(&p)
                ));
            }
        }
    }
    Ok(())
}

fn planned(
    target: Target,
    root: &Path,
    install: bool,
    exe: &Path,
) -> Result<(PathBuf, Plan), String> {
    let path = target
        .path(root)
        .ok_or("The settings folder is not known")?;
    no_links_in_repository(target, root)?;
    let (before, settings) = read_settings(&path)?;
    let mut settings = settings.unwrap_or_default();
    let ours_before = count_ours(&settings);
    let reformatted = !before.trim().is_empty() && render(&settings) != before;
    if install {
        let command = relay_command(exe, target.agent())?;
        with_ours(&mut settings, target, &command);
    } else {
        without_ours(&mut settings);
    }
    let after = if !install && before.is_empty() {
        String::new()
    } else {
        render(&settings)
    };
    let changes = after != before
        && !(before.is_empty() && !install)
        && serde_json::from_str::<Value>(&before).ok()
            != serde_json::from_str::<Value>(&after).ok();
    Ok((
        path.clone(),
        Plan {
            target,
            path: shorten(&path),
            install,
            fingerprint: fingerprint(&before),
            ours_after: count_ours(&settings),
            before,
            after,
            changes,
            ours_before,
            reformatted,
        },
    ))
}

pub fn plan(target: Target, root: &Path, install: bool) -> Result<Plan, String> {
    let exe =
        std::env::current_exe().map_err(|e| format!("Spectra's own path is not known: {e}"))?;
    planned(target, root, install, &exe).map(|(_, p)| p)
}

/// Write a reviewed change after Guardian's approval (asked every time).
pub fn apply(
    app: &AppHandle,
    root: &Path,
    target: Target,
    install: bool,
    expected: &str,
) -> Result<TargetState, String> {
    let exe =
        std::env::current_exe().map_err(|e| format!("Spectra's own path is not known: {e}"))?;
    let (path, plan) = planned(target, root, install, &exe)?;
    if plan.fingerprint != expected {
        return Err(format!(
            "{} changed since you reviewed it. Review the change again.",
            plan.path
        ));
    }
    if !plan.changes {
        return states(root)
            .into_iter()
            .find(|s| s.target == target)
            .ok_or_else(|| "Unknown target".into());
    }
    let agent = match target.agent() {
        AgentKind::ClaudeCode => "Claude Code",
        AgentKind::Codex => "Codex",
    };
    let ask = crate::authorization::Ask {
        title: "Agent settings change".into(),
        summary: if install {
            format!("Spectra is requesting permission to add observation hooks to {agent}'s settings in {}.", plan.path)
        } else {
            format!("Spectra is requesting permission to remove its observation hooks from {}.", plan.path)
        },
        initiator: "You, from Agent Connections".into(),
        action: if install {
            format!("Add Spectra's hook to {} {agent} lifecycle events", target.events().len())
        } else {
            "Remove Spectra's hooks; other hooks and settings stay as they are".into()
        },
        why: "Hooks change what runs whenever the agent works, so changing them needs your approval.".into(),
        resources: vec![
            plan.path.clone(),
            match target {
                Target::ClaudeProject => "Claude Code sessions started in this repository".into(),
                _ => format!("Every {agent} session on this computer, in any folder"),
            },
        ],
        risk: crate::authorization::Risk::High,
        execution: "The hook runs Spectra as a relay that forwards the event to this Spectra on 127.0.0.1 and prints nothing, so it never answers or changes anything in the agent.".into(),
        privileges: "Your account's existing privileges. No elevation is requested.".into(),
        approve: if install {
            format!("The file is written as reviewed. {agent} sessions started outside Spectra appear in Agent Connections while Spectra runs. Spectra observes them; it cannot pause, stop or restrict them.")
        } else {
            "Spectra's entries are removed as reviewed.".into()
        },
        deny: "The file is not changed.".into(),
        policy: "Guardian: hooks and integration settings change only with explicit authorization.".into(),
        quote: None,
        session: None,
        technical: vec![
            ("File".into(), path.display().to_string()),
            ("Hook command".into(), relay_command(&exe, target.agent())?),
        ],
    };
    crate::guardian::authorize_ask(
        app,
        root,
        "integration",
        &format!("{target:?} {}", plan.fingerprint),
        ask,
    )?;
    // The file may have changed while the dialog was open.
    let (_, again) = planned(target, root, install, &exe)?;
    if again.fingerprint != expected {
        return Err(format!(
            "{} changed while Guardian was asking. Nothing was written.",
            plan.path
        ));
    }
    // Checked again: a link may have appeared while the dialog was open.
    no_links_in_repository(target, root)?;
    write_settings(&path, &plan.after)?;
    states(root)
        .into_iter()
        .find(|s| s.target == target)
        .ok_or_else(|| "Unknown target".into())
}

/// Write a settings file through a temporary file in the same folder, keeping
/// the existing file's permissions.
fn write_settings(path: &Path, text: &str) -> Result<(), String> {
    // A settings file that is a symbolic link (into a dotfiles repository, say)
    // is written at its target, so the link stays a link: renaming the new
    // file over the link would replace it with a standalone copy.
    let target = match std::fs::symlink_metadata(path) {
        Ok(meta) if meta.file_type().is_symlink() => std::fs::canonicalize(path)
            .map_err(|e| format!("{} is a link Spectra could not follow: {e}", path.display()))?,
        _ => path.to_path_buf(),
    };
    let path = target.as_path();
    let dir = path.parent().ok_or("No folder")?;
    std::fs::create_dir_all(dir).map_err(|e| format!("Could not create {}: {e}", dir.display()))?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
    tmp.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
    if let Ok(meta) = std::fs::metadata(path) {
        let _ = std::fs::set_permissions(tmp.path(), meta.permissions());
    }
    tmp.as_file().sync_all().map_err(|e| e.to_string())?;
    tmp.persist(path)
        .map_err(|e| format!("Could not write {}: {e}", path.display()))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const EXE: &str = "/opt/Spectra/spectra";

    #[cfg(unix)]
    #[test]
    fn repository_settings_are_never_written_through_a_link() {
        let elsewhere = tempfile::tempdir().unwrap();
        let outside = elsewhere.path().join("settings.json");
        std::fs::write(&outside, "{\"model\": \"opus\"}").unwrap();
        let exe = Path::new(EXE);

        // The settings file is a link to a file outside the repository.
        let repo = tempfile::tempdir().unwrap();
        std::fs::create_dir(repo.path().join(".claude")).unwrap();
        std::os::unix::fs::symlink(&outside, repo.path().join(".claude/settings.local.json"))
            .unwrap();
        let err = planned(Target::ClaudeProject, repo.path(), true, exe).unwrap_err();
        assert!(err.contains("is a link in this repository"), "{err}");
        let state = states(repo.path())
            .into_iter()
            .find(|s| s.target == Target::ClaudeProject)
            .unwrap();
        assert_eq!(state.state, "unreadable");

        // The .claude folder is a link to a folder outside the repository.
        let repo = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink(elsewhere.path(), repo.path().join(".claude")).unwrap();
        std::fs::write(elsewhere.path().join("settings.local.json"), "{}").unwrap();
        let err = planned(Target::ClaudeProject, repo.path(), true, exe).unwrap_err();
        assert!(err.contains("is a link in this repository"), "{err}");

        assert_eq!(
            std::fs::read_to_string(&outside).unwrap(),
            "{\"model\": \"opus\"}"
        );
        // A real folder and file are planned as before.
        let repo = tempfile::tempdir().unwrap();
        assert!(
            planned(Target::ClaudeProject, repo.path(), true, exe)
                .unwrap()
                .1
                .changes
        );
    }

    fn cmd(agent: AgentKind) -> String {
        relay_command(Path::new(EXE), agent).unwrap()
    }

    #[test]
    fn install_adds_only_spectras_handlers_and_removal_restores_the_rest() {
        let mut m: Map<String, Value> = serde_json::from_value(json!({
            "model": "opus",
            "permissions": {"allow": ["Bash(npm test)"]},
            "hooks": {
                "PreToolUse": [{"matcher": "Bash", "hooks": [{"type": "command", "command": "~/guard.sh"}]}],
                "Stop": [{"hooks": [{"type": "command", "command": "notify-send done"}]}]
            }
        }))
        .unwrap();
        let original = m.clone();
        let c = cmd(AgentKind::ClaudeCode);
        with_ours(&mut m, Target::ClaudeUser, &c);
        assert_eq!(state_of(Target::ClaudeUser, &m, &c), "installed");
        let pre = m["hooks"]["PreToolUse"].as_array().unwrap();
        assert_eq!(pre.len(), 2);
        assert_eq!(pre[0], original["hooks"]["PreToolUse"][0]);
        assert_eq!(pre[1]["matcher"], "*");
        assert!(m["hooks"]["SessionStart"][0].get("matcher").is_none());
        // Installing again does not duplicate.
        with_ours(&mut m, Target::ClaudeUser, &c);
        assert_eq!(m["hooks"]["PreToolUse"].as_array().unwrap().len(), 2);
        // Another Spectra path is outdated, and replaced on install.
        let other = relay_command(Path::new("/old/spectra"), AgentKind::ClaudeCode).unwrap();
        assert_eq!(state_of(Target::ClaudeUser, &m, &other), "outdated");
        without_ours(&mut m);
        assert_eq!(m, original);
        assert_eq!(state_of(Target::ClaudeUser, &m, &c), "absent");
    }

    #[test]
    fn a_handler_shared_with_other_hooks_keeps_them() {
        let c = cmd(AgentKind::Codex);
        let mut m: Map<String, Value> = serde_json::from_value(json!({"hooks": {"Stop": [
            {"hooks": [{"type": "command", "command": "say done"}, {"type": "command", "command": c}]}
        ]}}))
        .unwrap();
        without_ours(&mut m);
        assert_eq!(
            Value::Object(m),
            json!({"hooks": {"Stop": [{"hooks": [{"type": "command", "command": "say done"}]}]}})
        );
    }

    #[test]
    fn plans_review_the_exact_file_and_refuse_what_is_not_json() {
        let d = tempfile::tempdir().unwrap();
        let root = d.path();
        let exe = Path::new(EXE);
        let (path, p) = planned(Target::ClaudeProject, root, true, exe).unwrap();
        assert_eq!(path, root.join(".claude/settings.local.json"));
        assert!(p.changes && p.before.is_empty() && !p.reformatted);
        assert_eq!(
            (p.ours_before, p.ours_after),
            (0, Target::ClaudeProject.events().len())
        );
        let after: Value = serde_json::from_str(&p.after).unwrap();
        assert_eq!(
            after["hooks"].as_object().unwrap().len(),
            Target::ClaudeProject.events().len()
        );
        // Removing from a file that does not exist changes nothing.
        let (_, r) = planned(Target::ClaudeProject, root, false, exe).unwrap();
        assert!(!r.changes);
        std::fs::create_dir_all(root.join(".claude")).unwrap();
        std::fs::write(&path, "{ not json").unwrap();
        assert!(planned(Target::ClaudeProject, root, true, exe).is_err());
        // Key order of the user's file is kept; its compact layout is not.
        std::fs::write(&path, "{\"zeta\": 1, \"alpha\": 2}\n").unwrap();
        let (_, p) = planned(Target::ClaudeProject, root, true, exe).unwrap();
        assert!(p.reformatted);
        assert!(p.after.find("zeta").unwrap() < p.after.find("alpha").unwrap());
        assert_ne!(p.fingerprint, fingerprint(""));
    }

    #[test]
    fn paths_a_shell_would_expand_are_refused() {
        assert!(relay_command(Path::new("/opt/Spectra $(id)/spectra"), AgentKind::Codex).is_err());
        assert!(relay_command(Path::new("/opt/a`b`/spectra"), AgentKind::Codex).is_err());
        assert_eq!(
            relay_command(Path::new("/opt/My Apps/spectra"), AgentKind::Codex).unwrap(),
            "\"/opt/My Apps/spectra\" --observe-relay codex"
        );
    }

    #[test]
    fn commands_show_their_program_only() {
        assert_eq!(
            program_of("/usr/bin/curl -H 'Authorization: Bearer x' u"),
            "curl"
        );
        assert_eq!(program_of("  "), "a command");
    }

    /// The relay's bytes, through a real socket, to the listener's reader.
    #[test]
    fn relayed_payloads_need_the_token() {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let token = token().unwrap();
        assert_eq!(token.len(), 64);
        let body = br#"{"session_id":"s","cwd":"/r","hook_event_name":"Stop"}"#;
        for (t, agent, expect) in [
            (token.as_str(), "codex", true),
            ("0".repeat(64).as_str(), "codex", false),
            (token.as_str(), "other", false),
        ] {
            let e = Endpoint {
                version: 1,
                port,
                token: t.to_owned(),
            };
            send(&e, agent, body);
            let (stream, _) = listener.accept().unwrap();
            let got = read_relayed(stream, &token);
            assert_eq!(got.is_some(), expect, "{agent}");
            if let Some((a, v)) = got {
                assert_eq!(a, AgentKind::Codex);
                assert_eq!(v["hook_event_name"], "Stop");
            }
        }
    }

    #[cfg(unix)]
    #[test]
    fn the_endpoint_file_is_private() {
        use std::os::unix::fs::PermissionsExt;
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join("x/observe.json");
        write_endpoint(
            &f,
            &Endpoint {
                version: 1,
                port: 1,
                token: "t".into(),
            },
        )
        .unwrap();
        assert_eq!(
            std::fs::metadata(&f).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_linked_settings_file_is_written_at_its_target() {
        let d = tempfile::tempdir().unwrap();
        let dotfiles = d.path().join("dotfiles");
        std::fs::create_dir(&dotfiles).unwrap();
        let real = dotfiles.join("settings.json");
        std::fs::write(&real, "{}").unwrap();
        let home = d.path().join(".claude");
        std::fs::create_dir(&home).unwrap();
        let link = home.join("settings.json");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        write_settings(&link, "{\"hooks\":{}}").unwrap();
        assert!(std::fs::symlink_metadata(&link)
            .unwrap()
            .file_type()
            .is_symlink());
        assert_eq!(std::fs::read_to_string(&real).unwrap(), "{\"hooks\":{}}");
        assert_eq!(
            std::fs::read_dir(&home).unwrap().count(),
            1,
            "no copy beside the link"
        );
    }

    #[test]
    fn tokens_compare_whole() {
        assert!(same("abc", "abc"));
        assert!(!same("abc", "abd"));
        assert!(!same("abc", "ab"));
    }

    #[test]
    fn working_folders_map_to_the_innermost_open_repository() {
        let d = tempfile::tempdir().unwrap();
        let outer = d.path().canonicalize().unwrap();
        let inner = outer.join("inner");
        std::fs::create_dir_all(inner.join("src")).unwrap();
        let roots = vec![
            (RepoId::from_key("outer".into()), outer.clone()),
            (RepoId::from_key("inner".into()), inner.clone()),
        ];
        assert_eq!(
            repository_of(&roots, &inner.join("src")).unwrap().0.key(),
            "inner"
        );
        assert_eq!(repository_of(&roots, &outer).unwrap().0.key(), "outer");
        assert!(repository_of(&roots, Path::new("/")).is_none());
    }
}
