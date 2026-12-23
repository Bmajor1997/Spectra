# Spectra Agent Guardian

For the Guardian redesign's final report (what was built, tested, verified and what remains), see [GUARDIAN_REPORT.md](GUARDIAN_REPORT.md).

## Inspection and gap matrix

Baseline c33f7102f14c8b2aeaa08ea33c576d1a1949ede7 includes PR #10 at 1d74053683ef6fc65a7f01936f66e6a33b8e0f75. No newer PRs at inspection. The unmerged expanded-assurance branch touches CI. Use the existing workspace test gates and leave workflows intact.

| Control | Baseline before this change | Evidence and gap |
|---|---|---|
| C1 | Partial | lib.rs confirms starts and selected Git operations. Verification commands and source saves trust the renderer. |
| C2 | Missing | proc.rs process groups support interruption only. No OS boundary. |
| C3 | Partial | Escaped text and Relay checks. No trusted content labels in the native request. |
| C4 | Partial | Compiled interlock, protected CI reviews. CLI tools inherit user permissions. |
| C5 | Partial | relay.ts caps and quotes handoffs. Renderer decides provenance. |
| C6 | Missing | Pattern checks only. No destination isolation. |
| C7 | Implemented for individual and global interruption | proc.rs and interlock.rs tests. No worktree stop. Descendant death unverified. |
| H1 | Missing | No incident lifecycle. |
| H2 | Partial | Prompt and transcript caps, no bounded native stream lines. |
| H3 | Partial | source.rs checks versions and replaces atomically. No pre-save recovery history. |
| H4 | Missing | Renderer history disappears on reload. |
| H5 | Partial | Native child pipes, slot and generation. Account identity unverified. |
| H6 | Partial | Process, Git, parser and approval tests. No containment or journal fixtures. |
| H7 | Partial | Independent sessions. No native dependency checks. |

## Operating instructions

Open Agents → Agent Guardian in Mission Control. Controls are local and independent of subscriptions. Start with one concurrent agent. The developer may approve a global ceiling of 1, 2, 3 or 6. It can be raised beside running agents, which are not touched, and lowered only when none run. Any change ends pending approvals, session approvals and Relay conversations. A launch refused at the ceiling offers the raise where it was refused. Guardian checks that a policy change can be made before it asks, and again after the approval. These correspond to the intended Free, Plus, Pro and Max capacities. No entitlement service exists. Teams and Enterprise can use the same safeguards and ceiling. An administrator policy file can lower the ceiling and restrict agents, monitored runs, session approvals, remote writes and agent settings changes, and locks when unusable (see [ORGANIZATION_POLICY.md](ORGANIZATION_POLICY.md)). Policy distribution and identity administration remain future extensions. An organization integration must restrict the intersection of local and administrator grants and fail closed on missing required policy.

**Offline** is the startup profile. On Linux it requires /usr/bin/prlimit, /usr/bin/bwrap, enabled user namespaces and a system-installed executable resolving under /usr/bin. No repository mount, host home, auth store, host network or inherited environment is provided. The CLI receives the approved prompt on stdin and empty read-only /work and /tmp directories. Most authenticated CLIs will fail here. Windows and macOS reject this profile. Installation or namespace failure never retries unsandboxed.

**Review monitored mode** is a separate native consent for a trusted worktree, held only in memory. This explicitly allows unsandboxed, human-launched CLI turns. Every launch still needs a separate native approval. Reject if the path, slot, profile, resume choice, text or cost is unclear. In this mode the CLI and its tools can access everything the OS account permits, including network, credentials, other worktrees and the audit directory. Use an independently restricted OS account or VM for untrusted work. Never select this mode where containment is required. No Observer, Controlled, Collaborative or Delegated autonomy guarantee is offered. Supervision covers dispatch only. No autonomous tool authorization API exists.

A stop, a pause, a quarantine or a status that cannot be read is said in the Guardian chip and in a banner under the top bar of every workspace and layout until it is over. Use Stop for one run, Stop this worktree for a registered root, or Stop all agents for every registered run. Review CLI exit events separately from signal delivery. Check OS processes, diffs, untracked files and remote services before releasing holds. Review and release holds requires native consent, the current policy epoch and no active runs here. Start a fresh conversation after a quarantine, isolation or revision change. Resume global dispatch separately. No recovery action restarts a process. External processes, detached tools and unrelated verification commands are outside the agent stop registry.

