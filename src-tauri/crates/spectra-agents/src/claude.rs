//! Claude Code adapter: parses hook payloads.
//!
//! Verified against `@anthropic-ai/claude-agent-sdk` 0.3.351 type
//! declarations (`BaseHookInput` and the per-event `*HookInput` types). Hook
//! commands receive one JSON object on stdin; Spectra's hook relay forwards
//! that object unchanged to [`parse_hook`].

use crate::event::{now_ms, AgentEvent, AgentKind, EventKind, FileOp, Provenance};
use serde_json::Value;

pub const SCHEMA_VERIFIED_WITH: &str = "@anthropic-ai/claude-agent-sdk@0.3.351";

#[derive(Debug, thiserror::Error, PartialEq)]
pub enum ClaudeParseError {
    #[error("payload is not a JSON object")]
    NotObject,
    #[error("missing field `{0}`")]
    Missing(&'static str),
}

fn s(v: &Value, k: &str) -> Option<String> {
    v.get(k).and_then(Value::as_str).map(str::to_string)
}

/// Maps a Claude Code built-in tool and its input to the file it touches.
pub fn file_target(tool: &str, input: &Value) -> Option<(String, FileOp)> {
    let op = match tool {
        "Read" => FileOp::Read,
        "Write" => FileOp::Write,
        "Edit" | "MultiEdit" | "NotebookEdit" => FileOp::Edit,
        "Glob" | "Grep" => FileOp::Search,
        _ => return None,
    };
    let path = s(input, "file_path")
        .or_else(|| s(input, "notebook_path"))
        .or_else(|| s(input, "path"))?;
    Some((path, op))
}

fn summarize_tool_input(tool: &str, input: &Value) -> String {
    if let Some((p, _)) = file_target(tool, input) {
        return format!("{tool} {p}");
    }
    if let Some(c) = s(input, "command") {
        let c: String = c.chars().take(200).collect();
        return format!("{tool}: {c}");
    }
    tool.to_string()
}

/// Parse one hook payload into zero or more normalised events.
pub fn parse_hook(payload: &Value) -> Result<Vec<AgentEvent>, ClaudeParseError> {
    if !payload.is_object() {
        return Err(ClaudeParseError::NotObject);
    }
    let session_id = s(payload, "session_id").ok_or(ClaudeParseError::Missing("session_id"))?;
    let name = s(payload, "hook_event_name").ok_or(ClaudeParseError::Missing("hook_event_name"))?;
    let tool = s(payload, "tool_name").unwrap_or_default();
    let tool_use_id = s(payload, "tool_use_id");
    let input = payload.get("tool_input").cloned().unwrap_or(Value::Null);

    let mut kinds = Vec::new();
    match name.as_str() {
        "SessionStart" => kinds.push(EventKind::SessionStarted {
            cwd: s(payload, "cwd"),
            model: s(payload, "model"),
            source: s(payload, "source"),
        }),
        "SessionEnd" => kinds.push(EventKind::SessionEnded {
            reason: s(payload, "reason"),
        }),
        "UserPromptSubmit" => kinds.push(EventKind::TurnStarted),
        "PreToolUse" => {
            kinds.push(EventKind::ToolStarted {
                tool: tool.clone(),
                tool_use_id,
            });
            if let Some((path, op)) = file_target(&tool, &input) {
                kinds.push(EventKind::FileTouched { path, op });
            }
            if tool == "Bash" {
                if let Some(c) = s(&input, "command") {
                    kinds.push(EventKind::CommandStarted { command: c });
                }
            }
        }
        "PostToolUse" | "PostToolUseFailure" => {
            let ok = name == "PostToolUse";
            kinds.push(EventKind::ToolCompleted {
                tool: tool.clone(),
                tool_use_id,
                ok,
            });
            if tool == "Bash" {
                let exit_code = payload
                    .get("tool_response")
                    .and_then(|r| r.get("exit_code").or_else(|| r.get("exitCode")))
                    .and_then(Value::as_i64)
                    .map(|v| v as i32);
                kinds.push(EventKind::CommandCompleted {
                    command: s(&input, "command").unwrap_or_default(),
                    exit_code,
                });
            }
        }
        "PermissionRequest" => kinds.push(EventKind::PermissionRequested {
            summary: summarize_tool_input(&tool, &input),
            tool,
        }),
        "PermissionDenied" => kinds.push(EventKind::PermissionDenied { tool }),
        "Notification" => kinds.push(EventKind::Notification {
            message: s(payload, "message").unwrap_or_default(),
            notification_type: s(payload, "notification_type"),
        }),
        "Stop" => kinds.push(EventKind::TurnCompleted {
            last_message: s(payload, "last_assistant_message"),
        }),
        "StopFailure" => kinds.push(EventKind::TurnFailed {
            message: s(payload, "error")
                .or_else(|| s(payload, "message"))
                .unwrap_or_else(|| "turn failed".into()),
        }),
        "FileChanged" => {
            let op = match payload.get("event").and_then(Value::as_str) {
                Some("add") => FileOp::Create,
                Some("unlink") => FileOp::Delete,
                _ => FileOp::Write,
            };
            if let Some(p) = s(payload, "file_path") {
                kinds.push(EventKind::FileTouched { path: p, op });
            }
        }
        _ => {} // Unknown or irrelevant hook events are ignored, not errors.
    }
    let at = now_ms();
    Ok(kinds
        .into_iter()
        .map(|kind| AgentEvent {
            agent: AgentKind::ClaudeCode,
            session_id: session_id.clone(),
            provenance: Provenance::Verified,
            received_at: at,
            kind,
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn base(ev: &str) -> Value {
        json!({"session_id":"s1","transcript_path":"/t","cwd":"/repo","hook_event_name":ev})
    }

    #[test]
    fn pre_tool_use_edit_yields_file_touch() {
        let mut p = base("PreToolUse");
        p["tool_name"] = json!("Edit");
        p["tool_use_id"] = json!("tu1");
        p["tool_input"] = json!({"file_path":"/repo/src/a.rs","old_string":"a","new_string":"b"});
        let ev = parse_hook(&p).unwrap();
        assert_eq!(ev.len(), 2);
        assert_eq!(
            ev[1].kind,
            EventKind::FileTouched {
                path: "/repo/src/a.rs".into(),
                op: FileOp::Edit
            }
        );
        assert!(ev
            .iter()
            .all(|e| e.agent == AgentKind::ClaudeCode && e.provenance == Provenance::Verified));
    }

    #[test]
    fn stop_is_turn_completion() {
        let mut p = base("Stop");
        p["stop_hook_active"] = json!(false);
        p["last_assistant_message"] = json!("Done.");
        let ev = parse_hook(&p).unwrap();
        assert_eq!(
            ev[0].kind,
            EventKind::TurnCompleted {
                last_message: Some("Done.".into())
            }
        );
    }

    #[test]
    fn permission_request_summarizes() {
        let mut p = base("PermissionRequest");
        p["tool_name"] = json!("Bash");
        p["tool_input"] = json!({"command":"cargo test"});
        let ev = parse_hook(&p).unwrap();
        assert_eq!(
            ev[0].kind,
            EventKind::PermissionRequested {
                tool: "Bash".into(),
                summary: "Bash: cargo test".into()
            }
        );
    }

    #[test]
    fn rejects_malformed_and_ignores_unknown() {
        assert_eq!(parse_hook(&json!([])), Err(ClaudeParseError::NotObject));
        assert_eq!(
            parse_hook(&json!({"hook_event_name":"Stop"})),
            Err(ClaudeParseError::Missing("session_id"))
        );
        assert!(parse_hook(&base("SomeFutureEvent")).unwrap().is_empty());
    }
}
