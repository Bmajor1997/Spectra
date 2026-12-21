//! Claude Code adapter for Spectra-managed runs:
//! `claude -p --output-format stream-json --verbose` (one JSON message per line).
//!
//! Verified against the `SDKMessage` declarations in
//! `@anthropic-ai/claude-agent-sdk` 0.3.352 (`SDKSystemMessage` subtype
//! `init`, `SDKAssistantMessage`, `SDKUserMessage`, `SDKResultMessage`); the
//! SDK itself drives the CLI with `--output-format stream-json --verbose`.
//!
//! Only what the agent *did* is surfaced: tool calls, file targets, commands,
//! visible reply text and the turn result. `thinking` content blocks are
//! dropped: Spectra does not visualise model reasoning.

use crate::claude::file_target;
use crate::event::{now_ms, AgentEvent, AgentKind, EventKind, Provenance};
use serde_json::Value;
use std::collections::HashMap;

pub const SCHEMA_VERIFIED_WITH: &str = "@anthropic-ai/claude-agent-sdk@0.3.352";

#[derive(Debug, Default)]
pub struct ClaudeStreamParser {
    session_id: Option<String>,
    provisional_id: String,
    /// tool_use id → tool name, so results can be attributed.
    tools: HashMap<String, String>,
}

fn s(v: &Value, k: &str) -> Option<String> {
    v.get(k).and_then(Value::as_str).map(str::to_string)
}

fn clip(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_string();
    }
    let mut out: String = text.chars().take(max).collect();
    out.push('…');
    out
}

impl ClaudeStreamParser {
    pub fn new(provisional_id: impl Into<String>) -> Self {
        Self {
            provisional_id: provisional_id.into(),
            ..Self::default()
        }
    }

    /// The Claude Code session id, once the stream has reported it (used to `--resume`).
    pub fn session_id(&self) -> Option<&str> {
        self.session_id.as_deref()
    }

    /// Parse one line. Malformed lines yield an `Error` event rather than aborting the stream.
    pub fn parse_line(&mut self, line: &str) -> Vec<AgentEvent> {
        let line = line.trim();
        if line.is_empty() {
            return vec![];
        }
        let v: Value = match serde_json::from_str(line) {
            Ok(v) => v,
            Err(e) => {
                return self.wrap(vec![EventKind::Error {
                    message: format!("unparseable Claude Code message: {e}"),
                }])
            }
        };
        if let Some(id) = s(&v, "session_id") {
            self.session_id = Some(id);
        }
        let kinds = self.kinds(&v);
        self.wrap(kinds)
    }

    fn wrap(&self, kinds: Vec<EventKind>) -> Vec<AgentEvent> {
        let sid = self
            .session_id
            .clone()
            .unwrap_or_else(|| self.provisional_id.clone());
        let at = now_ms();
        kinds
            .into_iter()
            .map(|kind| AgentEvent {
                agent: AgentKind::ClaudeCode,
                session_id: sid.clone(),
                provenance: Provenance::Verified,
                received_at: at,
                kind,
            })
            .collect()
    }