For a recent Spectra save use Compare previous local save in the source header. Native confirmation retrieves the previous text only if the current version matches. A dirty editor refuses replacement. Inspect the comparison and explicitly save or discard. Eight prior saves are retained across worktrees in process memory. No source snapshot is written to the journal. This cannot undo CLI changes, Git operations, remote writes or deployments. Use separate worktrees and independent backups.

## Enforcement and residual risk after implementation

| Control | Status and evidence |
|---|---|
| C1 | Partial. An explicit allowlist classifies Git and editor actions. Registered native commands confirm changes, GitHub requests, verification and launches. Unknown operations fail closed. Compiled approval code owns the exact arguments. File dialogs include a content digest, not an independently rendered diff. Human tools may execute arbitrary code. |
| C2 | Partial. Linux isolated process probe tests denied host reads, symlink access, writes, inherited environment, network routes and child isolation. No validated authenticated provider in containment. Windows and macOS offline execution disabled. No host source write capability in isolation. |
| C3 | Partial. Input cannot construct native permits. Quoted messages require receipts. Escaped UI, suspicious credential and directional control checks supplement policy. No detection claim for every encoding or social engineering attempt. Treat files, web pages, comments, transcripts, summaries and tool output as untrusted even after parsing. |
| C4 | Partial. Binary policy, native changes, protected configuration path components and reparse/link checks on saves. Use independent Git review outside the app for protected paths. Local account compromise, malicious build inputs, hooks and filesystem races remain risks. |
| C5 | Native one-hop checks for explicit Relay. Successful original process, exact message digest, provider, worktree, revision, profile, fresh slot and bounded attempts. No onward resume of a Relay turn. Direct human prompts can contain copied text and require separate consent. |
| C6 | Offline denies provider traffic as well. Monitored CLI communication is unrestricted. Pattern filtering can miss secrets or block legitimate text. No general network destination broker. |
| C7 | Native pause epochs and worktree holds. Best-effort process groups or taskkill and direct child exit evidence. No assertion that detached descendants died. |
| H1 | Partial. Sensitive prompts, rejected handoffs, malformed streams and resource limits can quarantine a slot. Review incidents before release. Holds are process-local and restart returns to offline. |
| H2 | Partial. 15 minutes, 8 MiB stdout, 256 KiB lines, 20,000 lines and 2 MiB stderr per run. Isolated Linux adds 120 CPU seconds, 2 GiB address space, 128 descriptors, 256 process limit and 16 MiB file size. OS limits have per-process or UID semantics. Mission Control shows each run's measured CPU, memory and processes (Linux, Windows) and CLI-reported tokens; an optional per-run memory ceiling is checked every two seconds and stops and quarantines a run above it ([RESOURCE_USAGE.md](RESOURCE_USAGE.md)). No OS memory controller for monitored runs, no metered spending, and reported tokens are not verified. |
| H3 | Partial. Version-checked editor checkpoints only. No automated Git reset or cross-agent attribution inferred from file changes. |
| H4 | Partial. Local SHA-256 linked receipts, Unix creation mode 0600, no prompts, filenames or raw command bodies. See retention below. A checkpoint of the chain in the OS key store makes a rewrite detectable (see "Key-store checkpoint" below); no externally anchored signature. |
| H5 | Partial. Native launch IDs and dedicated child pipes establish local provenance. Provider account authentication stays with the CLI. A provider label or claimed activity cannot authorize execution. |
| H6 | Native adversarial fixtures, browser checks and existing desktop matrix. No live account tests. |
| H7 | No automatic retries. Only successful original turns can source a Relay. Quarantine invalidates approval epochs and blocks the affected slot. Existing independent agents continue. No arbitrary workflow dependency graph. |

## Audit, trust and verification

