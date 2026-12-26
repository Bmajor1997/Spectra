# Agent and service integrations

## Guardian profiles

Claude Code and Codex support manually supervised dispatch with native receipts and local interruption. Their tool permissions, provider identity, spending and network access are unverified in monitored mode. External editor launching grants no agent identity. See [Guardian](GUARDIAN.md).

Status legend: **Verified** = checked against the published interface and
covered by tests; **Planned** = designed, not implemented; **Unverified** =
not yet tested against a live agent.

## Managed runs (both agents)

Spectra starts an agent after native approval of **Send** or an explicit [Relay](RELAY.md) request, using the agent's own documented command-line interface, in the
repository root, with the prompt on stdin. By default it passes **no** permission,
approval, sandbox or model overrides, so each agent applies the user's own
configuration and approvals unchanged. These modes cannot ask during a run, so
an agent with default settings is refused its edits. **May edit files** allows
them for one run: the user ticks it beside Send or when starting a work run on
the Assignment Board, and Guardian's window names it before approval. It is
never passed for a Relay handoff or a conversation turn. Commands, such as
tests, need an allow rule in Claude Code's own settings; Codex runs them in its
sandbox. A run that was refused something ends as **incomplete**. Spectra sees only what the
documented output stream reports; reasoning/thinking content is dropped.
"Continue conversation" resumes the agent's last session for that
repository (`--resume <session>` / `resume <thread>`); "New conversation"
starts fresh. Stop requests termination of the managed process tree.

