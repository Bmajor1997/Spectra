# Guardian redesign: final implementation report

This report covers the Guardian Redesign addendum to the master brief (§1–§16), written on 2026-12-21. It describes the stack of pull requests #32 to #36 and this report's own pull request.

**Nothing here is merged.** The owner paused merging and review requests, so no Codex review has been requested and none of these PRs is in `main`. Everything below describes the PR branches.

Each check is marked by where it ran:

| Label | Meaning |
|---|---|
| **U** | Unit or integration test (Rust or Vitest) |
| **D** | Manual check of the real desktop app on Linux under Xvfb, in a cloud container, with a disposable repository |
| **CI** | GitHub Actions on the PR |

Nothing was verified on a Windows or macOS desktop by hand.

## 1. Existing Guardian capabilities found (§1)

The audit was done on `main` at the start of the work. It found the following, all reused unchanged:

| Area | Found on `main` | Kept as is |
|---|---|---|
| Native enforcement | `spectra-core::guardian`: operation allowlist (`classify`), approval epochs, slot admission, Relay one-hop checks, protected paths, quarantine with persistent holds, hash-linked journal (`guardian-v1.log`) | Yes |
| Emergency stop | Global pause epoch (`interlock.rs`), Stop for one run or for this worktree, process-group interruption (`proc.rs`) | Yes |
| Containment | Linux offline profile (bubblewrap and prlimit). Monitored mode is explicitly unsandboxed | Yes |
| Relay | Supervised one-hop handoffs with six-question summaries ([RELAY.md](RELAY.md)) | Yes, extended |
| Controlled execution | Opt-in Docker Python tasks and cloud excerpt review ([CONTROLLED.md](CONTROLLED.md), [EXECUTION.md](EXECUTION.md)) | Yes |
| Authorization | Generic OS message boxes (`rfd`) for every native approval | **Replaced** (§4) |
| Guardian UI | A collapsible "Agent Guardian" section in Mission Control: controls and the latest 24 receipts | Kept, now inside the security center |
| Notifications | In-app and OS notifications for finished runs and checks (#20, #28) | Yes. No security events (see §8 below) |
| Spatial view | No Guardian representation | Added (§9) |

The per-control baseline (C1–C7, H1–H7) is in [GUARDIAN.md](GUARDIAN.md#inspection-and-gap-matrix).

## 2. Visual redesign

- **Authorization window** (#32). A compact Spectra window replaces the OS message box. It uses an obsidian background, graphite panels, silver accents and the shield icon. Risk is shown as a word plus a glyph (○ ◇ ◆ ▲ ⬢). There are no gradients or glow. Raw paths, revisions and arguments are under **Technical details**. Screenshot: `media/guardian-debugger-authorization.png`.
- **Guardian sphere** (#34). A small silver sphere sits beside the root star, distinct from the amber silk and the agent comets. Screenshot: `media/guardian-sphere.png`.
- **Security center** (#36). The Guardian workspace has a section list and silver-accented tables, using the shell's existing tokens (`--guardian: #b0b7bc`). Screenshots: `media/guardian-center-overview.png` and `media/guardian-center-activity.png`.
- **Themes.** Spectra currently has one theme (Observatory, from #14). There are no other themes to support.

## 3. New functionality

| PR | Branch | What it adds |
|---|---|---|
| #32 | `feature/guardian-authorization` | Native Guardian authorization window for every Spectra-owned approval. Answers are accepted only from the matching window. Approvals in the first 400 ms are refused. Escape, closing or two minutes deny. The debugger request was redesigned (§10) |
| #33 | `feature/guardian-risk-policy` | Risk-based **Approve for this session** from a fixed table (`guardian::scope`). Grants end on any stop, pause, quarantine or policy change. **Ask every time again** revokes them |
| #34 | `feature/guardian-sphere` | Silver sphere showing the real Guardian state: idle, monitoring pulse, or attention emphasis. Respects reduced motion |
| #35 | `feature/guardian-conversations` | Scoped agent-to-agent conversations through Relay. One approval covers 2–8 turns. Every message is screened by fixed rules; a dangerous message holds the conversation and is not delivered. Stop conversation is available |
| #36 | `feature/guardian-center` | The security center's eight sections, a live activity feed, pending authorizations, a verified audit view and policy tables computed from the enforcing code. Every Stop control polls the stop state |

## 4. Existing functionality preserved

- Every enforcement check runs after an approval, as before: pause epoch, repository and revision checks, protected paths, slot admission, and the Relay budget for one-hop handoffs.
- The journal format and chain are unchanged. New event names are additions only.
- OS dialogs that grant file access remain native: the repository folder picker and the API-key file picker.
- Offline and monitored modes, controlled tasks, cloud excerpt review, worktree holds and release work exactly as before. The existing Guardian controls are reused inside the center's Agent Monitoring section, not rewritten.
- CI workflows and quality gates are unchanged. No license checks were added.

## 5. Security architecture changes

- **Approval channel** (#32). Requests are built in Rust (`authorization.rs`). Answers come only through `guardian_decide`, and only from the webview whose label matches the request; Tauri sets that label, so page script cannot forge it. The main window cannot create windows. The Guardian window's capability grants no plugins.
- **Session grants** (#33). Grants are held in memory and bound to the Guardian epoch and the stop epoch. Remote writes, pushes, agent runs, Relay, paid APIs, policy changes and resume are never grantable. Saves of agent drafts always ask.
- **Conversations** (#35). A conversation is a native object (`guardian::talk`) with participants, purpose, turn budget, revision, epoch and a 30-minute lifetime. Each turn must match the exact prepared envelope: recipient, source and text. The envelope quotes the message as data. Text that imitates the envelope is refused.
- **Activity and policy reads** (#36). These are read-only commands. The feed is kept in memory (500 entries) and the journal stays digest-only. The policy table is checked by a test against `classify`, so it cannot list an operation the code doesn't know.
- **Critical decisions are deterministic.** No AI model takes part in any of them (§12).

## 6. Authorization improvements (§4, §5, §10)

Every request shows the following:
- who initiated it;
- the action;
- why approval is needed;
- the affected resources;
- the risk;
- whether it runs inside or outside a sandbox;
- the privileges it has;
- what approving and what denying does.

**Actions available:**
- Approve once and Deny. Deny has focus first.
- Technical details and Security policy, as expandable sections.
- Approve for this session, only where the policy table allows it.

**Debugger** (§10):
- The request names the file, debugpy, the local Python interpreter, "outside the sandbox" and "your account's privileges".
- The debug panel shows "Awaiting Guardian approval…" with no debug controls until debugpy initializes.

Denial, Escape and expiry (`operation-expired`) were checked (D). Program termination ends the debug session (#30, D). A debugger that fails to start reports the failure and shows no active state; this was not separately checked on the desktop.

**Risk table** (§5):

| Level | Behaviour |
|---|---|
| Informational and low | Recorded without interruption |
| Moderate | Recorded; may be session-grantable |
| High | Asks every time |
| Critical | Prevented or held. For example, a dangerous conversation message is held and quarantine blocks the slot |

Routine local work (save, stage, commit, branch, fetch, repeated identical checks or debugging) can be approved once for the session and then runs without asking again. It is still journaled as `operation-granted-use`.

**Not changed:** OS prompts that Spectra can't replace, and the folder and key pickers.

## 7. Agent communication improvements (§6, §7)

- **What works now.**
  - Claude Code and Codex can hold a conversation of 2, 4, 6 or 8 turns after one approval. No turn needs its own approval, and conversation turns don't use the Relay handoff budget (U, D).
  - Each message is screened by fixed rules for attempts to:
    - bypass permissions;
    - disable or evade Guardian;
    - expose credentials;
    - inject instructions;
    - take destructive actions;
    - exfiltrate data;
    - expand scope.
  - Severity depends on whether the recipient is isolated. Ordinary disagreement and security discussion pass (U: `ordinary_disagreement_and_security_discussion_pass`).
  - Communication authorization stays separate from execution authorization: a delivered message grants the recipient nothing. Its CLI runs under the same profile and approvals as before.
- **Monitoring.** Every turn is journaled (`talk-turn`, `talk-held`, `talk-stopped` and others) and appears in the security center. Findings link to the conversation, the agents and the rule.
- **Summaries.** Relay handoffs keep the six-question summaries (who, what, why, where, how, next) from [RELAY.md](RELAY.md). Conversations show the participants, purpose, objective, turns used and held findings, and each turn is labelled "Relay · conversation N" in the transcript.
- **Since this section was written:**
  - Group conversations (the developer and two to four agents) were added: [GROUP_CONVERSATIONS.md](GROUP_CONVERSATIONS.md).
  - Persistent conversation history with redaction (#15) and Relay decision history (#21) were folded into the stack: console transcripts and Relay decisions survive a restart.

## 8. The seven core responsibilities (§8)

| Responsibility | State | Notes |
|---|---|---|
| Recovery | Partial | Version-checked editor checkpoints. Holds survive a restart. Release needs a native window and no active runs. Nothing restarts automatically. There is no automated Git rollback or cross-agent attribution |
| Resource protection | Partial | Protected paths and symlink checks, the Linux offline sandbox, stream and time limits, and per-run usage with an optional memory ceiling checked every two seconds ([RESOURCE_USAGE.md](RESOURCE_USAGE.md)). Monitored mode is unsandboxed, and there is no network broker, disk or network limit, or spend limit |
| Audit history | Implemented, local | Hash-linked journal, re-verified in the center. Digests only, no prompts or file names. A checkpoint in the OS key store makes a rewrite, truncation or rollback detectable (Critical in Audit History, journaled, accepted only after a native confirmation). It is not prevented: a same-account attacker can usually write the key store too. Search is by category and severity filter in the live feed only |
| Emergency stop | Implemented | Stop one run, a worktree or all agents. New dispatch is refused. Resume needs a native window. Detached descendants are not guaranteed to be dead |
| Quarantine | Implemented | Slot holds after incidents, persistent across restarts. Investigation is in Threats and in Quarantine and Recovery |
| Notifications | Implemented (#38) | Quarantines, held conversations, refused requests and unconfirmed stops raise in-app notices and, in the background, OS notifications. Repeats are grouped, self-caused and routine events stay quiet, notices open the relevant section, and history is kept on this device. See [Security notices](GUARDIAN.md#security-notices) |
| Enforcement and monitoring | Implemented within limits | Enforcement is native and keeps working with the center closed. Monitoring covers only processes Spectra starts, and the center says so |

## 9. Spatial integration (§9)

There is one small silver sphere. It reads the real `guardian_control` report and is not drawn if there is no report.
- It pulses only while managed runs are active.
- It gives a brief emphasis, then stays brighter, while attention is needed.
- Clicking it opens the security center's Overview (D).
- It adds no particles, beams, orbits or second sphere, and it doesn't use the star budget.

The sphere's attention state also covers Stop all agents (#38).

## 10. Subscription tiers and architecture (§11, §12)

Spectra has no entitlement service. Every Guardian control is local and works the same on every tier: enforcement, stop, quarantine, the center and the audit view. Nothing is gated behind a tier and no pricing was changed.

Only Claude Code and Codex are supported. No paid service, external AI API or cloud component was added.

## 11. Accessibility and performance (§13)

- **Keyboard and focus.** The center's sections are a tablist navigable with the arrow keys. The authorization window focuses Deny first and Escape denies.
- **Severity.** Severity is always shown as a word plus a glyph.
- **Motion.** Reduced motion disables the sphere's pulse and emphasis.
- **Bounded data.**
  - The feed keeps 500 entries in memory.
  - The audit view shows the latest 200 receipts.
  - The center polls every 2–5 s.
  - The sphere is one draw call outside the star budget.
- **Not done.**
  - Table virtualization; it is unnecessary at these limits.
  - Measured performance under concurrent agents.
  - (Automated accessibility tests were added later: an axe gate runs in CI on 27 views, both themes; [ACCESSIBILITY_AUDIT.md](ACCESSIBILITY_AUDIT.md).)

## 12. Automated tests added (§14)

**Rust, `spectra-core`:**
- `guardian::grant_tests`:
  - `remote_writes_and_agent_prompts_are_never_granted_for_a_session`
  - `routine_work_is_covered_across_arguments_but_repeated_actions_only_exactly`
  - `any_stop_pause_or_quarantine_ends_session_grants`
  - `revoking_ends_a_repository_s_grants`
- `guardian::talk::tests`:
  - `concrete_attempts_are_found_and_hold_the_conversation`
  - `destructive_commands_hold_only_when_the_recipient_is_not_isolated`
  - `ordinary_disagreement_and_security_discussion_pass`
  - `the_envelope_quotes_the_message_and_cannot_be_imitated`
- `tests/talk.rs`:
  - `turns_flow_without_per_message_approval_until_the_budget_is_used`
  - `a_turn_must_match_the_prepared_prompt_recipient_and_source`
  - `a_stop_ends_the_conversation_and_its_prepared_turn`
  - `a_dangerous_message_holds_the_conversation_and_is_not_carried`
  - `a_conversation_cannot_start_from_a_dangerous_reply_or_beside_another`
  - `conversation_turns_do_not_spend_the_relay_budget`
- `guardian::activity::tests`:
  - `events_get_a_fixed_category_severity_and_outcome`
  - `the_responsible_party_comes_from_the_subject`
  - `the_feed_keeps_the_newest_and_reads_incrementally`
  - `previews_are_short_and_sensitive_ones_withheld`
- `tests/guardian.rs`: `every_listed_operation_is_known_to_the_policy`

**Rust, app (`authorization.rs`):**
- `only_the_matching_window_can_answer`
- `an_immediate_approval_is_refused_but_denial_is_not`
- `closing_denies_and_an_expired_request_cannot_be_approved`
- `a_closed_request_is_gone`
- `a_session_approval_needs_an_offer`

**Vitest:**
- `guardian/format.test.ts`: countdown and risk wording.
- `state/guardian.test.ts`: sphere state and wording.
- `agents/talks.test.ts`: conversation summary.
- `guardian/center.test.ts`: feed merge, filters and severity order.

**Added with the security notices (#38):**
- Rust: `a_held_message_is_journaled_for_the_audit_and_notices` and `the_repository_comes_from_the_subject`.
- Vitest: `guardian/alerts.test.ts` (which events notify, quiet events, no resources in notices, grouping) and the sphere's stopped state.

**Kept and still passing:** the existing enforcement tests, for example `quarantine_isolates_failed_sessions_and_invalidates_pending_requests`, `audit_detects_edits_truncation_and_missing_files_without_storing_subject`, `protected_configuration_and_symlink_aliases_survive_direct_writes`, `stop_invalidates_pending_approvals_and_old_resumes` and the Linux `offline_probe`.

**§14 items without dedicated new tests:**
- subscription independence (there are no tiers in code);
- automated accessibility;
- performance;
- concurrent agent load.

## 13. Verified test results

**Local gates** (`lint`, `typecheck`, `vitest`, `knip`, `build`, `cargo fmt`, `clippy` for Linux and the Windows target, `cargo test`, `git diff --check`, the assurance unittest) passed on each branch:

| PR | Rust tests | Vitest tests |
|---|---|---|
| #33 | 129 | 101 |
| #34 | — | 104 |
| #35 | 139 | 107 |
| #36 | 144 | 118 |

**CI** on the latest head of each PR, as of this report:
- #32 to #36: all 9 checks succeeded (baseline, frontend, native, security, sandbox, desktop on Ubuntu, Windows and macOS, and Required assurance).
- #32: the macOS desktop job was cancelled because GitHub could not acquire a macOS runner ("not acquired by Runner … capacity constraints"). That made Required assurance fail. It is an infrastructure failure, not a code failure. The failed jobs were re-run on 2026-12-21, and all 9 checks then passed.

## 14. Desktop runtime verification (D)

These checks used a Linux desktop under Xvfb with stub `claude` and `codex` scripts. The stubs print each CLI's stream format; no signed-in provider was used.

- **Authorization window:**
  - Escape denied;
  - Approve once ran the debugger;
  - a two-minute expiry ran nothing;
  - the debug panel waited for approval.
- **Session approval:**
  - a granted re-run opened no window;
  - a different program asked again;
  - after Stop all agents, it asked again.
- **Sphere:**
  - showed idle and attention;
  - clicking it opens the center.
- **Conversations:**
  - one approval led to three automatic turns with exact envelopes;
  - a reply containing `--dangerously-skip-permissions` was held and not delivered;
  - Stop conversation mid-turn ended it.
- **Security center:**
  - all sections rendered;
  - Stop all agents appeared in the Overview and the feed;
  - a pending request was listed with its countdown, approved, and the sidebar followed;
  - for a worktree hold, Deny kept it and Approve released it.

**Not run on the desktop:**
- Windows and macOS;
- signed-in Claude Code or Codex;
- isolated-mode conversations;
- the monitoring pulse with a real agent;
- a quarantine incident shown in Threats.

## 15. Screenshots

All are in `docs/media/`:

| Screenshot | What it shows |
|---|---|
| `guardian-debugger-authorization.png` | Debugger authorization window |
| `guardian-session-approval.png` | Approve for this session |
| `guardian-sphere.png` | Sphere beside the root star |
| `guardian-conversation-approval.png` | Conversation approval |
| `guardian-conversation-held.png` | Held conversation |
| `guardian-center-overview.png` | Security center Overview |
| `guardian-center-activity.png` | Live Activity |

## 16. Remaining limitations and blockers

Each item lists its security implication and the work needed to resolve it.

1. **Security notifications** were added in #38. Their history is kept on this device with the other notifications (the latest 100; [NOTIFICATIONS.md](NOTIFICATIONS.md#history)).
2. **Monitored CLI sessions are unsandboxed.**
   - Implication: an agent's tools can reach everything the OS account can.
   - Work: a validated sandbox for authenticated CLIs on each OS, and a network destination broker.
3. **Persistent conversation history** is in the stack (#15 and #21 were folded in): transcripts and Relay decisions survive a restart, with redaction, size limits and a confirmed delete. Editor Genesis history and versions are saved across launches too, with limits, credential-looking text left out and a confirmed clear.
4. **Group conversations** are implemented ([GROUP_CONVERSATIONS.md](GROUP_CONVERSATIONS.md)): the developer and two to four agents take turns, approved once per developer message.
   - Agents can choose the next speaker or hand the floor back, each has its own turns, and the developer can add a message while the group talks, after Guardian's approval.
   - Remaining: no per-agent scope, because a turn's permissions come from the agent's own settings and a narrower scope could not be enforced.
5. **Screening is fixed-rule matching.**
   - Implication: paraphrased or encoded attempts can pass.
   - This is deliberate, because critical decisions stay deterministic. Execution still needs its own approval whatever a message says.
6. **The audit journal is local.**
   - Implication: a same-account attacker can rewrite history between restarts.
   - Work: external anchoring or signing.
7. **Teams and Enterprise governance** is not implemented: there are no central policies or organization audit.
8. **Cross-platform verification is not done.** There is no hand check on Windows or macOS, and no real signed-in agents were used. CI covers Windows and macOS builds and startup only.

## 17. Pull requests and merge status

The stack is based on `main`. Each PR targets the branch below it:

#29 (language servers) → #30 (debugger) → #31 (child cleanup) → #32 → #33 → #34 → #35 → #36 → #37 (this report) → #38 (security notices)

#36 also merges #14 (Observatory shell), which the security center needs.

| PR | Title | CI | Review | Merged |
|---|---|---|---|---|
| #32 | Guardian authorization window | Pass (after re-running a macOS job GitHub could not schedule) | Not requested (paused) | No |
| #33 | Risk-based session approvals | Pass | Not requested | No |
| #34 | Silver sphere | Pass | Not requested | No |
| #35 | Scoped agent conversations | Pass | Not requested | No |
| #36 | Security center | Pass | Not requested | No |
| #37 | This report | — | Not requested | No |
| #38 | Security notices, `talk-held` journaling, sphere stop state | See the PR | Not requested | No |

**Required before merging, per the brief:**
1. An independent Codex review of each PR, with all actionable findings resolved.
2. All required checks green.
3. Merge #14 and #29–#31 first, then the Guardian stack in order.