    fn kinds(&mut self, v: &Value) -> Vec<EventKind> {
        let blocks = || {
            v.get("message")
                .and_then(|m| m.get("content"))
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default()
        };
        match (s(v, "type").as_deref(), s(v, "subtype").as_deref()) {
            (Some("system"), Some("init")) => vec![EventKind::SessionStarted {
                cwd: s(v, "cwd"),
                model: s(v, "model"),
                source: Some("spectra".into()),
            }],
            (Some("assistant"), _) => {
                let mut out = vec![];
                for b in blocks() {
                    match s(&b, "type").as_deref() {
                        Some("text") => {
                            if let Some(t) = s(&b, "text").filter(|t| !t.trim().is_empty()) {
                                out.push(EventKind::AgentMessage {
                                    text: clip(&t, 4000),
                                });
                            }
                        }
                        Some("tool_use") => {
                            let tool = s(&b, "name").unwrap_or_else(|| "tool".into());
                            let id = s(&b, "id");
                            let input = b.get("input").cloned().unwrap_or(Value::Null);
                            if let Some(id) = &id {
                                self.tools.insert(id.clone(), tool.clone());
                            }
                            out.push(EventKind::ToolStarted {
                                tool: tool.clone(),
                                tool_use_id: id,
                            });
                            if let Some((path, op)) = file_target(&tool, &input) {
                                out.push(EventKind::FileTouched { path, op });
                            } else if tool == "Bash" {
                                if let Some(c) = s(&input, "command") {
                                    out.push(EventKind::CommandStarted {
                                        command: clip(&c, 400),
                                    });
                                }
                            }
                        }
                        // `thinking` / `redacted_thinking` and anything unknown: dropped.
                        _ => {}
                    }
                }
                out
            }
            (Some("user"), _) => blocks()
                .iter()
                .filter(|b| s(b, "type").as_deref() == Some("tool_result"))
                .map(|b| {
                    let id = s(b, "tool_use_id");
                    let tool = id
                        .as_ref()
                        .and_then(|i| self.tools.remove(i))
                        .unwrap_or_else(|| "tool".into());
                    EventKind::ToolCompleted {
                        tool,
                        tool_use_id: id,
                        ok: !b.get("is_error").and_then(Value::as_bool).unwrap_or(false),
                    }
                })
                .collect(),
            (Some("result"), sub) => {
                let failed = v.get("is_error").and_then(Value::as_bool).unwrap_or(false)
                    || sub.is_some_and(|x| x != "success");
                let end = if failed {
                    let detail = s(v, "result")
                        .or_else(|| {
                            v.get("errors").and_then(Value::as_array).map(|e| {
                                e.iter()
                                    .filter_map(Value::as_str)
                                    .collect::<Vec<_>>()
                                    .join("; ")
                            })
                        })
                        .unwrap_or_default();
                    vec![EventKind::TurnFailed {
                        message: clip(format!("{} {detail}", sub.unwrap_or("error")).trim(), 600),
                    }]
                } else {
                    vec![EventKind::TurnCompleted {
                        last_message: s(v, "result").map(|r| clip(&r, 600)),
                    }]
                };
                // Tool uses that print mode refused for lack of permission: the agent
                // could not do part of its work without the developer (names only).
                let mut out: Vec<EventKind> = v
                    .get("permission_denials")
                    .and_then(Value::as_array)
                    .map(|d| {
                        d.iter()
                            .filter_map(|x| s(x, "tool_name"))
                            .take(20)
                            .map(|tool| EventKind::PermissionDenied {
                                tool: clip(&tool, 80),
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                out.extend(end);
                out
            }
            _ => vec![],
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn kinds(p: &mut ClaudeStreamParser, line: &str) -> Vec<EventKind> {
        p.parse_line(line).into_iter().map(|e| e.kind).collect()
    }

    #[test]
    fn maps_a_managed_run() {
        let mut p = ClaudeStreamParser::new("pending");
        let init = r#"{"type":"system","subtype":"init","session_id":"s-1","cwd":"/r","model":"m","tools":[],"mcp_servers":[],"apiKeySource":"none","claude_code_version":"2"}"#;
        assert!(
            matches!(&kinds(&mut p, init)[0], EventKind::SessionStarted { cwd: Some(c), .. } if c == "/r")
        );
        assert_eq!(p.session_id(), Some("s-1"));

        let asst = r#"{"type":"assistant","session_id":"s-1","message":{"content":[
            {"type":"thinking","thinking":"private"},
            {"type":"text","text":"Reading it."},
            {"type":"tool_use","id":"t1","name":"Edit","input":{"file_path":"/r/src/a.ts","old_string":"x","new_string":"y"}},
            {"type":"tool_use","id":"t2","name":"Bash","input":{"command":"npm test"}}]}}"#;
        let k = kinds(&mut p, asst);
        assert_eq!(k.len(), 5, "{k:?}");
        assert!(matches!(&k[0], EventKind::AgentMessage { text } if text == "Reading it."));
        assert!(matches!(&k[2], EventKind::FileTouched { path, .. } if path == "/r/src/a.ts"));
        assert!(matches!(&k[4], EventKind::CommandStarted { command } if command == "npm test"));
        // Reasoning never appears in any event.
        assert!(!format!("{k:?}").contains("private"));

        let user = r#"{"type":"user","session_id":"s-1","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t2","is_error":true,"content":"1 failed"}]}}"#;
        assert!(
            matches!(&kinds(&mut p, user)[0], EventKind::ToolCompleted { tool, ok: false, .. } if tool == "Bash")
        );

        let done = r#"{"type":"result","subtype":"success","is_error":false,"result":"Done.","session_id":"s-1"}"#;
        assert!(
            matches!(&kinds(&mut p, done)[0], EventKind::TurnCompleted { last_message: Some(m) } if m == "Done.")
        );
    }

    #[test]
    fn failures_and_garbage() {
        let mut p = ClaudeStreamParser::new("pending");
        let fail = r#"{"type":"result","subtype":"error_max_turns","is_error":true,"errors":["too many turns"],"session_id":"s"}"#;
        assert!(
            matches!(&kinds(&mut p, fail)[0], EventKind::TurnFailed { message } if message.contains("too many turns"))
        );
        assert!(matches!(
            &kinds(&mut p, "{not json")[0],
            EventKind::Error { .. }
        ));
        assert!(kinds(&mut p, r#"{"type":"stream_event"}"#).is_empty());
        assert!(kinds(&mut p, "   ").is_empty());
    }

    #[test]
    fn reports_permission_denials_before_the_result() {
        let mut p = ClaudeStreamParser::new("pending");
        let done = r#"{"type":"result","subtype":"success","is_error":false,"result":"Partly done.","session_id":"s","permission_denials":[{"tool_name":"Bash","tool_use_id":"t1","tool_input":{"command":"rm -rf build"}},{"tool_use_id":"t2"}]}"#;
        let k = kinds(&mut p, done);
        assert_eq!(k.len(), 2);
        assert_eq!(
            k[0],
            EventKind::PermissionDenied {
                tool: "Bash".into()
            }
        );
        assert!(matches!(k[1], EventKind::TurnCompleted { .. }));
        // The refused input is never carried.
        assert!(!format!("{k:?}").contains("rm -rf"));
    }
}

/// Replays a captured live `claude -p --output-format stream-json --verbose`
/// run when `SPECTRA_LIVE_CLAUDE_STREAM` names the capture; skipped otherwise.
#[cfg(test)]
mod live {
    use super::*;

    #[test]
    fn replays_a_captured_live_run() {
        let Ok(path) = std::env::var("SPECTRA_LIVE_CLAUDE_STREAM") else {
            return;
        };
        let text = std::fs::read_to_string(path).expect("capture");
        let mut p = ClaudeStreamParser::new("pending");
        let kinds: Vec<EventKind> = text
            .lines()
            .flat_map(|l| p.parse_line(l))
            .map(|e| e.kind)
            .collect();
        eprintln!("{kinds:#?}");
        assert!(p.session_id().is_some());
        assert!(kinds
            .iter()
            .any(|k| matches!(k, EventKind::SessionStarted { .. })));
        assert!(kinds
            .iter()
            .any(|k| matches!(k, EventKind::FileTouched { .. })));
        assert!(kinds
            .iter()
            .any(|k| matches!(k, EventKind::TurnCompleted { .. })));
        assert!(!kinds.iter().any(|k| matches!(k, EventKind::Error { .. })));
    }
}
