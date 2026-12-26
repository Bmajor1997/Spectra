//! Guardian's live activity feed for the security center.
//!
//! The on-disk journal stays digest-only. This feed is a short in-memory list
//! for this session: each journal event with a category, severity and
//! outcome from a fixed table, the responsible party when the subject names
//! one, and a short preview of the affected resource. Previews that look
//! sensitive are withheld. Nothing here is written to disk.
use serde::Serialize;
use std::collections::VecDeque;

use super::talk::Severity;

/// How many events the feed keeps.
pub const KEEP: usize = 500;
const PREVIEW: usize = 160;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Activity {
    pub seq: u64,
    pub at_ms: u128,
    pub event: String,
    pub category: &'static str,
    pub severity: Severity,
    pub outcome: &'static str,
    /// Who it concerns: an agent session label, "You" or "Spectra".
    pub actor: String,
    pub resource: String,
    /// The repository key (`r` and 16 hex digits) when the subject names one.
    pub repo: Option<String>,
}

/// Category, severity and outcome for a journal event. Unknown events are
/// shown as informational records rather than guessed at.
pub fn describe(event: &str) -> (&'static str, Severity, &'static str) {
    use Severity::*;
    match event {
        "operation-request" => ("Authorization", Info, "Requested"),
        "operation-approved" => ("Authorization", Low, "Approved once"),
        "operation-denied" => ("Authorization", Low, "Denied"),
        "operation-expired" => ("Authorization", Low, "Expired"),
        "operation-refused-by-policy" => ("Authorization", Low, "Refused by organization policy"),
        "operation-session-grant" => ("Authorization", Moderate, "Approved for the session"),
        "operation-granted-use" => ("Authorization", Info, "Allowed by a session approval"),
        "session-grants-revoked" => ("Authorization", Info, "Session approvals revoked"),
        "launch-request" => ("Agent", Info, "Requested"),
        "launch-approved" => ("Agent", Moderate, "Started"),
        "launch-denied" => ("Agent", Low, "Denied"),
        "process-success" => ("Agent", Info, "Completed"),
        "process-incomplete" => ("Agent", Low, "Ended with actions refused"),
        "process-failed" => ("Agent", Low, "Failed"),
        "interrupt-exit" => ("Agent", Low, "Stopped"),
        "relay-request" => ("Communication", Info, "Handoff requested"),
        "relay-approved" => ("Communication", Moderate, "Delivered"),
        "talk-request" => ("Communication", Info, "Conversation requested"),
        "talk-denied" => ("Communication", Low, "Conversation denied"),
        "talk-open" => ("Communication", Moderate, "Conversation approved"),
        "group-request" => ("Communication", Info, "Group message requested"),
        "group-denied" => ("Communication", Low, "Group message denied"),
        "group-open" => ("Communication", Moderate, "Group conversation approved"),
        "group-continue" => ("Communication", Moderate, "Group message approved"),
        "group-note" => (
            "Communication",
            Moderate,
            "Message added to a talking group",
        ),
        "talk-turn" => ("Communication", Info, "Message carried"),
        "talk-turn-refused" => ("Communication", Moderate, "Turn refused"),
        "talk-stopped" => ("Communication", Info, "Conversation stopped"),
        "talk-held" => ("Incident", High, "Conversation held"),
        "blocked" => ("Policy violation", High, "Blocked"),
        "launch-over-ceiling" => ("Policy violation", High, "Blocked at the launch ceiling"),
        "sharing-blocked" => ("Policy violation", High, "Blocked"),
        "hold-high" => ("Incident", High, "Worktree held"),
        "quarantine" => ("Quarantine", Critical, "Quarantined"),
        "release-hold" => ("Recovery", Moderate, "Released"),
        "worktree-paused" => ("Emergency stop", High, "Worktree stopped"),
        "global-pause" => ("Emergency stop", High, "All agents stopped"),
        "signal-sent" => ("Emergency stop", Info, "Stop signal sent"),
        "signal-unconfirmed" => ("Emergency stop", Moderate, "Stop unconfirmed"),
        "resume-consent" => ("Recovery", Moderate, "Dispatch resumed"),
        "policy-consent" => ("Policy", Moderate, "Change approved"),
        "policy-changed" => ("Policy", Moderate, "Changed"),
        "org-policy-active" => ("Policy", Info, "Organization policy in effect"),
        "org-policy-locked" => ("Policy", High, "Organization policy unusable: runs locked"),
        "controlled-request" | "cell-request" => ("Agent", Info, "Task requested"),
        "controlled-consent" | "cell-consent" => ("Agent", Moderate, "Task approved"),
        "controlled-denied" | "cell-denied" => ("Agent", Low, "Task denied"),
        "cell-provider-call" => ("Resource access", Info, "Provider call"),
        "cell-invalidated" => ("Agent", Moderate, "Task invalidated"),
        "cell-checkpoint-intent" => ("Recovery", Info, "Checkpoint"),
        "v2-start" => ("Audit", Info, "Audit log started"),
        "audit-anchor-mismatch" => (
            "Audit",
            Critical,
            "Journal does not match its key-store checkpoint",
        ),
        "audit-anchor-accept" => (
            "Audit",
            High,
            "Journal accepted as it is after a checkpoint mismatch",
        ),
        "assignment-created" => ("Assignment", Low, "Created"),
        "assignment-changed" => ("Assignment", Low, "Changed"),
        "assignment-widened" => ("Assignment", Moderate, "Widened with approval"),
        "assignment-denied" => ("Assignment", Low, "Change denied"),
        "assignment-state" => ("Assignment", Info, "Status changed"),
        "assignment-verified" => ("Assignment", Low, "Verification accepted"),
        "assignment-run-refused" => ("Assignment", Low, "Run refused"),
        "assignment-relay-refused" => ("Communication", Low, "Refused by the assignment"),
        "assignment-out-of-scope" => ("Policy violation", High, "Out of scope (observed)"),
        "read-only-write" => (
            "Policy violation",
            High,
            "Read-only run reported a write; run stopped",
        ),
        "assignments-unreadable" => ("Audit", Moderate, "Assignment file unreadable"),
        "assignments-save-failed" => ("Audit", Moderate, "Assignment board could not be saved"),
        _ => ("Other", Info, "Recorded"),
    }
}