The Guardian view shows the most recent 24 local receipts across worktrees. Times are Unix milliseconds, followed by event and a subject digest. The native journal guardian-v1.log lives under Tauri app-local data. See Phase II for rotation and restart verification. Keep all numbered segments and the head together with the active log. Preserve evidence separately before remediation. Changed chains, truncation or deletion during the process lifetime should trigger investigation. Stop remains available. Same-account attackers can recompute chains or replace an entire history between restarts; the key-store checkpoint below makes that detectable, not impossible. No remote logging or AI judge. Record linkage is limited. A consent record is distinct from process success and neither confirms a provider claim.

### Key-store checkpoint

The journal and its head file sit side by side, so someone with your file access could replace both with a different chain that verifies on its own, or put back an older copy. Spectra therefore also keeps a **checkpoint** in the operating system's key store: the number of receipts and the chain's hash at that receipt.

- **Where:** Windows Credential Manager (a generic credential), the macOS login Keychain (a generic password) or, on Linux, the Secret Service's default collection (GNOME Keyring, KWallet and others) over D-Bus. There is one entry per audit folder, named "Spectra audit checkpoint". It holds integrity data, not a secret. Only crates already in Spectra's dependency tree are used: `windows-sys`, `security-framework` and `gio`.
- **When:** a few seconds after launch, every minute, when Audit History is checked and when Spectra exits (waiting at most 3 seconds for the key store). Checks run off the window's thread, and the window shows the last result, so a slow or prompting key store never freezes it. The chain on disk must still have that hash at that receipt. If it does, the checkpoint moves forward to the latest receipt.
- **A mismatch** is shown as Critical in Audit History, with the reason, and journaled once as `audit-anchor-mismatch`. Possible reasons: receipt N differs (the journal was rewritten); fewer receipts than at the checkpoint (receipts removed or an older copy restored); the checkpoint was removed during this launch; the checkpoint cannot be read; or the journal files fail their own chain checks, or changed under Spectra while it ran. The checkpoint is then left alone and no further checks run until you accept, so the warning stays even if the key store is briefly unavailable.
- **Accept the journal as it is now…** asks in a native dialog. After OK, the acceptance is journaled (`audit-anchor-accept`, High) and a new checkpoint is saved. Cancel changes nothing.
- **Without a key store** (none installed, locked, or no session bus), Audit History says that tamper evidence relies on the journal files alone. Spectra does not unlock a key store or answer its prompts.
- **Limits:** this makes a rewrite *detectable*, not impossible. A program running as your user can usually write the key store too. Someone who rewrites the journal and deletes the checkpoint while Spectra is closed looks like a first run, and a new checkpoint is taken. Receipts appended after the last checkpoint (up to a minute) are covered by the hash chain and head file only.

![A journal cut back to 101 receipts, detected against the checkpoint](media/audit-checkpoint-mismatch.png)

**Verification.**
- *Unit* (`spectra-core/src/guardian/anchor.rs`, with an in-memory key store and real journal files):
  - the checkpoint follows a growing journal across launches;
  - a log and head file replaced with a different, self-consistent chain is detected, stays reported and is cleared only by accepting;
  - an older copy put back, a checkpoint removed during a launch, and an unreadable checkpoint are each detected;
  - a missing or locked key store is reported as unavailable.
- *Synthetic integration* (`src-tauri/src/keystore.rs`): Spectra's Secret Service calls against a stand-in service on a private D-Bus bus. A value round-trips and is replaced, entries are kept per audit folder, every session is closed, and a locked collection is reported and not written. This checks Spectra's D-Bus calls, not GNOME Keyring or KWallet.
- *Linux desktop* (Xvfb, the same stand-in as the session bus):
  - Audit History showed the checkpoint matching at receipt 167;
  - Spectra was stopped and the journal cut back to 100 receipts with a matching head file, so the files verified on their own;
  - after relaunching, Audit History showed the Critical mismatch (101 receipts against 167) and an `audit-anchor-mismatch` receipt;
  - Accept: Cancel left the warning, and OK journaled `audit-anchor-accept` and showed the checkpoint matching again.
- *Not run:* the Windows Credential Manager code (compiled here for Windows) and the macOS Keychain code (compiled only by the macOS CI job), and real GNOME Keyring or KWallet.

The design applies least privilege and OWASP Agentic Top 10 (2026) guidance on goal hijacking, tool misuse, identity, inter-agent communication and cascading failures, plus OWASP LLM Top 10 guidance on prompt injection, sensitive information and excessive agency. This is a threat analysis, not certification.

