# Agent and service integrations

Status legend: **Verified** = checked against the published interface and
covered by tests; **Planned** = designed, not implemented; **Unverified** =
not yet tested against a live agent.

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
* **Parser:** `src-tauri/crates/spectra-agents/src/claude.rs` — **Verified (unit tests
  against schema-shaped payloads); Unverified against a live session.**
* **Mapping:** `PreToolUse` for Read/Write/Edit/MultiEdit/NotebookEdit/Glob/Grep
  → `FileTouched` (comet destination); Bash → `CommandStarted`; `Stop` →
  `TurnCompleted` (turn, not task); `PermissionRequest` → `PermissionRequested`;
  `Notification` with `notification_type` `idle_prompt`/`permission_prompt`
  → waiting/permission states.
* **Transport (Phase 4, planned):** a tiny `spectra-hook` relay executable
  forwards stdin to Spectra over a per-user local socket / named pipe with a
  per-install token. **Hooks are never installed silently**: Spectra will show
  the exact `settings.json` diff and require explicit approval, and offer
  project-local (`.claude/settings.local.json`) scope.
* **Bidirectional sessions (Phase 7, planned):** Spectra-managed sessions via
  the Claude Agent SDK so the Agent Console can send prompts, answer
  permission requests (`canUseTool`) and interrupt.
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
* **Existing interactive sessions:** observing a Codex session Spectra did not
  start requires a supported surface (the app-server protocol or `notify`
  configuration). To be evaluated in Phase 4; until verified, Spectra will
  attribute such activity only as filesystem-observed within that agent's
  associated worktree.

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

## Brand colours

Claude orange `#D97757` and Codex blue `#478BFF` are prototype references.
Verify official brand colours and usage guidelines before distribution.