/// An agent session label ("CL-01", "CX-02") if the subject names a session.
/// `describe`, made specific where the live subject says more than the
/// event name. Guardian policy changes record `{repo}/{action}/{capacity}`.
fn refine(event: &str, subject: &str) -> (&'static str, Severity, &'static str) {
    if event == "policy-changed" {
        let action = subject.rsplit('/').nth(1).unwrap_or("");
        match action {
            "release" => return ("Recovery", Severity::Moderate, "Holds released"),
            "monitored" => {
                return (
                    "Policy",
                    Severity::High,
                    "Monitored mode enabled (unsandboxed)",
                )
            }
            "offline" => return ("Policy", Severity::Moderate, "Offline profile required"),
            "capacity" => return ("Policy", Severity::Moderate, "Launch ceiling changed"),
            _ => {}
        }
    }
    describe(event)
}

pub fn actor(event: &str, subject: &str) -> String {
    let provider = ["provider: \"", "provider:\""]
        .iter()
        .find_map(|k| subject.split_once(k).map(|(_, r)| r))
        .and_then(|r| r.split('"').next());
    let slot = subject.split_once("slot: ").and_then(|(_, r)| {
        r.chars()
            .take_while(char::is_ascii_digit)
            .collect::<String>()
            .parse::<u16>()
            .ok()
    });
    if let (Some(p), Some(s)) = (provider, slot) {
        let label = match p {
            "codex" => "CX",
            "claude-code" => "CL",
            "codex-cell" | "claude-cell" => "Task",
            "openai-api" | "anthropic-api" => "Review",
            _ => "Agent",
        };
        return format!("{label}-{s:02}");
    }
    if let Some(rest) = subject.strip_prefix("talk ") {
        // "talk 3 from CX-01 in …": the sender of a held message.
        if let Some((_, from)) = rest.split_once(" from ") {
            if let Some(who) = from.split_whitespace().next() {
                return who.to_owned();
            }
        }
        if let Some((_, to)) = rest.split_once("→ ") {
            return to.trim().to_owned();
        }
    }
    if event == "assignment-out-of-scope" {
        // "assignment 2 in r…: CX-01 run #4 touched path"
        if let Some(who) = subject
            .split_once(": ")
            .and_then(|(_, r)| r.split_whitespace().next())
        {
            return who.to_owned();
        }
    }
    match event {
        e if e.starts_with("operation-")
            || (e.starts_with("assignment-")
                && !matches!(e, "assignment-out-of-scope" | "assignment-run-refused" | "assignment-relay-refused"))
            || e.ends_with("-consent")
            || e == "global-pause"
            || e == "worktree-paused"
            // Applied only after your approval, or by your own button.
            || e == "policy-changed"
            || e == "session-grants-revoked" =>
        {
            "You".into()
        }
        _ => "Spectra".into(),
    }
}

