use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum AgentKind {
    ClaudeCode,
    Codex,
}

/// Where an event's truth comes from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Provenance {
    /// Emitted by the agent through a documented interface (hooks, JSONL).
    Verified,
    /// Observed by Spectra's filesystem watcher; agent attribution is only
    /// as strong as the worktree association.
    FilesystemObserved,
    /// Derived by Spectra (e.g. visual interpolation). Never presented as fact.
    Inferred,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FileOp {
    Read,
    Search,
    Create,
    Write,
    Edit,
    Delete,
}

impl FileOp {
    pub fn is_mutation(self) -> bool {
        matches!(
            self,
            FileOp::Create | FileOp::Write | FileOp::Edit | FileOp::Delete
        )
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum EventKind {
    SessionStarted {
        cwd: Option<String>,
        model: Option<String>,
        source: Option<String>,
    },
    SessionEnded {
        reason: Option<String>,
    },
    TurnStarted,
    /// The agent finished responding to the current prompt. This is *not*
    /// evidence that the overall development task is complete.
    TurnCompleted {
        last_message: Option<String>,
    },
    TurnFailed {
        message: String,
    },
    ToolStarted {
        tool: String,
        tool_use_id: Option<String>,
    },
    ToolCompleted {
        tool: String,
        tool_use_id: Option<String>,
        ok: bool,
    },
    /// `path` is exactly as the agent reported it (often absolute); the
    /// workspace layer maps it into a repository/worktree.
    FileTouched {
        path: String,
        op: FileOp,
    },
    CommandStarted {
        command: String,
    },
    CommandCompleted {
        command: String,
        exit_code: Option<i32>,
    },
    PermissionRequested {
        tool: String,
        summary: String,
    },
    PermissionDenied {
        tool: String,
    },
    Notification {
        message: String,
        notification_type: Option<String>,
    },
    AgentMessage {
        text: String,
    },
    Error {
        message: String,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentEvent {
    pub agent: AgentKind,
    pub session_id: String,
    pub provenance: Provenance,
    /// Milliseconds since the Unix epoch when Spectra received the event.
    pub received_at: u64,
    pub kind: EventKind,
}

pub fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The webview reads these exact names (src/bridge/types.ts).
    #[test]
    fn json_uses_camel_case_tags_and_fields() {
        let e = AgentEvent {
            agent: AgentKind::ClaudeCode,
            session_id: "s".into(),
            provenance: Provenance::FilesystemObserved,
            received_at: 1,
            kind: EventKind::ToolCompleted {
                tool: "Edit".into(),
                tool_use_id: Some("t".into()),
                ok: false,
            },
        };
        let v = serde_json::to_value(&e).unwrap();
        assert_eq!(v["agent"], "claude-code");
        assert_eq!(v["sessionId"], "s");
        assert_eq!(v["provenance"], "filesystem-observed");
        assert_eq!(v["receivedAt"], 1);
        assert_eq!(v["kind"]["type"], "toolCompleted");
        assert_eq!(v["kind"]["toolUseId"], "t");
        let t = serde_json::to_value(EventKind::TurnCompleted {
            last_message: Some("m".into()),
        })
        .unwrap();
        assert_eq!(t["lastMessage"], "m");
        let c = serde_json::to_value(EventKind::CommandCompleted {
            command: "x".into(),
            exit_code: Some(0),
        })
        .unwrap();
        assert_eq!(c["exitCode"], 0);
    }
}
