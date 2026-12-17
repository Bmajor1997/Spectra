//! Per-session state machine driving Completion Signals.
//!
//! State only changes on explicit agent events. Silence (no filesystem
//! activity) never implies completion; it can only lead to `Disconnected`
//! when the transport reports it.

use crate::event::{AgentEvent, AgentKind, EventKind};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum SessionState {
    Idle,
    Working,
    RunningTests,
    WaitingForInput,
    PermissionRequired,
    /// The current turn completed. The task may or may not be complete.
    TurnComplete,
    Failed,
    Cancelled,
    Ended,
    Disconnected,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSnapshot {
    pub agent: AgentKind,
    pub session_id: String,
    pub state: SessionState,
    pub cwd: Option<String>,
    pub started_at: u64,
    pub last_event_at: u64,
    pub turns_completed: u32,
}

/// Heuristic for test commands. Used only to label the `RunningTests` state
/// while a command the agent itself reported is in flight.
pub fn looks_like_test_command(cmd: &str) -> bool {
    let c = cmd.to_ascii_lowercase();
    [
        "cargo test",
        "npm test",
        "npm run test",
        "pnpm test",
        "yarn test",
        "vitest",
        "jest",
        "pytest",
        "go test",
        "playwright test",
        "dotnet test",
        "mvn test",
        "gradle test",
    ]
    .iter()
    .any(|p| c.contains(p))
}

#[derive(Debug, Default)]
pub struct SessionTracker {
    sessions: HashMap<(AgentKind, String), SessionSnapshot>,
}

impl SessionTracker {
    pub fn apply(&mut self, ev: &AgentEvent) -> SessionState {
        let key = (ev.agent, ev.session_id.clone());
        let s = self.sessions.entry(key).or_insert_with(|| SessionSnapshot {
            agent: ev.agent,
            session_id: ev.session_id.clone(),
            state: SessionState::Idle,
            cwd: None,
            started_at: ev.received_at,
            last_event_at: ev.received_at,
            turns_completed: 0,
        });
        s.last_event_at = ev.received_at;
        s.state = match &ev.kind {
            EventKind::SessionStarted { cwd, .. } => {
                if cwd.is_some() {
                    s.cwd = cwd.clone();
                }
                SessionState::Idle
            }
            EventKind::SessionEnded { .. } => SessionState::Ended,
            EventKind::TurnStarted
            | EventKind::ToolStarted { .. }
            | EventKind::FileTouched { .. }
            | EventKind::ToolCompleted { .. }
            | EventKind::CommandCompleted { .. } => SessionState::Working,
            EventKind::CommandStarted { command } => {
                if looks_like_test_command(command) {
                    SessionState::RunningTests
                } else {
                    SessionState::Working
                }
            }
            EventKind::PermissionRequested { .. } => SessionState::PermissionRequired,
            EventKind::PermissionDenied { .. } => SessionState::Working,
            EventKind::Notification {
                notification_type, ..
            } => match notification_type.as_deref() {
                Some("idle_prompt") => SessionState::WaitingForInput,
                Some("permission_prompt") => SessionState::PermissionRequired,
                _ => s.state,
            },
            EventKind::TurnCompleted { .. } => {
                s.turns_completed += 1;
                SessionState::TurnComplete
            }
            EventKind::TurnFailed { .. } => SessionState::Failed,
            EventKind::AgentMessage { .. } | EventKind::Error { .. } => s.state,
        };
        s.state
    }

    /// Called by the transport layer when a session's connection is lost.
    pub fn mark_disconnected(&mut self, agent: AgentKind, session_id: &str) {
        if let Some(s) = self.sessions.get_mut(&(agent, session_id.to_string())) {
            s.state = SessionState::Disconnected;
        }
    }

    pub fn mark_cancelled(&mut self, agent: AgentKind, session_id: &str) {
        if let Some(s) = self.sessions.get_mut(&(agent, session_id.to_string())) {
            s.state = SessionState::Cancelled;
        }
    }

    pub fn snapshot(&self) -> Vec<SessionSnapshot> {
        let mut v: Vec<_> = self.sessions.values().cloned().collect();
        v.sort_by(|a, b| {
            a.started_at
                .cmp(&b.started_at)
                .then(a.session_id.cmp(&b.session_id))
        });
        v
    }

    pub fn get(&self, agent: AgentKind, session_id: &str) -> Option<&SessionSnapshot> {
        self.sessions.get(&(agent, session_id.to_string()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::event::{FileOp, Provenance};

    fn ev(agent: AgentKind, sid: &str, kind: EventKind) -> AgentEvent {
        AgentEvent {
            agent,
            session_id: sid.into(),
            provenance: Provenance::Verified,
            received_at: 1,
            kind,
        }
    }

    #[test]
    fn independent_sessions_have_independent_state() {
        let mut t = SessionTracker::default();
        t.apply(&ev(AgentKind::ClaudeCode, "a", EventKind::TurnStarted));
        t.apply(&ev(
            AgentKind::Codex,
            "b",
            EventKind::CommandStarted {
                command: "cargo test --all".into(),
            },
        ));
        t.apply(&ev(
            AgentKind::ClaudeCode,
            "a",
            EventKind::TurnCompleted { last_message: None },
        ));
        assert_eq!(
            t.get(AgentKind::ClaudeCode, "a").unwrap().state,
            SessionState::TurnComplete
        );
        assert_eq!(
            t.get(AgentKind::Codex, "b").unwrap().state,
            SessionState::RunningTests
        );
    }

    #[test]
    fn file_activity_never_implies_completion() {
        let mut t = SessionTracker::default();
        t.apply(&ev(
            AgentKind::Codex,
            "b",
            EventKind::FileTouched {
                path: "x".into(),
                op: FileOp::Edit,
            },
        ));
        assert_eq!(
            t.get(AgentKind::Codex, "b").unwrap().state,
            SessionState::Working
        );
        t.mark_disconnected(AgentKind::Codex, "b");
        assert_eq!(
            t.get(AgentKind::Codex, "b").unwrap().state,
            SessionState::Disconnected
        );
    }

    #[test]
    fn permission_flow() {
        let mut t = SessionTracker::default();
        let s = t.apply(&ev(
            AgentKind::ClaudeCode,
            "a",
            EventKind::PermissionRequested {
                tool: "Bash".into(),
                summary: "x".into(),
            },
        ));
        assert_eq!(s, SessionState::PermissionRequired);
        let s = t.apply(&ev(
            AgentKind::ClaudeCode,
            "a",
            EventKind::ToolStarted {
                tool: "Bash".into(),
                tool_use_id: None,
            },
        ));
        assert_eq!(s, SessionState::Working);
    }
}
