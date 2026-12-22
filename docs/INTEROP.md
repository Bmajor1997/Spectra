# Local interoperability

## Guardian update

Existing Git proof checks still apply. Guardian adds native approval for remote reads and commands and blocks selected protected paths. Worktree holds cover the registered root, excluding sibling roots. See [Guardian](GUARDIAN.md).

## How to use the supplemental branch

Open a **trusted Git worktree** in desktop Spectra. The browser bridge has no Git mutation commands.
Use Agents to select the native provider. **+ Session** allocates a separate slot. Expand Local participants to search by name, ID, assignment excerpt or activity. Select a recipient before typing. Pin a transcript and switch recipients to compare conversations. Only the addressed composer sends. Stop targets the run, and New conversation resets continuation for that slot. Prompts and attachments are never automatically forwarded. Shared filesystem access still lets one process observe another's files. Prefer a separate worktree for each independent assignment.

CL-01 and CX-01 are local labels scoped to the displayed canonical root and app process. They survive conversation switches, not restarts. A branch switch in place reuses the same root. Start a fresh conversation or use a separate worktree when changing tasks. Labels, provider text and human classification complement the existing colors. No new provider colors or comet design were approved. Unread means an event arrived away from the addressed conversation. Re-select to clear. A pinned transcript is read-only. No message history is intentionally written to disk by this feature. Native CLIs may retain their own sessions.

**Git → Refresh changes** shows the index and working tree. Status columns use Git porcelain X/Y. Locate focuses indexed files. Use the existing Monaco editor for Ctrl+F, Ctrl+H and saving. Review disk content before staging. Unsaved drafts are excluded from Git. Diff shows tracked unstaged changes and cached shows the index. New untracked content appears in the staged review after staging. Stage a file, enter a message, choose Review staged, then commit and confirm the native dialog. Check the returned SHA, author and history. If a post-commit check fails, inspect history before retrying. No automatic retry or attribution inference.

The operation field accepts a plain root filename for create, a local branch for branch/switch, or a new single-component branch for worktree. New worktrees are siblings named spectra-<branch>. Open through the existing worktree picker. Refresh after changing branches. Only the desktop UI checks active drafts and runs before pull/switch. Review potential overlaps manually. A warning compares same-root, same-path observed writes within five minutes or a known unsaved draft. It does not establish overlapping lines or incompatible changes. Git conflict codes are separate. Resolve manually before staging. No automatic cleanup, conflict resolution, rename, deletion, or encoding conversion. **parts** lists a tracked text file's change blocks (working and staged); **Stage change** and **Unstage change** apply one block to the index after a native Guardian confirmation. The webview sends only the block's position and fingerprint: Spectra re-reads the diff, shows the block's text (up to 40 lines) in the native confirmation, refuses a block that moved, and builds the patch itself. Non-ASCII file names work; names git must quote (quotes, backslashes, control characters) are staged whole. The working file is never modified. New, deleted, renamed, mode-changed and binary files are staged whole.

Use an already authenticated plain github.com HTTPS or SSH origin. Fetch, fast-forward pull and explicit push are separate. Push uses the reviewed commit and same-named feature ref and refuses main/master. No force or automatic push. Server rules still apply. Authenticate gh separately. Use prs to record the origin, current branch and default branch before a remote write. Use a PR number for pr, patch, comments or checks. Review reported head and status before acting. Runs lists recent Actions runs. Rules and protection query main, subject to permissions. Create-pr uses the entered title, the current branch once the remote is at HEAD, and the repository's default branch as base. Reviewer uses the entered account on the current branch's open PR. Push, create-pr and reviewer are checked with the remote or GitHub afterwards; see [REMOTE_WRITES.md](REMOTE_WRITES.md). No AI-specific review request, merge, webhook or deployment. Empty results do not establish protection.

**code** requests opening the source panel file, falling back to the selected path. The editor must already be installed. On Windows the launcher checks standard local Programs and Program Files locations for Code.exe. On Unix it checks /usr/bin, /usr/local/bin and /snap/bin. No shell shims, extension installs, configuration changes or local listeners. Existing source-version polling can observe saved changes only. No identification of the originating editor or unsaved external buffer is possible here.

## Provider matrix

Scope is Spectra support on this branch. Unless explicitly shown, no supported version, installation, Windows runtime, account entitlement, subscription compatibility, API billing rate, live authentication, ACP connection, native adapter, bidirectional session, concurrency, attachment, continuation, file/tool events, approval, cancellation or reconnection has been verified. No paid calls or consumer chat access. Validate each vendor's current licensing and billing before any connection. No additional live provider buttons.

| Provider | Status | Interface and evidence |
|---|---|---|
| Claude Code | Partially verified | Existing native claude CLI, user CLI authentication and policy. Parser tests and slot routing. Separate launches, resume IDs, tool/file events where emitted and process stop. No new live run or attachment. |
| Codex | Partially verified | Existing codex CLI and own login. Parser and slot tests, separate launch, thread continuation and stop. No new live run or external attachment. |
| ACP | Experimental | [Official initialization](https://agentclientprotocol.com/protocol/initialization) and Apache-2.0 @agentclientprotocol/sdk 2.15.0 stable v1. Controlled SDK peer only. No terminal or file capabilities requested. Permission responses cancel. Single active prompt per channel, bounded text chunks, scoped session ID, cancel notification. No connection broker, tool display, recovery, provider authentication, load or UI binding yet. |


## Security and remaining verification

The native IPC allowlist resolves a registered root, uses argument vectors and literal Git paths, checks links and asks for native confirmation of changes. Review the actual target. Native git can execute user configuration, hooks, filters, signing programs and credential helpers. This is not a sandbox for untrusted repositories. GitHub CLI and Git must be trusted PATH programs. No credential storage added. Worktree creation grants a narrowly named sibling write. Review and commit compare staged state before committing and verify the resulting tree. External writers, hooks and filesystem replacements can still race the checks. No guarantee of atomicity across Git processes. Output size limits apply after process completion. Long-running helpers have no new timeout. Treat diffs, terminal output and PR text as sensitive untrusted text. The renderer displays text without evaluating Markdown or commands.

Before merge run a Windows Tauri build, smoke-test prompts, focus and dialog cancellation, simulate interrupted helper processes, concurrent changes and protected remote rejections in a disposable sandbox, validate a real vendor ACP handshake under approved credentials and test malformed frames and transport shutdown. Keep worktree removal, complex file mutations, live editor telemetry, API-backed assistants and Teams disabled until independently designed and tested.

Local verification commands include npm ci --ignore-scripts, npm audit --audit-level=high, npm run typecheck, npm run lint, npm run deadcode, npm run test:ci and npm run build. From src-tauri run cargo fmt --all -- --check, cargo test --locked -p spectra-core -p spectra-agents, cargo build --release --locked -p spectra-core --bin spectra-index and cargo check --locked. Build the indexer before Vitest. For standalone Git fixtures run rustc --edition 2021 --test src/interop.rs -o /tmp/interop-tests followed by /tmp/interop-tests. Tests use temporary worktrees. Live GitHub probes only read PR #5 and repository metadata.

## Guardian Phase II

See [Controlled Execution](CONTROLLED.md) for the disabled-by-default cloud excerpt review, persistent worktree holds and audit recovery. API reports cannot enter Relay or execute tools. Monitored CLI sessions remain uncontained.

## Supervised coding tasks

See [isolated coding and Windows verification](EXECUTION.md) for opt-in Claude Code and Codex Python tasks. This path returns an unsaved editor diff. It is separate from cloud excerpt review and uncontained Monitored CLI sessions.