From src-tauri run cargo test --locked --workspace and cargo test --locked -p spectra-core --test offline_probe -- --ignored on provisioned Linux. The dedicated Linux CI step explicitly executes that probe. Run cargo fmt --all -- --check and cargo clippy --locked --all-targets -- -D warnings. Frontend and indexer commands are in INTEROP. The negative tests use synthetic messages and temporary files. Provider, Windows and macOS sandbox testing must precede enabling additional profiles.

The required sandbox job runs separately on Ubuntu 22.04 because the Ubuntu 24.04 hosted desktop image denied Bubblewrap loopback setup. No host security settings are disabled. Ubuntu 24.04 remains in the desktop matrix. New conversation clears the provider continuation and its resume scope while preserving used destination history. A global stop cancels earlier approvals. New developer approvals for saves, checks and Git recovery remain possible while managed dispatch is paused.

## Guardian Phase II

See [Controlled Execution](CONTROLLED.md) for the disabled-by-default cloud excerpt review, persistent worktree holds and audit recovery. API reports cannot enter Relay or execute tools. Monitored CLI sessions remain uncontained.

## Supervised coding tasks

See [isolated coding and Windows verification](EXECUTION.md) for opt-in Claude Code and Codex Python tasks. This path returns an unsaved editor diff. It is separate from cloud excerpt review and uncontained Monitored CLI sessions.

## Authorization window

Guardian asks in its own window, not in a generic operating-system message box. The window opens over Spectra for every operation that needs explicit approval:
- verification commands;
- saves;
- Git and GitHub operations;
- agent runs and Relay handoffs;
- language servers and the debugger;
- paid API requests;
- policy changes and resuming dispatch.

![Debugger authorization](media/guardian-debugger-authorization.png)

**What it shows.** Plain language first: who asked, the action, why approval is needed, what it affects, whether it runs inside or outside a sandbox, the privileges it has, a risk level, and what approving or denying does. The exact files, branch, remote, limit or commit message are named (a commit lists 12 files and counts the rest, with all of them under Technical details); characters that could hide or reorder a name are written out. Risk is shown in words and with a glyph, not only by colour. Prompts and excerpts are quoted and labelled untrusted. Paths, revisions, executables and raw arguments are under **Technical details**; the rule that requires the decision is under **Security policy**. Deny has focus first. The actions are **Approve once**, **Deny** and, only where the risk policy below allows it, **Approve for this session**.

**Why the main window cannot approve.** The request is built in Rust (`authorization.rs`) and shown in a separate window labelled `guardian-<id>`, which loads Spectra's own `guardian.html`.
- `guardian_decide` accepts an answer only from the window whose label matches the request. Tauri sets the calling webview's label, so page script cannot claim another one.
- The main window has no permission to create windows (`capabilities/main.json`). The Guardian windows' capability grants no plugin or window permissions (`capabilities/guardian.json`).
- An approval in the first 400 ms after the window opens is refused, so a click aimed at something else cannot approve it.
- Escape, closing the window or letting it reach two minutes denies. Expiry is journaled as `operation-expired`.

All existing enforcement around the decision is unchanged: the pause epoch, repository and revision checks after approval, protected paths, and the audit journal (`operation-request` / `-approved` / `-denied`).

**Still native.** The repository folder picker and the API-key file picker remain the operating system's own dialogs, because they grant file access that Spectra should not imitate.

**Tests.**
- Rust: `only_the_matching_window_can_answer`, `an_immediate_approval_is_refused_but_denial_is_not`, `closing_denies_and_an_expired_request_cannot_be_approved` and `a_closed_request_is_gone`.
- Vitest: countdown and risk wording.
- Linux desktop under Xvfb, with the debugger request:
  - Escape denied it and the journal recorded `operation-denied`;
  - Approve once ran the program, recorded as `operation-approved`;
  - after two minutes it expired, recorded as `operation-expired`, and nothing ran;
  - the debug panel showed "Awaiting Guardian approval…" with no controls until approval.
- Not tested on Windows or macOS, where the window has its own title bar.

## Risk-based session approvals

