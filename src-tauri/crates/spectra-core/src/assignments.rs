//! Assignments for the Mission Control board (master brief §18, §19, §25).
//!
//! An assignment is the developer's authorization for a piece of work: who
//! takes part, the objective, the repository paths in scope, how the agents
//! may communicate, what it depends on and its priority. Everything here is
//! deterministic and owned by the native side: the web page proposes, this
//! module validates, and the app asks Guardian before anything that widens
//! what agents may do.
//!
//! Status is never inferred from agent output. A run's process exit is
//! recorded as an outcome, the developer marks work completed, and "verified"
//! needs a successful verification run by a session that did not do the work,
//! started after completion.
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::Path;

pub const MAX_TITLE: usize = 120;
pub const MAX_OBJECTIVE: usize = 4000;
pub const MAX_PARTICIPANTS: usize = 6;
pub const MAX_SCOPE: usize = 32;
pub const MAX_ASSIGNMENTS: usize = 200;
const MAX_HISTORY: usize = 100;
const MAX_RUNS: usize = 100;
/// The whole repository.
pub const EVERYTHING: &str = ".";
pub const OUTSIDE_REPOSITORY: &str = "(outside the repository)";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    Planned,
    Active,
    Paused,
    Completed,
    Verified,
    Cancelled,
}

/// Autonomy level (brief §25), ordered from least to most permissive. Each
/// level is a fixed set of [`Rules`] that Spectra itself applies; agents cannot
/// change an assignment, so they cannot raise their own level.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Level {
    Observer,
    Controlled,
    Supervised,
    Collaborative,
    Delegated,
}

/// A new draft without a level is Supervised. Assignments saved before levels
/// existed keep their mode's limits instead (see `Board::settle`).
impl Default for Level {
    fn default() -> Self {
        Level::Supervised
    }
}

pub const LEVELS: [Level; 5] = [
    Level::Observer,
    Level::Controlled,
    Level::Supervised,
    Level::Collaborative,
    Level::Delegated,
];

/// What a level allows. Execution and communication are authorized separately:
/// every run is approved in Guardian's window, and every handoff or
/// conversation needs its own approval as well.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Rules {
    pub level: Level,
    /// Offered by Spectra. An unsupported level cannot be chosen.
    pub supported: bool,
    pub summary: &'static str,
    /// Work runs are launched with the CLI's own read-only permission setting,
    /// and a run that reports changing a file is stopped.
    pub read_only: bool,
    /// Work runs must use Guardian's offline profile (no worktree, no network).
    pub isolated_only: bool,
    /// One-hop Relay handoffs from the assignment's runs, each approved.
    pub handoffs: bool,
    /// Agent conversations between participants, approved once.
    pub conversations: bool,
}