Run events drive the unified conversation (one per repository, provider and slot), star activity, comets (Claude Code orange
`#FF8C00`, Codex blue `#2979FF`, the user's own saves white) and
diagnostics (a tool failure the agent reports on a file becomes a problem
on that star, with the session as evidence).

| | Claude Code | Codex |
|---|---|---|
| Command | `claude -p --output-format stream-json --verbose` | `codex exec --experimental-json --cd <root>` |
| Continue | `--resume <session_id>` | `resume <thread_id> -` |
| May edit files | `--permission-mode acceptEdits` | `--sandbox workspace-write` |
| Parser | `spectra-agents/src/claude_stream.rs` | `spectra-agents/src/codex.rs` |
| Verified against | `SDKMessage` types of `@anthropic-ai/claude-agent-sdk@0.3.352`; a live `claude` 2.1.352 stream (replay test, gated on `SPECTRA_LIVE_CLAUDE_STREAM`); a live run inside the desktop app | `@openai/codex-sdk@0.178.0` declarations |
| Live status | **Verified live** (Linux) | **Unverified live**: the Codex CLI was not available in the build environment |

On Windows, npm-installed `.cmd` shims are found on PATH and run without a
console window. Authentication stays with each CLI (`claude` / `codex`
sign-in); Spectra never reads or stores agent credentials.

## Agent connections

The **Agent Connections** workspace (Operations in the sidebar; the Overview
Agents card links to it) is the setup and troubleshooting page for both CLIs.
It is filled by the native `agent_connections` command (`src-tauri/src/connections.rs`);
the rows and guidance are built in `src/agents/connections.ts`.

| Row | Source | What it never does |
|---|---|---|
| Installation | The same PATH lookup runs use (`agents::locate`), home folder shown as `~` | Run the program |
| Version | `package.json` of the npm package the executable resolves into (`@anthropic-ai/claude-code`, `@openai/codex`), the Windows `node_modules` beside a `.cmd` shim, or Claude Code's native `versions/<x.y.z>` file. Otherwise "not determined" | Execute `--version` |
| Sign-in | Always "not checked" with the CLI's own sign-in command | Read, copy or test credentials |
| Runtime, active runs | Whether it was found; running sessions in this repository | |
| Execution profile, isolation | The offline profile needs Linux with `/usr/bin/bwrap` and the CLI resolving under `/usr/bin` (the check Guardian's offline launch makes); otherwise "monitored only" with the reason | Claim containment for monitored runs |
| What Spectra uses | The arguments Spectra passes (streaming events, resume, read-only) | Claim the installed version accepts them: that shows at the first run |

For a missing CLI the page lists the install command, the PATH requirement and
the sign-in step for the person to run; Spectra installs nothing. Either CLI
alone is enough. **Rescan** checks again without restarting.

Verified: `cargo test connections` (npm package, native install folder, semver
checks, offline readiness; the Windows shim lookup is untested) and `vitest src/agents/connections.test.ts`; on the
Linux desktop under Xvfb with stand-in CLIs on PATH, the page showed both
found as monitored only with the reason, and after hiding the Codex stand-in,
**Rescan** showed it not found with the install steps. Not run on Windows or
macOS, or with a real npm install (the container's Claude Code has no readable
version layout).

![Agent Connections with both CLIs found](media/agent-connections.png)

![Agent Connections after the Codex CLI was removed from PATH](media/agent-connections-missing.png)

## Claude Code

* **Interface:** Claude Code hooks (command hooks receive one JSON object on
  stdin). Schema verified against the type declarations shipped in
  `@anthropic-ai/claude-agent-sdk@0.3.351` (`BaseHookInput`,
  `PreToolUseHookInput`, `PostToolUseHookInput`, `StopHookInput`,
  `NotificationHookInput`, `PermissionRequestHookInput`,
  `SessionStartHookInput`, `SessionEndHookInput`, `FileChangedHookInput`).
  Hook events available in that version include PreToolUse, PostToolUse,
  PostToolUseFailure, Notification, UserPromptSubmit, SessionStart,
  SessionEnd, Stop, StopFailure, SubagentStart/Stop, PermissionRequest,
  PermissionDenied, WorktreeCreate/Remove, FileChanged and others.
* **Hook payload parser** (for the planned relay): `src-tauri/crates/spectra-agents/src/claude.rs` — **Verified (unit tests
  against schema-shaped payloads); Unverified against a live session.**
* **Mapping:** `PreToolUse` for Read/Write/Edit/MultiEdit/NotebookEdit/Glob/Grep
  → `FileTouched` (comet destination); Bash → `CommandStarted`; `Stop` →
  `TurnCompleted` (turn, not task); `PermissionRequest` → `PermissionRequested`;
  `Notification` with `notification_type` `idle_prompt`/`permission_prompt`
  → waiting/permission states.
* **Observing sessions Spectra did not start:** the Spectra executable itself is
  the hook command (`--observe-relay claude-code`); it forwards the hook's JSON
  to the running Spectra over 127.0.0.1 with a per-launch token, prints nothing
  and always exits 0. **Hooks are never installed silently**: Agent Connections
  shows the exact diff, Guardian asks every time, and user
  (`~/.claude/settings.json`) or repository (`.claude/settings.local.json`)
  scope is offered. Observation only; see
  [EXTERNAL_SESSIONS.md](EXTERNAL_SESSIONS.md). Verified live with Claude Code
  2.1.355.
* **Permission requests:** managed runs use the user's Claude Code
  settings; a tool those settings do not permit is reported in the console
  ("not permitted by your Claude Code settings"). Answering permission
  prompts from Spectra (`canUseTool` via the Agent SDK) is not implemented.
* **Not done, by design:** no transcript scraping for reasoning, no credential
  interception, no undocumented endpoints.

## Codex

* **Interface:** `codex exec --experimental-json` JSONL stream — the same
  interface `@openai/codex-sdk@0.178.0` spawns. Event types verified from the
  SDK's declarations: `thread.started`, `turn.started`, `turn.completed`,
  `turn.failed`, `item.started|updated|completed`, `error`; item types
  `command_execution`, `file_change` (`changes[].path`, `kind:
  add|delete|update`, `status`), `mcp_tool_call`, `agent_message`,
  `reasoning`, `web_search`, `todo_list`, `error`.
* **Parser:** `src-tauri/crates/spectra-agents/src/codex.rs` — **Verified (unit tests);
  Unverified against a live Codex process.**
* **Reasoning items are dropped.** Spectra does not visualise model reasoning.
* `file_change` only produces `FileTouched` when `status == completed`; a
  failed patch yields an error event and no comet landing.
* **Existing interactive sessions:** Codex's lifecycle hooks
  (`~/.codex/hooks.json`) use Claude Code's payload names, so Spectra observes
  Codex sessions it did not start through the same relay
  (`--observe-relay codex`), installed the same way. Codex runs a new hook only
  after you review it in its `/hooks` menu. `notify` is legacy in Codex and
  reports only turn completion, so it is not used. Verified with payloads
  shaped like Codex's published hook schemas; **not verified against a live
  Codex session.** See [EXTERNAL_SESSIONS.md](EXTERNAL_SESSIONS.md).

## ChatGPT notifications

Not assumed to share Codex's interfaces. No integration is implemented or
claimed. To be investigated separately (Phase 7); if no supported interface
exists, Spectra will offer a clearly labelled "open in ChatGPT" action and
document the limitation.

## GitHub

Not yet integrated (Phase 6). Plan: OAuth device flow with least-privilege
scopes, token in the OS credential store (Windows Credential Manager via the
`keyring` crate), never in SQLite or logs. No force-push, branch deletion,
merge or history rewrite without explicit per-action confirmation; branch
protection is respected, never bypassed.

## Identity colours

Claude Code vibrant orange `#FF8C00`, Codex electric blue `#2979FF` and
human pure white `#FFFFFF` are the agent identity colours specified for
Spectra (`src/theme.ts`). They are kept distinct from the Radiant Amber Silk
and from diagnostic severity colours (error red, warning yellow, resolved
green). They are not presented as official brand colours; check the
providers' brand guidelines before distribution.

### Supplemental sessions and interoperability

On the supplemental branch, resume state and transcripts are scoped to the
worktree root, provider and local slot. Earlier descriptions of a shared
per-repository transcript apply to the previous version. See [usage, provider
matrix and verification](INTEROP.md).

## Relay verification update

The previous live evidence above is historical. In this environment codex-cli 0.172.0-alpha.2 accepted the JSON and resume help forms. Resume specifies the documented stdin marker. No paid prompt or new authenticated live session was run. Claude Code was unavailable in that environment. See the [provider matrix](INTEROP.md) for interfaces, evidence and unsupported secondary candidates. Neither managed CLI offers an in-console tool approval channel through the current adapters. Both retain vendor sign-in, plan limits and potential separate API costs. Spectra neither verifies entitlements nor caps spend. ACP remains a controlled peer test. No attachment, live recovery or third-provider claim.

## Guardian Phase II

See [Controlled Execution](CONTROLLED.md) for the disabled-by-default cloud excerpt review, persistent worktree holds and audit recovery. API reports cannot enter Relay or execute tools. Monitored CLI sessions remain uncontained.

## Supervised coding tasks

See [isolated coding and Windows verification](EXECUTION.md) for opt-in Claude Code and Codex Python tasks. This path returns an unsaved editor diff. It is separate from cloud excerpt review and uncontained Monitored CLI sessions.
