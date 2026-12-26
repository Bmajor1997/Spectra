//! What a conversation may start with, carry and grow to, one limit at a time.
use spectra_core::guardian::{
    talk::{self, Next},
    Assignment, Guardian, Session,
};

const OBJECTIVE: &str = "Check the parser fix";

fn session(provider: &str, slot: u16) -> Session {
    Session {
        repo: "repo".into(),
        provider: provider.into(),
        slot,
    }
}
fn run(g: &mut Guardian, id: u64, to: Session, parent: Option<u64>, prompt: &str, resume: bool) {
    let a = Assignment {
        session: to,
        revision: "head1".into(),
        parent,
        isolated: true,
    };
    let permit = g.request(a, prompt, resume).unwrap();
    g.admit(id, permit, prompt, resume).unwrap();
}
/// Run the prepared turn, reply, and return the turn that follows.
fn take(g: &mut Guardian, id: u64, turn: &Next) -> Option<Next> {
    run(
        g,
        id,
        turn.to.clone(),
        turn.parent,
        &turn.prompt,
        turn.resume,
    );
    g.finish_with(id, true, vec![], Some("Agreed.".into()))
}
/// Guardian with run 1 of Claude Code answered.
fn answered(reply: &str) -> Guardian {
    let mut g = Guardian::default();
    run(&mut g, 1, session("claude-code", 1), None, "review", false);
    g.finish_with(1, true, vec![], Some(reply.into()));
    g
}
fn pair(g: &mut Guardian, from: u64, slot: u16, objective: &str) -> Result<Next, String> {
    let purpose = "Independent review";
    g.open_talk("repo", from, slot, purpose, objective, 2, "head1", 0)
}
fn group(g: &mut Guardian, objective: &str, message: &str) -> Result<Next, String> {
    let members = vec![session("claude-code", 1), session("codex", 1)];
    let purpose = "Coordination";
    g.open_group(
        "repo",
        members,
        purpose,
        objective,
        &[3, 3],
        message,
        "head1",
        0,
    )
}

#[test]
fn an_objective_is_one_short_line_without_a_secret() {
    for (objective, fine) in [
        (OBJECTIVE.to_owned(), true),
        ("x".repeat(160), true),
        ("x".repeat(161), false),
        (" ".into(), false),
        ("one\ntwo".into(), false),
        ("one\rtwo".into(), false),
        ("use token = synthetic".into(), false),
    ] {
        let opened = pair(&mut answered("ok"), 1, 1, &objective).is_ok();
        assert_eq!(opened, fine, "pair: {objective:?}");
        let opened = group(&mut Guardian::default(), &objective, "Start").is_ok();
        assert_eq!(opened, fine, "group: {objective:?}");
    }
}

#[test]
fn a_reply_starts_a_conversation_only_while_it_still_holds() {
    for (slot, fine) in [(0, false), (1, true), (999, true), (1000, false)] {
        let opened = pair(&mut answered("ok"), 1, slot, OBJECTIVE).is_ok();
        assert_eq!(opened, fine, "{slot}");
    }
    for (length, fine) in [(talk::MAX_MESSAGE, true), (talk::MAX_MESSAGE + 1, false)] {
        let opened = pair(&mut answered(&"x".repeat(length)), 1, 1, OBJECTIVE).is_ok();
        assert_eq!(opened, fine, "{length}");
    }
    let mut g = answered("ok");
    let moved = g.open_talk("repo", 1, 1, "Handoff", OBJECTIVE, 2, "head2", 0);
    assert!(moved.is_err(), "another commit");
    g.pause("repo".into());
    assert!(pair(&mut g, 1, 1, OBJECTIVE).is_err(), "paused");
}

#[test]
fn a_finished_conversation_can_lead_to_another_with_its_own_number() {
    let mut g = answered("ok");
    let first = pair(&mut g, 1, 1, OBJECTIVE).unwrap();
    let second = take(&mut g, 2, &first).unwrap();
    assert!(take(&mut g, 3, &second).is_none());
    let next = pair(&mut g, 3, 1, OBJECTIVE).unwrap();
    assert_eq!((first.talk, next.talk), (1, 2));
    g.end_talk(next.talk, "test");
    assert_eq!(group(&mut g, OBJECTIVE, "Start").unwrap().talk, 3);
}

#[test]
fn a_message_to_a_group_has_a_length_limit_and_a_hold_stops_it() {
    let longest = "x".repeat(talk::GROUP_MESSAGE);
    let too_long = "x".repeat(talk::GROUP_MESSAGE + 1);
    assert!(group(&mut Guardian::default(), OBJECTIVE, &longest).is_ok());
    for message in [too_long.as_str(), " ", "my password = synthetic"] {
        assert!(group(&mut Guardian::default(), OBJECTIVE, message).is_err());
    }
    let mut g = Guardian::default();
    g.pause("repo".into());
    assert!(group(&mut g, OBJECTIVE, "Start").is_err());

    let mut g = Guardian::default();
    let id = group(&mut g, OBJECTIVE, "Start").unwrap().talk;
    assert!(g.note_check("repo", id, &longest).is_ok());
    assert!(g.note_check("repo", id, &too_long).is_err());
    assert!(g.note_check("other", id, "Hello").is_err());
    g.pause("repo".into());
    assert!(g.note_check("repo", id, "Hello").is_err(), "paused");
}

#[test]
fn only_a_group_in_its_own_repository_takes_the_developers_next_message() {
    let mut g = answered("ok");
    let id = pair(&mut g, 1, 1, OBJECTIVE).unwrap().talk;
    assert!(g.note_check("repo", id, "Hello").is_err());
    g.end_talk(id, "test");
    assert!(g.continue_check("repo", id, 1, "Go on", "head1").is_err());
    let id = group(&mut g, OBJECTIVE, "Start").unwrap().talk;
    g.end_talk(id, "test");
    assert!(g.continue_check("other", id, 1, "Go on", "head1").is_err());
    assert_eq!(g.continue_check("repo", id, 1, "Go on", "head1"), Ok(2));
}

#[test]
fn a_group_grows_to_its_turn_limit_and_no_further() {
    let mut g = Guardian::default();
    let mut turn = group(&mut g, OBJECTIVE, "Start").unwrap();
    let (id, mut used) = (turn.talk, 0);
    loop {
        used += 1;
        if let Some(next) = take(&mut g, used, &turn) {
            turn = next;
        } else if used < talk::GROUP_TURNS as u64 {
            turn = g.continue_group("repo", id, 3, "Go on", "head1").unwrap();
        } else {
            break;
        }
    }
    assert_eq!(g.talks("repo")[0].log.len(), talk::GROUP_TURNS);
    assert!(g.continue_check("repo", id, 1, "Go on", "head1").is_err());
}
