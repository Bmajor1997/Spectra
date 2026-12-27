//! Codex adapter: parses `codex exec --experimental-json` JSONL output.
//!
//! Verified against `@openai/codex-sdk` 0.178.0 (`ThreadEvent` / `ThreadItem`
//! type declarations; the SDK itself spawns `codex exec --experimental-json`).
//! The stream is stateful: the thread id arrives once in `thread.started` and
//! applies to the events that follow.

use crate::event::{now_ms, AgentEvent, AgentKind, EventKind, FileOp, Provenance};
use serde_json::Value;
use std::collections::BTreeSet;

pub const SCHEMA_VERIFIED_WITH: &str = "@openai/codex-sdk@0.178.0";

/// Reported when Codex could not apply an edit, or its sandbox refused it.
const PATCH_FAILED: &str = "patch failed to apply";

#[derive(Debug, Default)]
pub struct CodexStreamParser {
    thread_id: Option<String>,
    /// Fallback id used until `thread.started` arrives (e.g. a resumed stream).
    provisional_id: String,
    /// Files whose last reported patch was not applied. Empty text stands for a patch that named no file.
    unapplied: BTreeSet<String>,
}

fn s(v: &Value, k: &str) -> Option<String> {
    v.get(k).and_then(Value::as_str).map(str::to_string)
}

impl CodexStreamParser {
    pub fn new(provisional_id: impl Into<String>) -> Self {
        Self {
            thread_id: None,
            provisional_id: provisional_id.into(),
            unapplied: BTreeSet::new(),
        }
    }

    pub fn thread_id(&self) -> Option<&str> {
        self.thread_id.as_deref()
    }

    /// Whether a change is missing: a patch failed and its files were not changed afterwards.
    pub fn unapplied(&self) -> bool {
        !self.unapplied.is_empty()
    }

    /// Parse one JSONL line. Malformed lines yield an `Error` event rather
    /// than aborting the stream.
    pub fn parse_line(&mut self, line: &str) -> Vec<AgentEvent> {
        let line = line.trim();
        if line.is_empty() {
            return vec![];
        }
        let v: Value = match serde_json::from_str(line) {
            Ok(v) => v,
            Err(e) => {
                return self.wrap(vec![EventKind::Error {
                    message: format!("unparseable Codex event: {e}"),
                }])
            }
        };
        let kinds = self.kinds(&v);
        self.wrap(kinds)
    }

    fn wrap(&self, kinds: Vec<EventKind>) -> Vec<AgentEvent> {
        let sid = self
            .thread_id
            .clone()
            .unwrap_or_else(|| self.provisional_id.clone());
        let at = now_ms();
        kinds
            .into_iter()
            .map(|kind| AgentEvent {
                agent: AgentKind::Codex,
                session_id: sid.clone(),
                provenance: Provenance::Verified,
                received_at: at,
                kind,
            })
            .collect()
    }

    fn kinds(&mut self, v: &Value) -> Vec<EventKind> {
        let ty = v.get("type").and_then(Value::as_str).unwrap_or("");
        match ty {
            "thread.started" => {
                self.thread_id = s(v, "thread_id");
                vec![EventKind::SessionStarted {
                    cwd: None,
                    model: None,
                    source: Some("exec".into()),
                }]
            }
            "turn.started" => vec![EventKind::TurnStarted],
            "turn.completed" => vec![EventKind::TurnCompleted { last_message: None }],
            "turn.failed" => vec![EventKind::TurnFailed {
                message: v
                    .get("error")
                    .and_then(|e| s(e, "message"))
                    .unwrap_or_else(|| "turn failed".into()),
            }],
            "error" => vec![EventKind::Error {
                message: s(v, "message").unwrap_or_default(),
            }],
            "item.started" | "item.updated" | "item.completed" => {
                let Some(item) = v.get("item") else {
                    return vec![];
                };
                self.item(ty, item)
            }
            _ => vec![],
        }
    }