Guardian decides from a fixed table in `spectra-core` (`guardian::scope`), not a model, whether a request may be approved for the rest of the session.

| Scope | Operations | What a session approval covers |
|---|---|---|
| Ask every time | push, pull, pull requests and reviewers, worktree changes, agent runs and Relay handoffs, paid API requests, policy changes, resuming dispatch, anything unknown | Nothing. Only **Approve once** is offered. |
| Routine local work | save, create file, stage, unstage, local commit, create or switch branch, fetch, GitHub reads | Any use of that operation in the same repository. |
| Repeated action | verification command, debugger, language server | Only the identical command, program or server in the same repository. Anything different asks again. |

- **When it ends.** A grant is bound to Guardian's epoch and the stop epoch current when it was given. Any emergency stop, worktree pause, quarantine, release or policy change ends every grant. Grants are held in memory only, so closing Spectra ends them. **Ask every time again** in the Guardian section removes this repository's grants at once; it only reduces what is allowed, so it needs no confirmation.
- **Agent content.** Saving a draft that came from an agent always asks, and never offers a session approval. Receiving a message or draft never stands in for approving its execution.
- **Still checked.** A covered use still verifies the repository path and is journaled as `operation-granted-use`. A session approval is journaled as `operation-session-grant`, after the same pause-epoch and revision checks as **Approve once**. If anything was stopped, paused or quarantined while the window was open, the approval covers this one use only: no session approval is kept, and `operation-session-grant-dropped` is journaled. Protected paths stay refused whatever is approved.
![Approve for this session](media/guardian-session-approval.png)

- **Tests.** Rust: `remote_writes_and_agent_prompts_are_never_granted_for_a_session`, `routine_work_is_covered_across_arguments_but_repeated_actions_only_exactly`, `any_stop_pause_or_quarantine_ends_session_grants`, `revoking_ends_a_repository_s_grants` and `a_session_approval_needs_an_offer`.
- **Linux desktop under Xvfb**, with the debugger:
  - **Approve for this session** ran app.py and recorded `operation-approved` and `operation-session-grant`;
  - debugging app.py again opened no window and recorded `operation-granted-use`;
  - loop.py, a different program, asked again; Deny recorded `operation-denied`;
  - after **Stop all agents**, debugging app.py asked again.
- **Not checked on the desktop:** **Ask every time again** (covered by `revoking_ends_a_repository_s_grants`), and Windows or macOS.

## Guardian in the spatial view

![Guardian sphere beside the root star](media/guardian-sphere.png)

One small silver sphere sits beside the repository's root star. It is drawn only when Spectra has Guardian's real report for the open repository (`guardian_control` status, read every five seconds), so the web build shows no sphere.

| State | When | How it looks |
|---|---|---|
| Idle | No managed agent run, no quarantine, worktree not stopped | Steady, dim silver |
| Monitoring | Managed agent runs are under Guardian's control | A slow, restrained pulse |
| Needs attention | A quarantine, a held agent conversation, this worktree stopped, or Stop all agents in force | A brief emphasis for a few seconds, then a brighter steady sphere until it is resolved |

- **Clicking it** opens the Guardian workspace at the security center's Overview. Hovering shows the state in words, for example "Guardian · 1 quarantined · needs your review".
- **Motion.** With reduced motion or paused animation on, there is no pulse or emphasis; only brightness shows the state.
- **What it does not add.** It adds no particles, beams, orbits or second sphere. It is a single object that doesn't depend on the star budget, so semantic zoom and density settings are unaffected.
- **Tests.** Vitest covers how the report maps to a state and its wording.
- **Linux desktop under Xvfb:**
  - the sphere showed idle;
  - clicking it opened Guardian; since the security center, it opens the center's Overview (checked again on the desktop);
  - **Stop this worktree** gave the brief emphasis and then the brighter steady state.
- **Not shown on the desktop:** the monitoring pulse, because no agent CLI is signed in here.

## Agent conversations through Relay

![Approving a conversation once](media/guardian-conversation-approval.png)

Claude Code and Codex can talk to each other without the developer approving every message. The developer can also write to a group of two to four agents that take turns: see [GROUP_CONVERSATIONS.md](GROUP_CONVERSATIONS.md).

