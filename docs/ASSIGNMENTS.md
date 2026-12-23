# Assignment Board

The Assignment Board is in **Mission Control** (master brief §18, §19, §25).
An assignment is your authorization for one piece of work: which agent sessions
take part, the objective, the repository paths in scope, its autonomy level,
what it depends on and its priority. Spectra keeps the board on this
computer and applies it natively. The web page proposes changes; the native side
(`src-tauri/src/assignments.rs`, `spectra-core/src/assignments.rs`) decides.

![Assignment Board with a work run that touched a file outside its scope](media/assignment-board.png)

## What it does

| Part | Behaviour | Enforced by |
|---|---|---|
| Create | You fill in title, objective, sessions (`CX-01`, `CL-02`), paths in scope, autonomy level, dependencies and priority. Guardian's window confirms it before it is saved | Native validation and `guardian::confirm` |
| Edit | Title, priority, fewer sessions, a narrower scope or a lower autonomy level apply directly. Adding sessions, widening the scope, removing a dependency that is not done yet, raising the autonomy level or changing the objective is confirmed in Guardian's window. An edit is refused while a run is in progress or if the assignment changed while the window was open | `assignments::widens`, `assignment_update` |
| Columns | Planned, Active, Blocked, Completed, Verified, plus Paused and Cancelled when used. Blocked means a dependency is not Completed or Verified. Dependencies must exist and cannot form a cycle | `Assignment::column`, `Board::check` |
| Work runs | **Start work…** starts a run for a participant. Spectra builds the prompt from the assignment (objective, scope, autonomy level, your instructions) and Guardian shows the whole prompt before anything is sent; if the assignment's objective, scope, sessions, autonomy level, dependencies or status change while that window is open, the run is refused. Only participants of an Active, unblocked assignment can start a work run, one at a time per session | `Board::admits`, `crate::launch` |
| Verification | Marking work completed is your decision. **Request verification…** starts a read-only run (see Observer below) by a session that did none of the work: not a participant, and never the author of a work run here (removing a participant does not make it eligible). **Accept verification** appears only after such a run started after completion and its CLI exited successfully, and Guardian's window confirms it. A participant's report of success never counts. Reopening clears completion, and changing the objective, scope or sessions of completed work moves its completion time, so an earlier verification no longer counts. A full run history (100 records) drops the oldest finished run, never one in progress or the accepted verification | `Assignment::independent_verification`, `Action::Verify` |
| Communication | Set by the autonomy level (below). Handoffs, where allowed, are approved one at a time in Guardian's window; a handoff to a session that is not a participant says so in that window, and that session is recorded as a worker before its run starts, so it can never be the assignment's independent verifier. An agent conversation (Relay "Let them talk…") from an assignment's run needs the Collaborative level, an Active assignment and a participant on the other side; each turn is checked again, and the conversation stops if the assignment is paused, cancelled or lowered | `assignments::handoff_allowed`, `assignments::talk_allowed` |
| Scope | Files a run reports changing outside the scope (or outside the repository) are recorded on the run, shown on the card and journaled as **"Out of scope (observed)"**, with a notice. This is monitoring, not prevention: a monitored agent CLI is not contained, so Spectra cannot stop it writing elsewhere. Offline runs report paths in their container copy, which are mapped back to the repository | `Board::touched`, `agents.rs` reader |
| Runs | Each run's session, role, start time and result. "CLI finished successfully" means the process exited 0, not that the work is right. A run that was still going when Spectra closed shows "Unknown: Spectra closed during the run". **Transcript** opens the session's conversation for runs from this launch | `Board::started` / `ended` |
| History | Every change with its time. Status changes, creation, widening, denials, refusals and verification are also in Guardian's audit journal | `Assignment::history`, `guardian::record` |

## Autonomy levels (§25)

Each assignment has one level. Execution rules (what a run may do) and
communication rules (what may pass between agents) are set and shown separately.
At every level each run is still approved by you in Guardian's window; no level
lets an agent start a run on its own.