/// The repository key a subject names, if any (see `RepoId::for_root`).
pub fn repo(subject: &str) -> Option<String> {
    subject
        .split(|c: char| !c.is_ascii_alphanumeric())
        .find(|t| {
            t.len() == 17 && t.starts_with('r') && t[1..].bytes().all(|b| b.is_ascii_hexdigit())
        })
        .map(str::to_owned)
}

/// `{run}/Assignment { session: Session { … }, revision: "…", parent: …, isolated: … }`,
/// the subject of agent run events, as a readable line.
fn run_line(subject: &str) -> Option<String> {
    let (run, rest) = subject.split_once("/Assignment { ")?;
    let run: u64 = run.parse().ok()?;
    let field = |key: &str| {
        rest.split_once(key)
            .map(|(_, r)| r.trim_start_matches('"'))
            .and_then(|r| r.split(['"', ',', ' ', '}']).next())
            .map(str::to_owned)
    };
    let mut line = format!("run #{run} · {}", actor("", subject));
    // The revision field is a digest of branch and HEAD, not a commit: not shown.
    if let Some(p) = field("parent: Some(") {
        line.push_str(&format!(" · handoff from run #{}", p.trim_end_matches(')')));
    }
    if field("isolated: ").as_deref() == Some("true") {
        line.push_str(" · offline profile");
    }
    Some(line)
}

/// A short preview of what the event concerns; withheld when it looks sensitive.
pub fn resource(subject: &str) -> String {
    if super::sensitive(subject) {
        return "[withheld: looks sensitive]".into();
    }
    if let Some(line) = run_line(subject) {
        return line;
    }
    if subject.starts_with("Session { ") {
        return format!("{} session", actor("", subject));
    }
    // A quarantine names the run first: "3/Session { … }".
    if let Some((run, rest)) = subject.split_once('/') {
        if !run.is_empty()
            && run.bytes().all(|b| b.is_ascii_digit())
            && rest.starts_with("Session { ")
        {
            return format!("Run {run} · {} session", actor("", rest));
        }
    }
    let one: String = subject.split_whitespace().collect::<Vec<_>>().join(" ");
    if one.chars().count() > PREVIEW {
        format!("{}…", one.chars().take(PREVIEW).collect::<String>())
    } else {
        one
    }
}

/// The timeline entry for a journal event. Everything the journal records is
/// Spectra's own decision or observation, except an accepted independent
/// verification, which is a verified outcome.
pub fn to_entry(a: &Activity) -> crate::timeline::Entry {
    use crate::timeline::{Entry, Source};
    let severity = serde_json::to_value(a.severity)
        .ok()
        .and_then(|v| v.as_str().map(str::to_owned))
        .unwrap_or_default();
    let source = if a.event == "assignment-verified" {
        Source::Verified
    } else {
        Source::Observed
    };
    Entry::new(
        a.at_ms as u64,
        a.category,
        &a.event,
        a.outcome,
        &severity,
        &a.actor,
        source,
        &a.resource,
    )
}

#[derive(Default)]
pub struct Feed {
    seq: u64,
    items: VecDeque<Activity>,
}