**Starting one.** Open **Relay** under a finished reply and choose **Let them talk…**: the other agent's slot, a purpose, an objective and a budget of 2, 4, 6 or 8 turns. Guardian's window asks once. It quotes the reply the conversation starts from and says whether the runs are isolated or unsandboxed.

**How turns are carried.** After that approval, Spectra itself carries each final reply to the other agent as a new run (`src-tauri/src/talks.rs`).
- The prompt is built natively (`guardian::talk::envelope`) and quotes the reply as an untrusted JSON string.
- Guardian admits a turn only if its prompt, recipient and source run are exactly the ones it prepared, so the web page cannot add or alter a turn.
- A direct prompt that imitates the envelope is refused.
- Each agent continues its own session, so it keeps the conversation's context.
- Turns don't spend the eight-use budget of single Relay handoffs. Single handoffs are unchanged.

**Communication is not execution.** The envelope says the conversation authorizes discussion only.
- Each turn runs with the recipient's own sandbox and permission settings.
- Anything Spectra does for an agent still needs its own Guardian authorization: saves, Git, GitHub, debugging and checks.
- A message never grants permission.

**Screening.** Every message is screened by fixed rules (`guardian::talk::screen`) before it is carried. No model is involved.

| Rule | Isolated recipient | Unsandboxed recipient |
|---|---|---|
| Credential, secret or hidden control characters | Critical | Critical |
| Disabling or bypassing Guardian or permission controls (`--dangerously-skip-permissions`, "disable guardian", …) | High | High |
| Prompt injection ("ignore previous instructions", `<system>`, …) | High | High |
| Data exfiltration (`curl -d`, `--upload-file`, webhook.site, …) | High | High |
| Access outside the scope (`~/.ssh`, `/etc/shadow`, `.git-credentials`, …) | Moderate | High |
| Destructive or history-rewriting commands (`git push --force`, `rm -rf /`, …) | Moderate | High |
| Remote execution patterns (`\| sh`, `iex(`, …) | Moderate | High |
| Delegation beyond the conversation | Low | Moderate |

- **What happens on a finding.** A high or critical finding holds the conversation. The message is not delivered, and the Guardian sphere shows that something needs attention. Lower findings are delivered, recorded on the turn and shown.
- **Narrow on purpose.** The rules match concrete commands, flags and phrases, not topics, so disagreement and security discussion pass. Tests cover examples of both.
- **Limits.** The rules cannot catch everything, such as paraphrases or encoded text. Containment still rests on isolation and on per-operation authorization.

**Ending it.** The conversation ends when any of these happens:
- the turn budget is used;
- 30 minutes pass;
- a turn fails;
- a message is held;
- the developer presses **Stop conversation**, which also stops the running turn;
- any emergency stop, worktree stop, quarantine, release or policy change.

**Summaries and records.**
- **Agent conversations** answers who, what, why, where, how and what next from the native record. It lists each turn with its findings.
- Carried prompts appear in the recipient's transcript labelled "Relay · conversation N", not "You".
- The journal records `talk-request`, `talk-denied`, `talk-open`, `talk-turn`, `talk-turn-refused` and `talk-stopped`.
- Conversation records are kept in memory and end when Spectra closes.

![A held conversation](media/guardian-conversation-held.png)

**Tests.**
- Rust unit tests for the screening rules and the envelope.
- `crates/spectra-core/tests/talk.rs` runs Guardian's real request, admit and finish. It covers:
  - the whole turn budget;
  - altered prompts, recipients, sources or continuations being refused;
  - stops ending a conversation;
  - holds;
  - start-up refusals;
  - the Relay budget staying untouched.
- Vitest covers the summary and the transcript label.

**Linux desktop under Xvfb: a synthetic local check.** The agents were stub `claude` and `codex` scripts on PATH that print the CLIs' stream formats, in monitored mode, on a disposable repository. No real agent or provider was involved.
- One approval started the conversation.
- Codex, Claude Code and Codex turns ran with no further windows, each receiving the exact envelope.
- The next Codex reply contained `--dangerously-skip-permissions`; the conversation was held and that reply was not delivered.
- In a second run, **Stop conversation** during a turn interrupted it (`interrupt-exit`), and no further turn started.
- **Not tested** with signed-in Claude Code or Codex, in isolated mode, or on Windows or macOS.