| Level | Execution | Communication | Enforced by |
|---|---|---|---|
| Observer | Read-only runs: Claude Code is launched with `--permission-mode plan`, Codex with `--sandbox read-only` (the CLIs' own documented settings). If a run still reports changing a file, Spectra stops it and journals **"Read-only run reported a write; run stopped"** (High) with a notice | None: handoffs and conversations are refused | `agents::args`, the run reader, `handoff_allowed`, `talk_allowed` |
| Controlled | Runs only in Guardian's offline profile (a copy of the repository, no network, no access to your worktree). A start in monitored mode is refused before any window opens. Offered only on Linux with bubblewrap | Handoffs, one approval each; no conversations | `crate::launch` |
| Supervised (default) | Runs in your worktree, unsandboxed: agents' own permission settings apply | Handoffs, one approval each; no conversations | Per-run approval |
| Collaborative | As Supervised | Handoffs, one approval each; conversations between participants, approved once per conversation | `talk_allowed` |
| Delegated | **Not offered.** It would let agents start runs without your approval for each one, and Spectra has no enforced spend or time budget and cannot contain unsandboxed CLIs. Shown disabled, with that reason; the native side refuses it | | `Board::check` |

- Raising the level is a widening edit and is confirmed in Guardian's window;
  lowering it applies directly. Only the board's commands change a level, and
  agents have no channel to them, so an agent cannot raise its own.
- Verification runs are read-only at every level.
- The read-only stop acts on what the CLI reports. A write the CLI does not
  report, or one made before the report arrives, is not prevented: check the
  working tree. Claude Code's plan mode was checked against the installed CLI's
  help (2.1.353); Codex's `--sandbox read-only` is from its documentation and
  was not run here (Codex is not installed).
- Assignments saved before levels existed take the nearest level that allows
  no more than their old communication mode: Paused becomes Observer (the only
  level with no communication), Supervised and Collaborative keep their names.
  The change is recorded in the assignment's history.
- A run started by a handoff from an assignment's run keeps that assignment's
  level: read-only stays read-only and Controlled stays in the offline profile.
- A read-only run that reports a write ends as Stopped or Failed, never
  Succeeded.

![The autonomy level picker](media/autonomy-levels.png)

![Guardian's window for an Observer run, stating the read-only launch](media/observer-run-authorization.png)

![Live Activity after an Observer run reported a write](media/read-only-stop.png)

![Guardian's window for a run under an assignment](media/assignment-run-authorization.png)

![A verified assignment](media/assignment-verified.png)

## Storage

`assignments-v1.json` in Spectra's local data directory, written atomically
(temporary file, then rename). A damaged file (not JSON, or not text) is moved
aside as `assignments-v1.unreadable-<time>.json`, never overwritten, and the
move is journaled. A file that exists but cannot be read at all (permissions, a
lock held by another program) is left in place: until a later load succeeds,
changes are refused and no run under an assignment can start. An edit or
status change that cannot be saved is undone. A run's end or an out-of-scope
file that cannot be saved stays on the board and the failure is journaled.
Run numbers restart with each launch, so each run record keeps the launch it
belongs to.

## Journal events

`assignment-created`, `assignment-changed`, `assignment-widened`,
`assignment-denied`, `assignment-state`, `assignment-verified`,
`assignment-run-refused`, `assignment-relay-refused`,
`assignment-out-of-scope` (notice in Live Activity), `read-only-write` (High,
notice), `assignments-unreadable`, `assignments-save-failed`.

## Limits

- Scope is observed, not enforced, for monitored CLIs. Offline (isolated) runs
  cannot touch the worktree at all, but the scope inside the copy is still only
  observed.
- Delegated autonomy is not offered (see above). Supervised and Collaborative
  runs are not contained; Spectra controls only whether and how they start.
- Resource usage, cost and progress estimates (§18) are not shown: Spectra has no
  reliable source for them.
- Assignments are per worktree and per computer; they are not shared or synced.
- Only Claude Code and Codex sessions can take part.

## Verification

- `cargo test -p spectra-core --lib assignments`: validation, scope, dependencies
  and cycles, admission, independent verification, widening, out-of-scope
  recording (writes only), persistence and the unreadable-file path, levels
  (ordering, widening, Delegated refused, old files map Paused to Observer).
- `cargo test agents`: read-only runs add only the CLI's own read-only flag.
- `src/agents/assignments.test.ts`: parsing, ordering, offered actions,
  verification rule, progress, separate execution and communication texts.
- Desktop (Linux, Xvfb, synthetic CLI stand-ins, a disposable repository):
  created two assignments with a dependency (Blocked shown); started a work run
  (Guardian window showed the built prompt; offline profile refused a CLI outside
  `/usr/bin` and nothing was recorded); in monitored mode the run was linked,
  `app.py` (in scope) passed and `README.md` was flagged and journaled; a Relay
  conversation from the Supervised assignment's run was refused before any window
  opened; the participant was refused as verifier; a non-participant verification
  run succeeded and was accepted through Guardian; a priority-only edit applied
  without a window; a communication widening asked and, denied, changed nothing.
- Desktop, autonomy levels (same setup): the picker showed all five levels with
  Delegated disabled; an Observer assignment's creation window listed the level;
  its run's window stated the read-only launch, the stand-in received
  `--permission-mode plan`, reported an Edit, and was stopped within
  milliseconds (`read-only-write` journaled, run result Stopped, High entry in
  Live Activity); lowering an assignment to Controlled applied without a window,
  and its run in monitored mode was refused with no window and nothing launched;
  assignments saved before levels loaded as Supervised.
- Not verified: Observer handoff and conversation refusals on the desktop (the
  code paths are the same checks used for Supervised); Windows and macOS, live signed-in CLIs, a Collaborative
  conversation running to completion under an assignment.