impl Feed {
    pub fn push(&mut self, at_ms: u128, event: &str, subject: &str) {
        let (category, severity, outcome) = refine(event, subject);
        self.seq += 1;
        if self.items.len() == KEEP {
            self.items.pop_front();
        }
        self.items.push_back(Activity {
            seq: self.seq,
            at_ms,
            event: event.into(),
            category,
            severity,
            outcome,
            actor: actor(event, subject),
            resource: resource(subject),
            repo: repo(subject),
        });
    }
    pub fn last(&self) -> Option<&Activity> {
        self.items.back()
    }
    /// Events newer than `after`, oldest first, at most `limit`.
    pub fn since(&self, after: u64, limit: usize) -> Vec<Activity> {
        let newer: Vec<_> = self.items.iter().filter(|a| a.seq > after).collect();
        let skip = newer.len().saturating_sub(limit);
        newer.into_iter().skip(skip).cloned().collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn run_subjects_read_as_a_line() {
        let s = r#"4/Assignment { session: Session { repo: "r0123456789abcdef", provider: "codex", slot: 1 }, revision: "a1b2c3d4e5f6a7b8", parent: Some(2), isolated: true }"#;
        assert_eq!(
            resource(s),
            "run #4 · CX-01 · handoff from run #2 · offline profile"
        );
        assert_eq!(repo(s).as_deref(), Some("r0123456789abcdef"));
        let plain = r#"9/Assignment { session: Session { repo: "r0123456789abcdef", provider: "claude-code", slot: 2 }, revision: "", parent: None, isolated: false }"#;
        assert_eq!(resource(plain), "run #9 · CL-02");
        let session = r#"Session { repo: "r0123456789abcdef", provider: "claude-code", slot: 1 }"#;
        assert_eq!(resource(session), "CL-01 session");
    }

    #[test]
    fn events_get_a_fixed_category_severity_and_outcome() {
        assert_eq!(
            describe("quarantine"),
            ("Quarantine", Severity::Critical, "Quarantined")
        );
        assert_eq!(describe("operation-denied").2, "Denied");
        // Told apart from other refusals, and no less serious.
        assert_eq!(describe("launch-over-ceiling").0, describe("blocked").0);
        assert_eq!(describe("launch-over-ceiling").1, describe("blocked").1);
        assert_ne!(describe("launch-over-ceiling").2, describe("blocked").2);
        assert_eq!(refine("policy-changed", "r1/release/2").2, "Holds released");
        assert_eq!(actor("policy-changed", "r1/release/2"), "You");
        assert_eq!(
            actor(
                "talk-held",
                "talk 3 from CX-01 in r0123456789abcdef: Bypass"
            ),
            "CX-01"
        );
        assert_eq!(describe("talk-held").1, Severity::High);
        assert_eq!(refine("policy-changed", "r1/monitored/1").1, Severity::High);
        assert_eq!(refine("policy-changed", "r1/other/1").2, "Changed");
        assert_eq!(
            describe("something-new"),
            ("Other", Severity::Info, "Recorded")
        );
    }

    #[test]
    fn the_repository_comes_from_the_subject() {
        let s = r#"Session { repo: "r9b30e32fe12d151e", provider: "codex", slot: 2 }"#;
        assert_eq!(repo(s).as_deref(), Some("r9b30e32fe12d151e"));
        assert_eq!(
            repo("r9b30e32fe12d151e/release/1").as_deref(),
            Some("r9b30e32fe12d151e")
        );
        assert_eq!(repo("all"), None);
        assert_eq!(repo("rxyz0e32fe12d151e/x"), None);
    }

    #[test]
    fn the_responsible_party_comes_from_the_subject() {
        let s = r#"Session { repo: "r", provider: "codex", slot: 2 }"#;
        assert_eq!(actor("launch-request", s), "CX-02");
        assert_eq!(actor("quarantine", &format!("7/{s}")), "CX-02");
        assert_eq!(actor("talk-turn", "talk 3 → CL-01"), "CL-01");
        assert_eq!(actor("operation-approved", "\"/r\" save x"), "You");
        assert_eq!(actor("v2-start", "local"), "Spectra");
        let a = "assignment 2 in r0123456789abcdef";
        assert_eq!(actor("assignment-created", a), "You");
        assert_eq!(
            actor(
                "assignment-out-of-scope",
                &format!("{a}: CX-01 run #4 touched README.md")
            ),
            "CX-01"
        );
        assert_eq!(repo(a).as_deref(), Some("r0123456789abcdef"));
    }

    #[test]
    fn a_quarantined_run_reads_as_its_run_and_session() {
        let s = r#"3/Session { repo: "r194f29c9512ddd67", provider: "claude-code", slot: 1 }"#;
        assert_eq!(resource(s), "Run 3 · CL-01 session");
    }

    #[test]
    fn previews_are_short_and_sensitive_ones_withheld() {
        assert_eq!(resource("token = abc"), "[withheld: looks sensitive]");
        assert!(resource(&"a ".repeat(400)).ends_with('…'));
        assert_eq!(resource("\"/r\"  save\n src/a.rs"), "\"/r\" save src/a.rs");
    }

    #[test]
    fn the_feed_keeps_the_newest_and_reads_incrementally() {
        let mut f = Feed::default();
        for i in 0..(KEEP + 5) {
            f.push(i as u128, "process-success", "x");
        }
        assert_eq!(f.since(0, 10_000).len(), KEEP);
        let last = f.since(0, 1);
        assert_eq!(last.len(), 1);
        assert!(f.since(last[0].seq, 10).is_empty());
    }
}