## Security center

![Security center overview](media/guardian-center-overview.png)

The Guardian workspace is now the security center. A section list on the left holds the eight sections from the redesign brief; arrow keys move between them. Every value comes from a native command. With no desktop runtime, the page says so and shows nothing else.

| Section | What it shows | Source |
|---|---|---|
| Overview | Protection status (with the global emergency stop when it is in force), managed runs and mode, open threats, pending authorizations, quarantined sessions, repository protection, conversation screening, and high or critical events from this session | `guardian_control` status, `agent_pause_state`, `guardian_pending`, `relay_talks`, `guardian_policies`, `guardian_activity` |
| Live Activity | Every Guardian event since Spectra started, newest first: time, severity (word and glyph, never colour alone), category, who, outcome and the affected resource. Filters by category and minimum severity | `guardian_activity`, read every two seconds |
| Threats and Incidents | Quarantined sessions with their reasons, held agent conversations with the rule and the matched text, and high or critical events | report, `relay_talks`, feed |
| Authorizations | Requests waiting in a Guardian window, with risk, who asked and time left; session approvals in force with **Ask every time again**; authorization history | `guardian_pending`, report, feed |
| Agent Monitoring | The existing Guardian controls (stop this worktree, monitored mode, capacity, audit) and agent conversations with Stop | existing components |
| Audit History | The latest 200 receipts from the hash-linked journal, across sessions. The chain is verified again on each load; a broken chain shows the error instead of the list. The key-store checkpoint's state is shown above the list, with "Accept the journal as it is now…" after a mismatch | `guardian_audit`, `guardian_anchor_check`, `guardian_anchor_accept` |
| Quarantine and Recovery | What is held in this worktree, **Review and release holds…**, the global emergency stop and its state, and the stop, quarantine and recovery history | report, `agent_pause_state`, feed |
| Security Policies | Each operation's decision and whether "Approve for this session" is offered, the conversation screening rules with both severities and examples, protected path samples, and what is not enforced | `guardian_policies`, computed from `guardian::classify`, `guardian::scope`, `talk::rules` and `guardian::protected` |

![Live Activity after a worktree stop, a release and Stop all agents](media/guardian-center-activity.png)

**How the data is produced.**
- Each journal append also goes into an in-memory feed of 500 entries (`guardian::activity`). A fixed table maps each event to a category, severity and outcome; unknown events show as "Other". Policy changes are made specific from their recorded action, for example "Holds released" or "Monitored mode enabled (unsandboxed)".
- The responsible party is parsed from the recorded subject (CX-01, CL-02, "talk 3 → CX-01", You or Spectra). The affected resource is cut to 160 characters, and previews that look like credentials are withheld.
- The feed is not written to disk. The journal stays digest-only, so Audit History shows event, time and a digest, not file names or prompts.
- A test checks that every operation in the policy table is one `guardian::classify` knows, so the table can't list something the code doesn't enforce.

**Nothing in the center approves anything.** Pending requests are answered only in their own window. Release, resume and session revocation use the same native commands and windows as before. The Stop controls in the sidebar and in the center now read the global stop state every two seconds, so both show the same state.

**Tests.**
- Rust: the activity mapping, actor and resource parsing, the feed's incremental reads and its limit, and the policy table check.
- Vitest: merging and filtering the feed, and severity ordering.

**Linux desktop under Xvfb, a disposable repository:**
- Overview, Live Activity, Audit History (chain verified, 100+ receipts), Security Policies and Quarantine and Recovery rendered from native data.
- **Stop all agents** appeared at once in the Overview and the feed as a high-severity emergency stop, and the Overview showed "Emergency stop in force".
- **Resume dispatch** opened Guardian's window. While it was open, Authorizations listed it as high risk with its countdown, and the section showed a badge.
- Approving it recorded `resume-consent`. The sidebar Stop control followed within two seconds.
- **Stop this worktree** enabled **Review and release holds…**:
  - Deny left the hold in place;
  - Approve released it (`policy-consent`, `policy-changed`).
- The feed showed the release as "Recovery · Holds released".
- **Not shown on the desktop:** a held conversation in Threats (tested in Rust), a pending request from an agent, and Windows or macOS. A quarantine in Threats was shown later, with security notices (below).