    fn item(&mut self, ty: &str, item: &Value) -> Vec<EventKind> {
        let it = item.get("type").and_then(Value::as_str).unwrap_or("");
        let done = ty == "item.completed";
        match (it, ty) {
            ("command_execution", "item.started") => {
                vec![EventKind::CommandStarted {
                    command: s(item, "command").unwrap_or_default(),
                }]
            }
            ("command_execution", "item.completed") => vec![EventKind::CommandCompleted {
                command: s(item, "command").unwrap_or_default(),
                exit_code: item
                    .get("exit_code")
                    .and_then(Value::as_i64)
                    .map(|c| c as i32),
            }],
            // file_change is emitted once the patch succeeds or fails.
            ("file_change", _) if done => {
                let ok = s(item, "status").as_deref() == Some("completed");
                let mut out = Vec::new();
                let mut named = false;
                if let Some(changes) = item.get("changes").and_then(Value::as_array) {
                    for c in changes {
                        let Some(path) = s(c, "path") else { continue };
                        let op = match c.get("kind").and_then(Value::as_str) {
                            Some("add") => FileOp::Create,
                            Some("delete") => FileOp::Delete,
                            _ => FileOp::Edit,
                        };
                        if ok {
                            self.unapplied.remove(&path);
                            out.push(EventKind::FileTouched { path, op });
                        } else {
                            named = true;
                            self.unapplied.insert(path);
                        }
                    }
                }
                if !ok {
                    if !named {
                        self.unapplied.insert(String::new());
                    }
                    out.push(EventKind::Error {
                        message: PATCH_FAILED.into(),
                    });
                }
                out
            }
            ("mcp_tool_call", "item.started") => vec![EventKind::ToolStarted {
                tool: format!(
                    "{}/{}",
                    s(item, "server").unwrap_or_default(),
                    s(item, "tool").unwrap_or_default()
                ),
                tool_use_id: s(item, "id"),
            }],
            ("mcp_tool_call", "item.completed") => vec![EventKind::ToolCompleted {
                tool: format!(
                    "{}/{}",
                    s(item, "server").unwrap_or_default(),
                    s(item, "tool").unwrap_or_default()
                ),
                tool_use_id: s(item, "id"),
                ok: s(item, "status").as_deref() != Some("failed"),
            }],
            ("agent_message", "item.completed") => vec![EventKind::AgentMessage {
                text: s(item, "text").unwrap_or_default(),
            }],
            ("error", _) => vec![EventKind::Error {
                message: s(item, "message").unwrap_or_default(),
            }],
            // `reasoning` items are deliberately dropped: Spectra does not
            // visualise model reasoning.
            _ => vec![],
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_a_realistic_stream() {
        let lines = [
            r#"{"type":"thread.started","thread_id":"th_123"}"#,
            r#"{"type":"turn.started"}"#,
            r#"{"type":"item.completed","item":{"id":"r1","type":"reasoning","text":"secret thoughts"}}"#,
            r#"{"type":"item.started","item":{"id":"c1","type":"command_execution","command":"npm test","aggregated_output":"","status":"in_progress"}}"#,
            r#"{"type":"item.completed","item":{"id":"c1","type":"command_execution","command":"npm test","aggregated_output":"ok","exit_code":0,"status":"completed"}}"#,
            r#"{"type":"item.completed","item":{"id":"f1","type":"file_change","changes":[{"path":"/repo/src/a.ts","kind":"update"},{"path":"/repo/src/b.ts","kind":"add"}],"status":"completed"}}"#,
            r#"{"type":"item.completed","item":{"id":"m1","type":"agent_message","text":"Done"}}"#,
            r#"{"type":"turn.completed","usage":{"input_tokens":1,"cached_input_tokens":0,"cache_write_input_tokens":0,"output_tokens":1,"reasoning_output_tokens":0}}"#,
        ];
        let mut p = CodexStreamParser::new("pending");
        let ev: Vec<AgentEvent> = lines.iter().flat_map(|l| p.parse_line(l)).collect();
        assert_eq!(p.thread_id(), Some("th_123"));
        assert!(ev
            .iter()
            .all(|e| e.session_id == "th_123" && e.agent == AgentKind::Codex));
        let kinds: Vec<_> = ev.iter().map(|e| &e.kind).collect();
        assert!(!kinds
            .iter()
            .any(|k| matches!(k, EventKind::AgentMessage { text } if text.contains("secret"))));
        assert!(kinds.contains(&&EventKind::FileTouched {
            path: "/repo/src/b.ts".into(),
            op: FileOp::Create
        }));
        assert!(kinds.contains(&&EventKind::CommandCompleted {
            command: "npm test".into(),
            exit_code: Some(0)
        }));
        assert_eq!(
            kinds.last().unwrap(),
            &&EventKind::TurnCompleted { last_message: None }
        );
    }

    #[test]
    fn failed_patch_does_not_report_touched_files() {
        let mut p = CodexStreamParser::new("x");
        let ev = p.parse_line(r#"{"type":"item.completed","item":{"id":"f","type":"file_change","changes":[{"path":"a","kind":"update"}],"status":"failed"}}"#);
        assert_eq!(ev.len(), 1);
        assert!(matches!(ev[0].kind, EventKind::Error { .. }));
    }

    #[test]
    fn only_a_later_change_to_the_same_file_makes_up_for_a_failed_patch() {
        let line = |path: &str, status: &str| {
            format!(
                r#"{{"type":"item.completed","item":{{"id":"f","type":"file_change","changes":[{{"path":"{path}","kind":"update"}}],"status":"{status}"}}}}"#
            )
        };
        for (patches, missing) in [
            (vec![("a", "failed"), ("b", "completed")], true),
            (vec![("b", "completed"), ("a", "failed")], true),
            (vec![("a", "failed"), ("a", "completed")], false),
            (vec![("b", "completed")], false),
        ] {
            let mut p = CodexStreamParser::new("x");
            for (path, status) in &patches {
                p.parse_line(&line(path, status));
            }
            assert_eq!(p.unapplied(), missing, "{patches:?}");
        }
        let mut p = CodexStreamParser::new("x");
        p.parse_line(
            r#"{"type":"item.completed","item":{"id":"f","type":"file_change","status":"failed"}}"#,
        );
        p.parse_line(&line("b", "completed"));
        assert!(p.unapplied());
    }

    #[test]
    fn malformed_line_is_an_error_event() {
        let mut p = CodexStreamParser::new("x");
        let ev = p.parse_line("{not json");
        assert!(matches!(ev[0].kind, EventKind::Error { .. }));
        assert!(p.parse_line("   ").is_empty());
    }
}
