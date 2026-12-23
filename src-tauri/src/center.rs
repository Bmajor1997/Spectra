//! Data for Guardian's security center. Every command reads native state; none
//! changes it. Controls stay where they were (guardian_control, relay_talk_stop).
use serde::Serialize;
use spectra_core::guardian::{
    self, activity::Activity, talk::Severity, Decision, Scope, OPERATIONS,
};
use tauri::{AppHandle, Manager, State};

use crate::agents::Runs;
use crate::authorization::{Pending, Risk};
use crate::CommandError;

/// Activity newer than `after` (this session only, memory only).
/// Async, like every command that takes Guardian's gate: a synchronous command
/// runs on the main thread, so waiting for the gate there would freeze every
/// window while it is held.
#[tauri::command]
pub async fn guardian_activity(
    runs: State<'_, Runs>,
    after: u64,
) -> Result<Vec<Activity>, CommandError> {
    let gate = runs.gate.lock().map_err(|_| CommandError::Internal)?;
    Ok(gate.guardian.journal.feed.since(after, 500))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingInfo {
    title: String,
    risk: Risk,
    initiator: String,
    expires_in_ms: u64,
}

/// Authorization requests waiting in Guardian windows. They are answered only
/// in their own window.
#[tauri::command]
pub fn guardian_pending(pending: State<'_, Pending>) -> Vec<PendingInfo> {
    pending
        .list()
        .into_iter()
        .map(|(title, risk, initiator, expires_in_ms)| PendingInfo {
            title,
            risk,
            initiator,
            expires_in_ms,
        })
        .collect()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Receipt {
    at_ms: u128,
    event: String,
    category: &'static str,
    severity: Severity,
    outcome: &'static str,
    /// Digest of the subject, as stored; the text itself is never written.
    subject: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Audit {
    receipts: Vec<Receipt>,
    location: String,
}

/// The latest receipts from the hash-linked journal on disk, newest first.
/// The chain was verified when Spectra opened the log; this reopens it, so a
/// broken or edited log is reported here as an error.
#[tauri::command]
pub async fn guardian_audit(app: AppHandle, runs: State<'_, Runs>) -> Result<Audit, CommandError> {
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|_| CommandError::Agent("No local audit directory".into()))?;
    let mut gate = runs.gate.lock().map_err(|_| CommandError::Internal)?;
    gate.guardian
        .journal
        .open(&dir)
        .map_err(CommandError::Agent)?;
    let receipts = gate
        .guardian
        .journal
        .recent()
        .iter()
        .filter_map(|r| {
            let mut f = r.split_whitespace();
            let at_ms = f.next()?.parse().ok()?;
            let event = f.next()?.to_owned();
            let subject = f.next().unwrap_or_default().chars().take(12).collect();
            let (category, severity, outcome) = guardian::activity::describe(&event);
            Some(Receipt {
                at_ms,
                event,
                category,
                severity,
                outcome,
                subject,
            })
        })
        .collect();
    Ok(Audit {
        receipts,
        location: dir.join("guardian-v1.log").display().to_string(),
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OperationPolicy {
    operation: &'static str,
    decision: &'static str,
    session: &'static str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreeningRule {
    rule: &'static str,
    isolated: Severity,
    unsandboxed: Severity,
    examples: Vec<&'static str>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Policies {
    operations: Vec<OperationPolicy>,
    screening: Vec<ScreeningRule>,
    protected: Vec<&'static str>,
}

/// Names checked against `guardian::protected` so the list shows only what is
/// actually refused.
const PROTECTED_SAMPLES: &[&str] = &[
    ".git",
    ".github",
    ".ssh",
    ".aws",
    ".claude",
    ".codex",
    ".spectra",
    ".cargo",
    "CODEOWNERS",
    "SECURITY.md",
    "tauri.conf.json",
    "capabilities",
    "assurance",
    "guardian",
    ".env",
    ".env.local",
    "src/main.rs",
    "README.md",
];

/// Guardian's policy tables, computed from the code that enforces them.
#[tauri::command]
pub fn guardian_policies() -> Policies {
    Policies {
        operations: OPERATIONS
            .iter()
            .map(|op| OperationPolicy {
                operation: op,
                decision: match guardian::classify(op) {
                    Decision::Allow => "Allowed (read-only)",
                    Decision::Confirm => "Asks in Guardian's window",
                    Decision::Deny => "Refused",
                },
                session: match (guardian::classify(op), guardian::scope(op)) {
                    (Decision::Allow, _) => "Not needed",
                    (_, Scope::Once) => "Never: asks every time",
                    (_, Scope::Operation) => "This operation in this repository",
                    (_, Scope::Exact) => "Only the identical action",
                },
            })
            .collect(),
        screening: guardian::talk::rules()
            .map(|(rule, isolated, unsandboxed, needles)| ScreeningRule {
                rule,
                isolated,
                unsandboxed,
                examples: needles.iter().take(4).copied().collect(),
            })
            .collect(),
        protected: PROTECTED_SAMPLES
            .iter()
            .copied()
            .filter(|p| guardian::protected(p))
            .collect(),
    }
}

#[cfg(test)]
mod command_thread_tests {
    /// A synchronous Tauri command runs on the main thread. One that waits for
    /// Guardian's gate freezes every window while the gate is held (during a
    /// worktree removal, say), so every command that takes the gate, or is
    /// given the `Runs` state that holds it, is async.
    #[test]
    fn no_synchronous_command_takes_guardians_gate() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut offenders = Vec::new();
        for entry in std::fs::read_dir(&dir).unwrap() {
            let path = entry.unwrap().path();
            if path.extension().and_then(|e| e.to_str()) != Some("rs") {
                continue;
            }
            let text = std::fs::read_to_string(&path).unwrap();
            let lines: Vec<&str> = text.lines().collect();
            for (i, line) in lines.iter().enumerate() {
                if line.trim() != "#[tauri::command]" {
                    continue;
                }
                let Some(sig) = lines[i + 1..].iter().find(|l| l.contains("fn ")) else {
                    continue;
                };
                if sig.contains("async fn") {
                    continue;
                }
                // The body: up to the closing brace at the attribute's indentation.
                let indent = &line[..line.len() - line.trim_start().len()];
                let end = format!("{indent}}}");
                let body: Vec<&str> = lines[i + 1..]
                    .iter()
                    .take_while(|l| l.trim_end() != end)
                    .copied()
                    .collect();
                // Whitespace aside, so `runs\n.gate\n.lock()` counts. A command given
                // the `Runs` state counts too: it can reach the gate through a helper.
                let text: String = body.concat().split_whitespace().collect();
                let takes_runs = text
                    .split_once('{')
                    .is_some_and(|(params, _)| params.contains("Runs>"));
                if text.contains("gate.lock()") || takes_runs {
                    offenders.push(format!("{}: {}", path.display(), sig.trim()));
                }
            }
        }
        assert!(
            offenders.is_empty(),
            "synchronous commands take Guardian's gate: {offenders:#?}"
        );
    }
}