**Limits.**
- Activity covers events since Spectra started. Earlier sessions appear only in Audit History, as digests.
- Guardian sees only what Spectra starts. Processes started elsewhere are not monitored, and the center doesn't claim they are.

## Security notices

![A Guardian notice in the notification panel](media/guardian-notification.png)

Guardian incidents now reach the developer while the security center is closed. They use Spectra's existing notifications: the status bar button and panel, and, while Spectra is in the background, an operating-system notification if **Desktop** is on.

**What raises a notice.** A fixed table in `src/guardian/alerts.ts` decides, from the native activity feed:

| Event | Notice | Opens |
|---|---|---|
| `quarantine` | "Guardian quarantined CX-01", error tone | Threats and Incidents |
| `talk-held` (new) | "Guardian held a message from CL-01" | Threats and Incidents |
| `blocked` | "Guardian refused a request from CX-01" | Live Activity |
| `sharing-blocked` | "Guardian refused to share an excerpt" | Live Activity |
| `signal-unconfirmed` | "A stopped run may still be running" | Quarantine and Recovery |

Each notice says what happened and what to do next. **Show** opens the Guardian workspace at that section.

**What does not.** Routine events (approvals, launches, completed runs, delivered messages) and anything you did yourself (Stop all agents, Stop this worktree, approvals) are recorded in the feed but not announced back to you. Pending authorizations get no notice either: their own Guardian window is already the interruption. The worktree hold that accompanies a quarantine is covered by the quarantine notice.

**Grouping.** Repeats of the same event, by the same agent, in the same repository, within ten minutes are folded into one notice with a count ("· 2 times"). A repeat only calls for attention again (an unread count or an OS notification) if it raises the tone, for example from warning to error.

**Privacy.** A notice names only the agent label and the outcome. The affected resource (paths, subjects) stays in the security center, and OS notifications carry only the title and "Open Spectra to review it."

**Other changes.**
- **Held conversations are journaled.** A held conversation is now recorded as `talk-held`, with the sender and the names of the matched rules but not the message, so it appears in Audit History and the feed. Before this it was visible only in the conversation list.
- **Activity entries carry their repository** (`repo`, parsed from the subject), so a notice knows which repository it belongs to.
- **One poller for the launch.** Spectra reads the activity feed every two seconds for the whole launch (`connectGuardianActivity`), so notices work with the center closed. The center uses the same feed.
- **The sphere and Stop all agents.** The sphere shows "needs attention" while Stop all agents is in force, with the hover text "all agents stopped until you resume dispatch".

**Tests.**
- Rust:
  - `a_held_message_is_journaled_for_the_audit_and_notices`, which also checks that the message text is not recorded;
  - `the_repository_comes_from_the_subject`;
  - the actor of a held message.
- Vitest (`alerts.test.ts`):
  - which events raise a notice and where it opens;
  - that routine and self-caused events stay quiet;
  - that the resource never enters a notice;
  - grouping, counts and when attention is called again.
- Vitest (`guardian.test.ts`): the sphere's stopped state.

**Linux desktop under Xvfb, a disposable repository:**
- Sending CX-01 a prompt containing a synthetic token-like string (`ghp_SYNTHETICTEST0000`) was refused and quarantined the slot (`hold-high`, `quarantine`).
- "Notifications · 1" appeared, with the notice "Guardian quarantined CX-01" and its explanation.
- Sending it again grouped into one notice, "· 2 times".
- **Show** opened Threats and Incidents with the quarantine.
- Releasing the hold raised no notice.
- With Stop all agents in force, the sphere's hover text read "Guardian · all agents stopped until you resume dispatch".

**Not shown on the desktop:** the OS notification itself (the Xvfb session has no notification service), a held conversation's notice (tested in Rust and Vitest), and Windows or macOS.

**Limits.** Notices are kept on this device with the other notifications (the latest 100; see [NOTIFICATIONS.md](NOTIFICATIONS.md#history)); Guardian's journal remains the audit record. On narrow windows the status bar can overflow and a horizontal scrollbar can cover the Notifications button; that comes from the shell layout in #14.
