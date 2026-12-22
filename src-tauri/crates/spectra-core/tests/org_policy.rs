//! An organization policy restricts Guardian's own admission path.
use spectra_core::guardian::{org::OrgPolicy, Assignment, Guardian, Session};

fn assignment(provider: &str, slot: u16, isolated: bool) -> Assignment {
    Assignment {
        session: Session {
            repo: "r1".into(),
            provider: provider.into(),
            slot,
        },
        revision: "head1".into(),
        parent: None,
        isolated,
    }
}

#[test]
fn policy_refuses_agents_and_lowers_capacity_but_never_raises_it() {
    let mut g = Guardian::default();
    g.configure(6).unwrap();
    assert!(g
        .request(assignment("claude-code", 1, true), "Fix the parser", false)
        .is_ok());

    g.org = OrgPolicy::parse(r#"{"version":1,"maxConcurrentAgents":2,"allowedAgents":["codex"]}"#)
        .unwrap();
    assert_eq!(g.capacity(), 2);
    let refused = g
        .request(assignment("claude-code", 1, true), "Fix the parser", false)
        .unwrap_err();
    assert!(
        refused.contains("does not allow Claude Code runs"),
        "{refused}"
    );
    assert!(g
        .request(assignment("codex", 1, true), "Fix the parser", false)
        .is_ok());

    // A policy allowing six cannot lift a developer's ceiling of one.
    g.configure(1).unwrap();
    g.org = OrgPolicy::parse(r#"{"version":1,"maxConcurrentAgents":6}"#).unwrap();
    assert_eq!(g.capacity(), 1);
}

#[test]
fn isolated_only_policy_refuses_monitored_runs() {
    let mut g = Guardian::default();
    g.set_mode("r1".into(), true).unwrap();
    assert!(g
        .request(assignment("codex", 1, false), "Fix the parser", false)
        .is_ok());
    g.org = OrgPolicy::parse(r#"{"version":1,"allowMonitoredRuns":false}"#).unwrap();
    let refused = g
        .request(assignment("codex", 1, false), "Fix the parser", false)
        .unwrap_err();
    assert!(refused.contains("only isolated runs"), "{refused}");
}

#[test]
fn a_locked_policy_refuses_every_run() {
    let mut g = Guardian::default();
    g.org = OrgPolicy::locked(
        std::path::Path::new("/etc/spectra/policy.json"),
        "unknown setting".into(),
    );
    for (p, isolated) in [("codex", true), ("claude-code", true)] {
        assert!(g
            .request(assignment(p, 1, isolated), "Fix the parser", false)
            .is_err());
    }
}