impl Level {
    pub fn rules(self) -> Rules {
        let r = |supported, summary, read_only, isolated_only, handoffs, conversations| Rules {
            level: self,
            supported,
            summary,
            read_only,
            isolated_only,
            handoffs,
            conversations,
        };
        match self {
            Level::Observer => r(true, "Agents read and report. Runs are read-only and no agent-to-agent communication is allowed.", true, false, false, false),
            Level::Controlled => r(true, "Agents work only in Guardian's offline profile: a copy of the repository with no network and no access to your worktree. Handoffs are approved one at a time.", false, true, true, false),
            Level::Supervised => r(true, "Agents work in your worktree, each run approved by you. Handoffs are approved one at a time.", false, false, true, false),
            Level::Collaborative => r(true, "As Supervised, and participants may hold conversations you approve once.", false, false, true, true),
            Level::Delegated => r(false, "Not offered: it would let agents start runs without your approval for each one, and Spectra has no enforced spend or time budget and cannot contain unsandboxed CLIs.", false, false, true, true),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Priority {
    Low,
    Normal,
    High,
    Urgent,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    Work,
    Verify,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Outcome {
    Succeeded,
    /// The CLI finished, but refused some of what the agent tried.
    Incomplete,
    Failed,
    Stopped,
    /// Spectra closed before the run ended; the result is unknown.
    Interrupted,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
pub struct Participant {
    pub provider: String,
    pub slot: u16,
}

impl Participant {
    pub fn label(&self) -> String {
        format!(
            "{}-{:02}",
            if self.provider == "codex" { "CX" } else { "CL" },
            self.slot
        )
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunRecord {
    pub run: u64,
    /// Identifies the Spectra launch, since run numbers restart.
    pub launch: u64,
    pub who: Participant,
    pub role: Role,
    pub started_ms: u64,
    pub ended_ms: Option<u64>,
    pub outcome: Option<Outcome>,
    /// Repository paths the run touched outside the assignment's scope (observed, not prevented).
    #[serde(default)]
    pub outside_scope: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Change {
    pub at_ms: u64,
    pub what: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Assignment {
    pub id: u64,
    pub title: String,
    pub objective: String,
    pub participants: Vec<Participant>,
    pub scope: Vec<String>,
    #[serde(default)]
    pub level: Level,
    pub depends_on: Vec<u64>,
    pub priority: Priority,
    pub status: Status,
    /// Who authorized it. Only the developer can create assignments.
    pub owner: String,
    pub created_ms: u64,
    pub updated_ms: u64,
    pub completed_ms: Option<u64>,
    pub runs: Vec<RunRecord>,
    pub history: Vec<Change>,
    /// Every session that ever started a work run here, kept even after its
    /// run records are dropped or it stops being a participant: none of them
    /// can verify this work.
    #[serde(default)]
    pub workers: Vec<Participant>,
    /// The communication mode of files saved before levels existed; read once
    /// on load and never written back.
    #[serde(default, rename = "mode", skip_serializing)]
    legacy_mode: Option<String>,
}

/// What the developer proposes when creating or editing.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Draft {
    pub title: String,
    pub objective: String,
    pub participants: Vec<Participant>,
    pub scope: Vec<String>,
    #[serde(default)]
    pub level: Level,
    pub depends_on: Vec<u64>,
    pub priority: Priority,
}

/// Where an assignment belongs on the board.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Column {
    Planned,
    Active,
    Blocked,
    Completed,
    Verified,
    Paused,
    Cancelled,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Action {
    Start,
    Pause,
    Resume,
    Cancel,
    Complete,
    Reopen,
    Verify,
}

/// A repository path in canonical scope form, or an error.
pub fn scope_entry(raw: &str) -> Result<String, String> {
    let s = raw.trim().replace('\\', "/");
    if s.is_empty() {
        return Err("Empty scope entry".into());
    }
    if s == EVERYTHING || s == "./" {
        return Ok(EVERYTHING.into());
    }
    let s = s.trim_start_matches("./").trim_end_matches('/');
    if s.starts_with('/')
        || s.contains(':')
        || s.split('/').any(|p| p.is_empty() || p == "." || p == "..")
    {
        return Err(format!("Not a path inside the repository: {raw}"));
    }
    if crate::guardian::protected(s) {
        return Err(format!("Protected path cannot be in scope: {raw}"));
    }
    Ok(s.to_owned())
}

/// Whether a repository-relative path is inside the scope.
pub fn in_scope(scope: &[String], path: &str) -> bool {
    let p = path.replace('\\', "/");
    let p = p.trim_start_matches("./");
    scope
        .iter()
        .any(|s| s == EVERYTHING || p == s || p.starts_with(&format!("{s}/")))
}

impl Assignment {
    pub fn blocked_by<'a>(&self, all: &'a [Assignment]) -> Vec<&'a Assignment> {
        self.depends_on
            .iter()
            .filter_map(|d| all.iter().find(|a| a.id == *d))
            .filter(|a| !matches!(a.status, Status::Completed | Status::Verified))
            .collect()
    }
    pub fn column(&self, all: &[Assignment]) -> Column {
        match self.status {
            Status::Planned | Status::Active if !self.blocked_by(all).is_empty() => Column::Blocked,
            Status::Planned => Column::Planned,
            Status::Active => Column::Active,
            Status::Paused => Column::Paused,
            Status::Completed => Column::Completed,
            Status::Verified => Column::Verified,
            Status::Cancelled => Column::Cancelled,
        }
    }
    fn running(&self) -> bool {
        self.runs.iter().any(|r| r.outcome.is_none())
    }
    /// Did this session do any of the work: a participant now, or one that
    /// ever ran a work run here.
    pub fn did_work(&self, who: &Participant) -> bool {
        self.participants.contains(who)
            || self.workers.contains(who)
            || self
                .runs
                .iter()
                .any(|r| r.role == Role::Work && r.who == *who)
    }
    /// What a run is authorized under: objective, scope, sessions, communication,
    /// dependencies and status. A run approved under one set of terms is refused
    /// if they changed while Guardian's window was open.
    pub fn terms(&self) -> String {
        serde_json::json!([
            self.objective,
            self.scope,
            self.participants,
            self.level,
            self.status,
            self.depends_on
        ])
        .to_string()
    }
    /// The verification that justifies "verified": a successful run in the
    /// verify role, by a session that is not a participant, after completion.
    pub fn independent_verification(&self) -> Option<&RunRecord> {
        let done = self.completed_ms?;
        self.runs.iter().rev().find(|r| {
            r.role == Role::Verify
                && r.outcome == Some(Outcome::Succeeded)
                && r.started_ms >= done
                && !self.did_work(&r.who)
        })
    }
    fn note(&mut self, now: u64, what: String) {
        self.updated_ms = now;
        if self.history.len() == MAX_HISTORY {
            self.history.remove(0);
        }
        self.history.push(Change { at_ms: now, what });
    }
}

/// Does `new` let agents do more than `old`? Such edits need Guardian's approval.
pub fn widens(old: &Assignment, new: &Draft, all: &[Assignment]) -> Vec<&'static str> {
    let mut why = vec![];
    // Dropping a dependency that is not done yet unblocks work.
    if old
        .blocked_by(all)
        .iter()
        .any(|b| !new.depends_on.contains(&b.id))
    {
        why.push("removes an unfinished dependency");
    }
    if new
        .participants
        .iter()
        .any(|p| !old.participants.contains(p))
    {
        why.push("adds participants");
    }
    if new.scope.iter().any(|s| {
        !old.scope
            .iter()
            .any(|o| in_scope(std::slice::from_ref(o), s) || o == s)
    }) {
        why.push("widens the scope");
    }
    if new.level > old.level {
        why.push("raises the autonomy level");
    }
    if new.objective.trim() != old.objective {
        why.push("changes the objective");
    }
    why
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Board {
    pub next_id: u64,
    pub items: Vec<Assignment>,
}

impl Board {
    fn get(&self, id: u64) -> Result<&Assignment, String> {
        self.items
            .iter()
            .find(|a| a.id == id)
            .ok_or_else(|| "No such assignment".into())
    }
    fn get_mut(&mut self, id: u64) -> Result<&mut Assignment, String> {
        self.items
            .iter_mut()
            .find(|a| a.id == id)
            .ok_or_else(|| "No such assignment".into())
    }

    /// Validate and normalize a draft. `editing` is the assignment being changed.
    pub fn check(&self, d: &Draft, editing: Option<u64>) -> Result<Draft, String> {
        let title = d.title.trim();
        let objective = d.objective.trim();
        if title.is_empty() || title.chars().count() > MAX_TITLE {
            return Err(format!(
                "A title of 1 to {MAX_TITLE} characters is required"
            ));
        }
        if objective.is_empty() || objective.chars().count() > MAX_OBJECTIVE {
            return Err(format!(
                "An objective of 1 to {MAX_OBJECTIVE} characters is required"
            ));
        }
        if title
            .chars()
            .chain(objective.chars())
            .any(|c| c.is_control() && c != '\n' && c != '\t')
        {
            return Err("Control characters are not allowed".into());
        }
        if d.participants.is_empty() || d.participants.len() > MAX_PARTICIPANTS {
            return Err(format!(
                "Choose 1 to {MAX_PARTICIPANTS} participating agents"
            ));
        }
        if !d.level.rules().supported {
            return Err(format!("The {:?} level is not offered", d.level));
        }
        let mut seen = HashSet::new();
        for p in &d.participants {
            if !matches!(p.provider.as_str(), "codex" | "claude-code")
                || !(1..=999).contains(&p.slot)
            {
                return Err("Only Claude Code and Codex sessions can take part".into());
            }
            if !seen.insert(p) {
                return Err("A participant is listed twice".into());
            }
        }
        if d.scope.is_empty() || d.scope.len() > MAX_SCOPE {
            return Err(format!("Give 1 to {MAX_SCOPE} paths in scope"));
        }
        let mut scope: Vec<String> = d
            .scope
            .iter()
            .map(|s| scope_entry(s))
            .collect::<Result<_, _>>()?;
        scope.sort();
        scope.dedup();
        let mut deps = d.depends_on.clone();
        deps.sort_unstable();
        deps.dedup();
        for dep in &deps {
            if Some(*dep) == editing {
                return Err("An assignment cannot depend on itself".into());
            }
            let other = self
                .get(*dep)
                .map_err(|_| format!("Dependency {dep} does not exist"))?;
            if other.status == Status::Cancelled {
                return Err(format!("Dependency {dep} is cancelled"));
            }
            // A dependency that (transitively) depends on this one would be a cycle.
            if let Some(me) = editing {
                if self.reaches(*dep, me) {
                    return Err(format!("Depending on {dep} would create a cycle"));
                }
            }
        }
        Ok(Draft {
            title: title.into(),
            objective: objective.into(),
            participants: {
                let mut p = d.participants.clone();
                p.sort();
                p
            },
            scope,
            level: d.level,
            depends_on: deps,
            priority: d.priority,
        })
    }

    fn reaches(&self, from: u64, target: u64) -> bool {
        let mut stack = vec![from];
        let mut seen = HashSet::new();
        while let Some(id) = stack.pop() {
            if id == target {
                return true;
            }
            if seen.insert(id) {
                if let Ok(a) = self.get(id) {
                    stack.extend(&a.depends_on);
                }
            }
        }
        false
    }

    /// Add a checked draft. Call only after the developer approved it.
    pub fn create(&mut self, d: Draft, now: u64) -> Result<u64, String> {
        if self.items.len() >= MAX_ASSIGNMENTS {
            return Err("Too many assignments in this repository".into());
        }
        let d = self.check(&d, None)?;
        self.next_id += 1;
        let id = self.next_id;
        let mut a = Assignment {
            id,
            title: d.title,
            objective: d.objective,
            participants: d.participants,
            scope: d.scope,
            level: d.level,
            depends_on: d.depends_on,
            priority: d.priority,
            status: Status::Planned,
            owner: "You".into(),
            created_ms: now,
            updated_ms: now,
            completed_ms: None,
            runs: vec![],
            history: vec![],
            workers: vec![],
            legacy_mode: None,
        };
        a.note(now, "Created by you".into());
        self.items.push(a);
        Ok(id)
    }

    /// Apply a checked edit. Widening edits must have been approved by the caller.
    pub fn edit(&mut self, id: u64, d: Draft, now: u64) -> Result<(), String> {
        let d = self.check(&d, Some(id))?;
        let a = self.get_mut(id)?;
        if matches!(a.status, Status::Cancelled | Status::Verified) {
            return Err("A cancelled or verified assignment cannot be edited".into());
        }
        if a.running() {
            return Err("Wait for its runs to end before editing".into());
        }
        let mut what = vec![];
        if a.title != d.title {
            what.push("title");
        }
        if a.objective != d.objective {
            what.push("objective");
        }
        if a.participants != d.participants {
            what.push("participants");
        }
        if a.scope != d.scope {
            what.push("scope");
        }
        if a.level != d.level {
            what.push("autonomy level");
        }
        if a.depends_on != d.depends_on {
            what.push("dependencies");
        }
        if a.priority != d.priority {
            what.push("priority");
        }
        if what.is_empty() {
            return Ok(());
        }
        // Completed work changed in what it was meant to do: a verification
        // run before this edit no longer counts.
        let reviewed_terms = what
            .iter()
            .any(|w| matches!(*w, "objective" | "participants" | "scope"));
        if a.status == Status::Completed && reviewed_terms {
            a.completed_ms = Some(now);
        }
        a.title = d.title;
        a.objective = d.objective;
        a.participants = d.participants;
        a.scope = d.scope;
        a.level = d.level;
        a.depends_on = d.depends_on;
        a.priority = d.priority;
        let changed = format!("You changed the {}", what.join(", "));
        a.note(now, changed);
        Ok(())
    }

    pub fn act(&mut self, id: u64, action: Action, now: u64) -> Result<(), String> {
        let blocked = {
            let a = self.get(id)?;
            a.blocked_by(&self.items)
                .iter()
                .map(|b| b.id)
                .collect::<Vec<_>>()
        };
        let a = self.get_mut(id)?;
        let (next, what) = match (action, a.status) {
            (Action::Start, Status::Planned) | (Action::Resume, Status::Paused) => {
                if !blocked.is_empty() {
                    return Err(format!("Blocked by assignment {}", join(&blocked)));
                }
                (Status::Active, "You started it")
            }
            (Action::Pause, Status::Active) => (Status::Paused, "You paused it"),
            (Action::Cancel, s) if !matches!(s, Status::Cancelled | Status::Verified) => {
                (Status::Cancelled, "You cancelled it")
            }
            (Action::Complete, Status::Active) => {
                if a.running() {
                    return Err("Wait for its runs to end before marking it completed".into());
                }
                (Status::Completed, "You marked the work completed")
            }
            (Action::Reopen, Status::Completed | Status::Verified) => {
                (Status::Active, "You reopened it")
            }
            (Action::Verify, Status::Completed) => {
                let Some(v) = a.independent_verification() else {
                    return Err("Verification needs a successful verification run by a session that did not do the work, after it was completed".into());
                };
                let who = v.who.label();
                a.status = Status::Verified;
                a.note(now, format!("You accepted the verification by {who}"));
                return Ok(());
            }
            _ => return Err("That change is not allowed in this state".into()),
        };
        a.status = next;
        a.completed_ms = match next {
            Status::Completed => Some(now),
            Status::Active => None,
            _ => a.completed_ms,
        };
        a.note(now, what.into());
        Ok(())
    }

    /// May this session start a run of this role under the assignment?
    pub fn admits(&self, id: u64, who: &Participant, role: Role) -> Result<&Assignment, String> {
        let a = self.get(id)?;
        match role {
            Role::Work => {
                if a.status != Status::Active {
                    return Err("The assignment is not active".into());
                }
                if !a.blocked_by(&self.items).is_empty() {
                    return Err("The assignment is blocked by its dependencies".into());
                }
                if !a.participants.contains(who) {
                    return Err(format!(
                        "{} is not a participant in this assignment",
                        who.label()
                    ));
                }
            }
            Role::Verify => {
                if a.status != Status::Completed {
                    return Err("Only completed work can be verified".into());
                }
                if a.did_work(who) {
                    return Err(
                        "Independent verification needs a session that did not do the work".into(),
                    );
                }
            }
        }
        if a.runs.iter().any(|r| r.outcome.is_none() && r.who == *who) {
            return Err(format!(
                "{} already has a run in progress here",
                who.label()
            ));
        }
        Ok(a)
    }

    pub fn started(
        &mut self,
        id: u64,
        run: u64,
        launch: u64,
        who: Participant,
        role: Role,
        now: u64,
    ) -> Result<(), String> {
        let a = self.get_mut(id)?;
        if a.runs.len() >= MAX_RUNS {
            // Make room by dropping the oldest finished run, never one still in
            // progress or the verification that justifies the status.
            let keep = a.independent_verification().map(|v| (v.run, v.launch));
            let Some(i) = a
                .runs
                .iter()
                .position(|r| r.outcome.is_some() && Some((r.run, r.launch)) != keep)
            else {
                return Err("Too many runs in progress under this assignment".into());
            };
            a.runs.remove(i);
        }
        if role == Role::Work && !a.workers.contains(&who) {
            a.workers.push(who.clone());
        }
        let what = format!(
            "{} started {} run #{run}",
            who.label(),
            if role == Role::Verify {
                "a verification"
            } else {
                "a work"
            }
        );
        a.runs.push(RunRecord {
            run,
            launch,
            who,
            role,
            started_ms: now,
            ended_ms: None,
            outcome: None,
            outside_scope: vec![],
        });
        a.note(now, what);
        Ok(())
    }

    /// The assignment a run of this launch belongs to.
    pub fn of_run(&self, run: u64, launch: u64) -> Option<&Assignment> {
        self.items
            .iter()
            .find(|a| a.runs.iter().any(|r| r.run == run && r.launch == launch))
    }

    /// A session outside the participants received a Relay handoff from one
    /// of this assignment's runs. Its run is not linked to the assignment, but
    /// it may change the assignment's work, so it is remembered as a worker and
    /// can never be the assignment's independent verifier.
    pub fn handed_off_to(&mut self, id: u64, who: Participant, now: u64) -> Result<(), String> {
        let a = self.get_mut(id)?;
        if !a.workers.contains(&who) {
            a.workers.push(who.clone());
            a.note(
                now,
                format!("{} received a handoff and may work on it", who.label()),
            );
        }
        Ok(())
    }

    pub fn ended(&mut self, run: u64, launch: u64, outcome: Outcome, now: u64) -> bool {
        for a in &mut self.items {
            if let Some(r) = a
                .runs
                .iter_mut()
                .find(|r| r.run == run && r.launch == launch && r.outcome.is_none())
            {
                r.outcome = Some(outcome);
                r.ended_ms = Some(now);
                let what = format!("Run #{run} by {} ended: {outcome:?}", r.who.label());
                a.note(now, what);
                return true;
            }
        }
        false
    }

    /// Record a file a run touched (`None`: outside the repository). Returns
    /// the assignment and session when this is a new out-of-scope path.
    pub fn touched(&mut self, run: u64, launch: u64, path: Option<&str>) -> Option<(u64, String)> {
        let a = self
            .items
            .iter_mut()
            .find(|a| a.runs.iter().any(|r| r.run == run && r.launch == launch))?;
        if path.is_some_and(|p| in_scope(&a.scope, p)) {
            return None;
        }
        let path = path.unwrap_or(OUTSIDE_REPOSITORY);
        let r = a
            .runs
            .iter_mut()
            .find(|r| r.run == run && r.launch == launch)?;
        if r.outside_scope.iter().any(|p| p == path) || r.outside_scope.len() >= 50 {
            return None;
        }
        r.outside_scope.push(path.to_owned());
        Some((a.id, r.who.label()))
    }

    pub fn columns(&self) -> BTreeMap<u64, Column> {
        self.items
            .iter()
            .map(|a| (a.id, a.column(&self.items)))
            .collect()
    }

    /// After a restart: runs that never reported an end have an unknown result.
    fn settle(&mut self, now: u64) {
        for a in &mut self.items {
            // Saved before levels existed: never allow more than the old mode
            // did. Paused allowed no communication, which only Observer keeps.
            if let Some(mode) = a.legacy_mode.take() {
                a.level = match mode.as_str() {
                    "collaborative" => Level::Collaborative,
                    "supervised" => Level::Supervised,
                    _ => Level::Observer,
                };
                a.history.push(Change {
                    at_ms: now,
                    what: format!(
                        "Level set to {:?} from the earlier \"{mode}\" communication mode",
                        a.level
                    ),
                });
            }
            for r in a.runs.iter_mut().filter(|r| r.outcome.is_none()) {
                r.outcome = Some(Outcome::Interrupted);
                r.ended_ms = Some(now);
            }
        }
    }
}

fn join(ids: &[u64]) -> String {
    ids.iter()
        .map(u64::to_string)
        .collect::<Vec<_>>()
        .join(", ")
}

/// Every repository's board, saved as one file in Spectra's local data.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Store {
    pub version: u32,
    pub boards: BTreeMap<String, Board>,
    /// Set when the file exists but could not be read: saving is refused so
    /// it is never overwritten, and the caller loads again later.
    #[serde(skip)]
    pub unreadable: Option<String>,
}

pub const FILE: &str = "assignments-v1.json";

impl Store {
    /// Load the store. A missing file is an empty store; an unreadable one is
    /// moved aside (never silently overwritten) and reported.
    pub fn load(dir: &Path, now: u64) -> (Store, Option<String>) {
        let path = dir.join(FILE);
        let text = match fs::read_to_string(&path) {
            Ok(t) => t,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                return (
                    Store {
                        version: 1,
                        ..Default::default()
                    },
                    None,
                )
            }
            // Not text: damaged like an unparsable file, so moved aside below.
            Err(e) if e.kind() == std::io::ErrorKind::InvalidData => String::new(),
            Err(_) => {
                let why = "The assignment file could not be read; Spectra will not change assignments until it can be".to_string();
                return (
                    Store {
                        version: 1,
                        unreadable: Some(why.clone()),
                        ..Default::default()
                    },
                    Some(why),
                );
            }
        };
        match serde_json::from_str::<Store>(&text) {
            Ok(mut s) if s.version == 1 => {
                for b in s.boards.values_mut() {
                    b.settle(now);
                }
                (s, None)
            }
            _ => {
                let aside = dir.join(format!("assignments-v1.unreadable-{now}.json"));
                let _ = fs::rename(&path, &aside);
                (
                    Store {
                        version: 1,
                        ..Default::default()
                    },
                    Some(format!(
                        "The assignment file was unreadable and was moved to {}",
                        aside.display()
                    )),
                )
            }
        }
    }

    /// Write atomically: a temporary file, then rename.
    pub fn save(&self, dir: &Path) -> Result<(), String> {
        if let Some(why) = &self.unreadable {
            return Err(why.clone());
        }
        fs::create_dir_all(dir).map_err(|_| "Cannot create the data directory")?;
        let text = serde_json::to_string_pretty(self).map_err(|_| "Cannot encode assignments")?;
        let tmp = dir.join(format!("{FILE}.tmp"));
        fs::write(&tmp, text).map_err(|_| "Cannot write assignments")?;
        fs::rename(&tmp, dir.join(FILE)).map_err(|_| "Cannot save assignments".into())
    }

    pub fn board(&mut self, repo: &str) -> &mut Board {
        self.boards.entry(repo.to_owned()).or_default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(provider: &str, slot: u16) -> Participant {
        Participant {
            provider: provider.into(),
            slot,
        }
    }
    fn draft(title: &str) -> Draft {
        Draft {
            title: title.into(),
            objective: "Fix the parser".into(),
            participants: vec![p("codex", 1)],
            scope: vec!["src/parser".into()],
            level: Level::Supervised,
            depends_on: vec![],
            priority: Priority::Normal,
        }
    }

    #[test]
    fn scope_stays_inside_the_repository_and_off_protected_paths() {
        assert_eq!(scope_entry("./src/parser/").unwrap(), "src/parser");
        assert_eq!(scope_entry(".").unwrap(), EVERYTHING);
        for bad in [
            "../x",
            "/etc",
            "C:/x",
            "src/../..",
            "a//b",
            ".git/hooks",
            ".github/workflows",
            "",
        ] {
            assert!(scope_entry(bad).is_err(), "{bad}");
        }
        let s = vec!["src/parser".to_string()];
        assert!(in_scope(&s, "src/parser/lex.rs"));
        assert!(in_scope(&s, "src/parser"));
        assert!(!in_scope(&s, "src/parser2/x.rs"));
        assert!(!in_scope(&s, "README.md"));
        assert!(in_scope(&[EVERYTHING.into()], "anything/at/all"));
    }

    #[test]
    fn levels_only_widen_upwards_and_delegated_is_not_offered() {
        let rules: Vec<_> = LEVELS.iter().map(|l| l.rules()).collect();
        assert!(rules[0].read_only && !rules[0].handoffs && !rules[0].conversations);
        assert!(rules[1].isolated_only && !rules[1].conversations);
        assert!(rules[3].conversations);
        assert!(!rules[4].supported);
        assert!(LEVELS.windows(2).all(|w| w[0] < w[1]));
        let b = Board::default();
        let mut d = draft("x");
        d.level = Level::Delegated;
        assert!(b.check(&d, None).unwrap_err().contains("not offered"));
    }

    #[test]
    fn drafts_are_validated() {
        let b = Board::default();
        let mut d = draft("");
        assert!(b.check(&d, None).is_err());
        d = draft("x");
        d.participants = vec![p("gemini", 1)];
        assert!(b.check(&d, None).is_err());
        d.participants = vec![p("codex", 1), p("codex", 1)];
        assert!(b.check(&d, None).is_err());
        d.participants = vec![p("codex", 0)];
        assert!(b.check(&d, None).is_err());
        d = draft("x");
        d.depends_on = vec![9];
        assert!(b.check(&d, None).is_err());
    }

    #[test]
    fn dependencies_block_and_cannot_form_a_cycle() {
        let mut b = Board::default();
        let one = b.create(draft("one"), 1).unwrap();
        let mut d = draft("two");
        d.depends_on = vec![one];
        let two = b.create(d, 2).unwrap();
        assert_eq!(b.columns()[&two], Column::Blocked);
        assert!(b.act(two, Action::Start, 3).is_err());
        // one cannot now depend on two.
        let mut back = draft("one");
        back.depends_on = vec![two];
        assert!(b.edit(one, back, 4).unwrap_err().contains("cycle"));
        b.act(one, Action::Start, 5).unwrap();
        b.act(one, Action::Complete, 6).unwrap();
        assert_eq!(b.columns()[&two], Column::Planned);
        b.act(two, Action::Start, 7).unwrap();
        assert_eq!(b.columns()[&two], Column::Active);
    }

    #[test]
    fn only_participants_of_an_active_assignment_may_work() {
        let mut b = Board::default();
        let id = b.create(draft("x"), 1).unwrap();
        assert!(b.admits(id, &p("codex", 1), Role::Work).is_err(), "planned");
        b.act(id, Action::Start, 2).unwrap();
        assert!(b.admits(id, &p("codex", 1), Role::Work).is_ok());
        assert!(
            b.admits(id, &p("claude-code", 1), Role::Work).is_err(),
            "not a participant"
        );
        b.started(id, 7, 1, p("codex", 1), Role::Work, 3).unwrap();
        assert!(
            b.admits(id, &p("codex", 1), Role::Work).is_err(),
            "one run at a time"
        );
        b.act(id, Action::Pause, 4).unwrap();
        b.ended(7, 1, Outcome::Succeeded, 5);
        assert!(b.admits(id, &p("codex", 1), Role::Work).is_err(), "paused");
    }

    #[test]
    fn self_reported_completion_is_not_verification() {
        let mut b = Board::default();
        let id = b.create(draft("x"), 1).unwrap();
        b.act(id, Action::Start, 2).unwrap();
        b.started(id, 1, 1, p("codex", 1), Role::Work, 3).unwrap();
        b.ended(1, 1, Outcome::Succeeded, 4);
        // A successful work run changes nothing by itself.
        assert_eq!(b.get(id).unwrap().status, Status::Active);
        b.act(id, Action::Complete, 5).unwrap();
        assert!(b.act(id, Action::Verify, 6).is_err(), "no verification run");
        // The participant cannot verify its own work.
        assert!(b.admits(id, &p("codex", 1), Role::Verify).is_err());
        b.admits(id, &p("claude-code", 1), Role::Verify).unwrap();
        b.started(id, 2, 1, p("claude-code", 1), Role::Verify, 7)
            .unwrap();
        b.ended(2, 1, Outcome::Failed, 8);
        assert!(b.act(id, Action::Verify, 9).is_err(), "failed verification");
        b.started(id, 3, 1, p("claude-code", 1), Role::Verify, 10)
            .unwrap();
        b.ended(3, 1, Outcome::Succeeded, 11);
        b.act(id, Action::Verify, 12).unwrap();
        assert_eq!(b.columns()[&id], Column::Verified);
        // Reopening clears completion, so an old verification no longer counts.
        b.act(id, Action::Reopen, 13).unwrap();
        b.act(id, Action::Complete, 14).unwrap();
        assert!(b.act(id, Action::Verify, 15).is_err());
    }

    #[test]
    fn widening_edits_are_identified() {
        let mut b = Board::default();
        let id = b.create(draft("x"), 1).unwrap();
        let a = b.get(id).unwrap().clone();
        let mut d = draft("renamed");
        d.priority = Priority::Urgent;
        assert!(widens(&a, &d, &[]).is_empty(), "title and priority only");
        d.scope = vec!["src/parser/lex".into()];
        assert!(widens(&a, &d, &[]).is_empty(), "narrower scope");
        d.participants = vec![];
        assert!(widens(&a, &d, &[]).is_empty(), "fewer participants");
        d = draft("x");
        d.scope = vec!["src".into()];
        assert_eq!(widens(&a, &d, &[]), vec!["widens the scope"]);
        d = draft("x");
        d.participants.push(p("claude-code", 2));
        d.level = Level::Collaborative;
        assert_eq!(
            widens(&a, &d, &[]),
            vec!["adds participants", "raises the autonomy level"]
        );
        d = draft("x");
        d.level = Level::Controlled;
        assert!(
            widens(&a, &d, &[]).is_empty(),
            "Controlled is narrower than Supervised"
        );
    }

    #[test]
    fn files_outside_scope_are_recorded() {
        let mut b = Board::default();
        let id = b.create(draft("x"), 1).unwrap();
        b.act(id, Action::Start, 2).unwrap();
        b.started(id, 4, 9, p("codex", 1), Role::Work, 3).unwrap();
        assert_eq!(b.touched(4, 9, Some("src/parser/a.rs")), None);
        assert_eq!(
            b.touched(4, 9, Some("README.md")),
            Some((id, "CX-01".into()))
        );
        assert_eq!(b.touched(4, 9, Some("README.md")), None, "reported once");
        assert_eq!(
            b.touched(4, 8, Some("README.md")),
            None,
            "another launch's run 4"
        );
        assert!(b.touched(4, 9, None).is_some());
        assert_eq!(
            b.get(id).unwrap().runs[0].outside_scope,
            vec!["README.md", OUTSIDE_REPOSITORY]
        );
    }

    #[test]
    fn the_store_survives_restarts_and_never_overwrites_an_unreadable_file() {
        let dir = tempfile::tempdir().unwrap();
        let mut s = Store::load(dir.path(), 1).0;
        let id = s.board("r1").create(draft("x"), 1).unwrap();
        s.board("r1").act(id, Action::Start, 2).unwrap();
        s.board("r1")
            .started(id, 1, 1, p("codex", 1), Role::Work, 3)
            .unwrap();
        s.save(dir.path()).unwrap();
        let (mut again, warning) = Store::load(dir.path(), 10);
        assert!(warning.is_none());
        let run = &again.board("r1").items[0].runs[0];
        assert_eq!(
            run.outcome,
            Some(Outcome::Interrupted),
            "unknown after a restart"
        );
        // Saved before levels existed: the old mode decides the level, and a
        // paused assignment never gains communication.
        let saved = fs::read_to_string(dir.path().join(FILE)).unwrap();
        for (mode, level) in [
            ("paused", Level::Observer),
            ("supervised", Level::Supervised),
            ("collaborative", Level::Collaborative),
        ] {
            let old = saved.replace(
                "\"level\": \"supervised\"",
                &format!("\"mode\": \"{mode}\""),
            );
            assert!(old.contains("\"mode\"") && !old.contains("\"level\""));
            fs::write(dir.path().join(FILE), old).unwrap();
            let (mut migrated, warning) = Store::load(dir.path(), 10);
            assert!(warning.is_none());
            let a = &migrated.board("r1").items[0];
            assert_eq!(a.level, level, "{mode}");
            assert!(a.history.last().unwrap().what.contains(mode));
            migrated.save(dir.path()).unwrap();
            let again = fs::read_to_string(dir.path().join(FILE)).unwrap();
            assert!(!again.contains("\"mode\""), "never written back");
        }
        fs::write(dir.path().join(FILE), "{not json").unwrap();
        let (empty, warning) = Store::load(dir.path(), 11);
        assert!(empty.boards.is_empty());
        assert!(warning.unwrap().contains("moved"));
        assert!(dir
            .path()
            .join("assignments-v1.unreadable-11.json")
            .exists());
        // Not text: moved aside the same way.
        fs::write(dir.path().join(FILE), [0xff, 0xfe, 0x00]).unwrap();
        let (_, warning) = Store::load(dir.path(), 12);
        assert!(warning.unwrap().contains("moved"));
        assert!(dir
            .path()
            .join("assignments-v1.unreadable-12.json")
            .exists());
    }

    #[test]
    fn a_file_that_cannot_be_read_is_never_saved_over() {
        let dir = tempfile::tempdir().unwrap();
        // A directory where the file should be stands in for a file that exists
        // but cannot be read (permissions, a lock held by another program).
        fs::create_dir(dir.path().join(FILE)).unwrap();
        let (mut s, warning) = Store::load(dir.path(), 1);
        assert!(warning.is_some());
        s.board("r1").create(draft("x"), 1).unwrap();
        assert!(s.save(dir.path()).is_err());
        assert!(dir.path().join(FILE).is_dir(), "left as it was");
    }

    #[test]
    fn a_former_participant_who_did_work_cannot_verify() {
        let mut b = Board::default();
        let id = b.create(draft("x"), 1).unwrap();
        b.act(id, Action::Start, 2).unwrap();
        b.started(id, 1, 1, p("codex", 1), Role::Work, 3).unwrap();
        b.ended(1, 1, Outcome::Succeeded, 4);
        b.act(id, Action::Complete, 5).unwrap();
        // Removing the worker is a narrowing edit, allowed on completed work.
        let mut d = draft("x");
        d.participants = vec![p("codex", 2)];
        b.edit(id, d, 6).unwrap();
        assert!(b.admits(id, &p("codex", 1), Role::Verify).is_err());
        // Even with its run records gone, it is remembered as a worker.
        b.items[0].runs.clear();
        assert!(b.admits(id, &p("codex", 1), Role::Verify).is_err());
        b.items[0].runs.push(RunRecord {
            run: 9,
            launch: 1,
            who: p("codex", 1),
            role: Role::Verify,
            started_ms: 7,
            ended_ms: Some(8),
            outcome: Some(Outcome::Succeeded),
            outside_scope: vec![],
        });
        assert!(b.act(id, Action::Verify, 9).is_err());
    }

    #[test]
    fn a_session_handed_work_outside_the_participants_cannot_verify() {
        let mut b = Board::default();
        let id = b.create(draft("x"), 1).unwrap();
        b.act(id, Action::Start, 2).unwrap();
        b.started(id, 1, 1, p("codex", 1), Role::Work, 3).unwrap();
        // CX-01's run hands off to CL-05, who is not a participant.
        b.handed_off_to(id, p("claude-code", 5), 4).unwrap();
        b.handed_off_to(id, p("claude-code", 5), 4).unwrap();
        assert_eq!(
            b.items[0]
                .workers
                .iter()
                .filter(|w| **w == p("claude-code", 5))
                .count(),
            1
        );
        b.ended(1, 1, Outcome::Succeeded, 5);
        b.act(id, Action::Complete, 6).unwrap();
        assert!(b.items[0].did_work(&p("claude-code", 5)));
        b.items[0].runs.push(RunRecord {
            run: 9,
            launch: 1,
            who: p("claude-code", 5),
            role: Role::Verify,
            started_ms: 7,
            ended_ms: Some(8),
            outcome: Some(Outcome::Succeeded),
            outside_scope: vec![],
        });
        assert!(b.items[0].independent_verification().is_none());
        assert!(b.act(id, Action::Verify, 9).is_err());
    }

    #[test]
    fn changing_completed_work_needs_a_new_verification() {
        let mut b = Board::default();
        let id = b.create(draft("x"), 1).unwrap();
        b.act(id, Action::Start, 2).unwrap();
        b.act(id, Action::Complete, 3).unwrap();
        b.started(id, 1, 1, p("claude-code", 1), Role::Verify, 4)
            .unwrap();
        b.ended(1, 1, Outcome::Succeeded, 5);
        let mut d = draft("x");
        d.objective = "Something else".into();
        b.edit(id, d, 6).unwrap();
        assert!(
            b.act(id, Action::Verify, 7).is_err(),
            "verified the old objective"
        );
        // A title-only edit keeps the verification.
        let mut b2 = Board::default();
        let id2 = b2.create(draft("x"), 1).unwrap();
        b2.act(id2, Action::Start, 2).unwrap();
        b2.act(id2, Action::Complete, 3).unwrap();
        b2.started(id2, 1, 1, p("claude-code", 1), Role::Verify, 4)
            .unwrap();
        b2.ended(1, 1, Outcome::Succeeded, 5);
        b2.edit(id2, draft("y"), 6).unwrap();
        b2.act(id2, Action::Verify, 7).unwrap();
    }

    #[test]
    fn full_run_history_never_drops_a_running_run_or_the_verification() {
        let mut b = Board::default();
        let id = b.create(draft("x"), 1).unwrap();
        b.act(id, Action::Start, 2).unwrap();
        b.act(id, Action::Complete, 3).unwrap();
        // The accepted verification is the oldest record.
        b.started(id, 1, 1, p("claude-code", 1), Role::Verify, 4)
            .unwrap();
        b.ended(1, 1, Outcome::Succeeded, 5);
        for run in 2..=MAX_RUNS as u64 {
            b.started(id, run, 1, p("claude-code", 2), Role::Verify, 6)
                .unwrap();
            b.ended(run, 1, Outcome::Failed, 7);
        }
        // The next run drops the oldest finished run that is not the verification.
        b.started(id, 500, 1, p("claude-code", 2), Role::Verify, 8)
            .unwrap();
        let a = b.get(id).unwrap();
        assert_eq!(a.runs.len(), MAX_RUNS);
        assert!(a.runs.iter().any(|r| r.run == 1));
        assert!(!a.runs.iter().any(|r| r.run == 2));
        // With every record in progress (except the verification), nothing is dropped.
        for r in b.items[0].runs.iter_mut().filter(|r| r.run != 1) {
            r.outcome = None;
        }
        assert!(b
            .started(id, 501, 1, p("claude-code", 3), Role::Verify, 9)
            .is_err());
    }

    #[test]
    fn removing_an_unfinished_dependency_widens() {
        let mut b = Board::default();
        let first = b.create(draft("first"), 1).unwrap();
        let mut d = draft("second");
        d.depends_on = vec![first];
        let second = b.create(d, 2).unwrap();
        let old = b.get(second).unwrap().clone();
        assert_eq!(
            widens(&old, &draft("second"), &b.items),
            vec!["removes an unfinished dependency"]
        );
        b.act(first, Action::Start, 3).unwrap();
        b.act(first, Action::Complete, 4).unwrap();
        assert!(
            widens(&old, &draft("second"), &b.items).is_empty(),
            "already done"
        );
    }

    #[test]
    fn terms_change_with_what_a_run_is_authorized_under() {
        let mut b = Board::default();
        let id = b.create(draft("x"), 1).unwrap();
        let before = b.get(id).unwrap().terms();
        b.edit(id, draft("renamed"), 2).unwrap();
        assert_eq!(b.get(id).unwrap().terms(), before, "title is not a term");
        let mut d = draft("renamed");
        d.scope = vec!["src/parser/lex.rs".into()];
        b.edit(id, d, 3).unwrap();
        assert_ne!(b.get(id).unwrap().terms(), before);
    }
}
