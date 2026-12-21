# Assignment Board

The Assignment Board is in **Mission Control** (master brief §18, §19; §25 in part).
An assignment is your authorization for one piece of work: which agent sessions
take part, the objective, the repository paths in scope, how the agents may
communicate, what it depends on and its priority. Spectra keeps the board on this
computer and applies it natively. The web page proposes changes; the native side
(`src-tauri/src/assignments.rs`, `spectra-core/src/assignments.rs`) decides.

![Assignment Board with a work run that touched a file outside its scope](media/assignment-board.png)

## What it does

| Part | Behaviour | Enforced by |
|---|---|---|
| Create | You fill in title, objective, sessions (`CX-01`, `CL-02`), paths in scope, communication mode, dependencies and priority. Guardian's window confirms it before it is saved | Native validation and `guardian::confirm` |
| Edit | Title, priority, fewer sessions, a narrower scope or less communication apply directly. Adding sessions, widening the scope, removing a dependency that is not done yet, allowing more communication or changing the objective is confirmed in Guardian's window. An edit is refused while a run is in progress or if the assignment changed while the window was open | `assignments::widens`, `assignment_update` |
| Columns | Planned, Active, Blocked, Completed, Verified, plus Paused and Cancelled when used. Blocked means a dependency is not Completed or Verified. Dependencies must exist and cannot form a cycle | `Assignment::column`, `Board::check` |
| Work runs | **Start work…** starts a run for a participant. Spectra builds the prompt from the assignment (objective, scope, communication mode, your instructions) and Guardian shows the whole prompt before anything is sent; if the assignment's objective, scope, sessions, communication, dependencies or status change while that window is open, the run is refused. Only participants of an Active, unblocked assignment can start a work run, one at a time per session | `Board::admits`, `crate::launch` |
| Verification | Marking work completed is your decision. **Request verification…** starts a review-only run by a session that did none of the work: not a participant, and never the author of a work run here (removing a participant does not make it eligible). **Accept verification** appears only after such a run started after completion and its CLI exited successfully, and Guardian's window confirms it. A participant's report of success never counts. Reopening clears completion, and changing the objective, scope or sessions of completed work moves its completion time, so an earlier verification no longer counts. A full run history (100 records) drops the oldest finished run, never one in progress or the accepted verification | `Assignment::independent_verification`, `Action::Verify` |
| Communication | **Paused**: Relay handoffs from the assignment's runs are refused. **Supervised**: each handoff is approved in its own window. **Collaborative**: an agent conversation (Relay "Let them talk…") from the assignment's run is allowed only between participants of an Active assignment; each turn is checked again and linked to the assignment, and the conversation stops if the assignment is paused, cancelled or changed to another mode. Conversations from an assignment's runs in any other mode are refused | `assignments::handoff_allowed`, `assignments::talk_allowed` |
| Scope | Files a run reports touching outside the scope (or outside the repository) are recorded on the run, shown on the card and journaled as **"Out of scope (observed)"**, with a notice. This is monitoring, not prevention: a monitored agent CLI is not contained, so Spectra cannot stop it writing elsewhere. Offline runs report paths in their container copy, which are mapped back to the repository | `Board::touched`, `agents.rs` reader |
| Runs | Each run's session, role, start time and result. "CLI finished successfully" means the process exited 0, not that the work is right. A run that was still going when Spectra closed shows "Unknown: Spectra closed during the run". **Transcript** opens the session's conversation for runs from this launch | `Board::started` / `ended` |
| History | Every change with its time. Status changes, creation, widening, denials, refusals and verification are also in Guardian's audit journal | `Assignment::history`, `guardian::record` |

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
`assignment-out-of-scope` (notice in Live Activity), `assignments-unreadable`,
`assignments-save-failed`.

## Limits

- Scope is observed, not enforced, for monitored CLIs. Offline (isolated) runs
  cannot touch the worktree at all, but the scope inside the copy is still only
  observed.
- Autonomy levels (§25) are not offered as a separate setting. What exists is the
  per-assignment communication mode and the participant restriction above;
  agents' own permission settings are unchanged.
- Resource usage, cost and progress estimates (§18) are not shown: Spectra has no
  reliable source for them.
- Assignments are per worktree and per computer; they are not shared or synced.
- Only Claude Code and Codex sessions can take part.

## Verification

- `cargo test -p spectra-core --lib assignments`: validation, scope, dependencies
  and cycles, admission, independent verification, widening, out-of-scope
  recording, persistence and the unreadable-file path.
- `src/agents/assignments.test.ts`: parsing, ordering, offered actions,
  verification rule, progress.
- Desktop (Linux, Xvfb, synthetic CLI stand-ins, a disposable repository):
  created two assignments with a dependency (Blocked shown); started a work run
  (Guardian window showed the built prompt; offline profile refused a CLI outside
  `/usr/bin` and nothing was recorded); in monitored mode the run was linked,
  `app.py` (in scope) passed and `README.md` was flagged and journaled; a Relay
  conversation from the Supervised assignment's run was refused before any window
  opened; the participant was refused as verifier; a non-participant verification
  run succeeded and was accepted through Guardian; a priority-only edit applied
  without a window; a communication widening asked and, denied, changed nothing.
- Not verified: Windows and macOS, live signed-in CLIs, a Collaborative
  conversation running to completion under an assignment.
