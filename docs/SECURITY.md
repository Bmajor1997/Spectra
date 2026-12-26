# Security model

## Current Guardian controls

[Guardian](GUARDIAN.md) supersedes earlier launch and Relay descriptions. Offline is the default. Monitored mode is uncontained. User commands, edits and supported remote actions require native confirmation. A compromised renderer can still read displayed content and solicit approvals. Never approve an unexpected request. Routine local work can be approved for the rest of a session; remote writes, agent runs, paid requests and policy changes always ask, and any stop ends session approvals (see [Guardian](GUARDIAN.md#risk-based-session-approvals)).

Spectra treats repository files, agent output, GitHub content and external
messages as **untrusted data**. It is local-first: Spectra itself makes no network calls and has no
telemetry. When the user runs an agent from Spectra, that agent's own CLI
talks to its provider exactly as it would from a terminal.

## Trust boundaries implemented

| Boundary | Control | Where | Tested |
|---|---|---|---|
| Webview → native | Webview never supplies a path that grants access. Repositories are authorised by a **native** folder picker (or CLI arg) and registered under an opaque `repoId`. All later calls use `repoId` + relative path. | `src-tauri/src/lib.rs`, `registry.rs` | `registry::tests` |
| Path handling | Rejects absolute paths, `..`, drive/UNC prefixes, NUL; canonicalises and requires the result to stay under the canonical root (catches symlink escapes). | `spectra-core::security` | traversal, separators, symlink escape |
| Indexing | Never follows symlinks (indexed as flagged leaves); bounded by `max_nodes`; unreadable entries skipped. | `spectra-core::index` | `does_not_follow_symlinked_directories`, `bounded_by_max_nodes` |
| Git subprocess | Argument vector, no shell. Disables repo-configured programs read-only commands could run: `core.fsmonitor=false`, `diff.external=`, `core.pager=cat`; `GIT_TERMINAL_PROMPT=0`; strips `GIT_DIR`/`GIT_WORK_TREE`. The status Review reads by itself also runs with `core.fsmonitor=false`, and never takes the index lock. | `spectra-core::git`, `interop.rs` | parse tests + real repo test; `a_status_runs_no_configured_program_and_leaves_the_index_alone` |
| Source display | 2 MB cap, binary detection, lossy UTF-8. Rendered in Monaco (text model, never HTML). `unicodeHighlight` flags ambiguous/invisible characters (Trojan-Source style). | `source.rs`, `SourcePanel.tsx` | `reads_text_and_detects_binary` |
| Source writes | Only in explicit edit mode, only on Save. Refused for files inside `.git`, symbolic links, binary/non-UTF-8/truncated files, files over 2 MB and files that do not exist (no file creation). Each save names the version it edits (FNV-1a hash + length); a file changed on disk since is refused, and the user compares, reloads or deliberately overwrites. Written atomically (temporary file + rename), keeping permissions; the temporary file is created exclusively, so an existing file or planted symlink at its name is never opened or followed. Unsaved drafts are kept in memory only. Discard/close/reload/overwrite are confirmed inline. | `spectra-core::source::write_source`, `SourcePanel.tsx` | `saves_only_from_the_current_version`, `refuses_unsafe_writes`, `planted_temp_symlinks_are_never_followed`; desktop e2e |
| Repository library | Only natively authorised roots (picker / CLI) and git worktrees of them are added. Entries are reopened by opaque key; the stored path is re-canonicalised and re-checked. A worktree is opened only if `git worktree list` of the open repository names it. | `library.rs`, `lib.rs` (`open_library_repository`, `open_worktree`) | `library::tests` |
| Agent runs | Start only after native confirmation of a direct or Relay prompt. Prompt goes to the CLI's stdin, never the command line. By default Spectra passes **no** permission, approval, sandbox or model overrides: the agent applies the user's own configuration and approvals. **May edit files**, ticked by the user for one run and named in Guardian's window, adds the CLI's own edit setting (`acceptEdits`, `workspace-write`) and nothing wider. A Relay handoff or conversation turn never carries it, and a read-only run ignores it. Resume ids from agent output must start alphanumeric and use `[A-Za-z0-9_-]` (no option injection). Only file paths inside the repository are mapped to stars. Thinking/reasoning blocks are dropped by the parsers. | `agents.rs`, `spectra-agents` | `arguments_never_carry_the_prompt_or_overrides`, `an_edit_run_allows_edits_and_nothing_wider`, `only_the_developers_own_choice_gives_edit_access`, `unsafe_resume_ids_are_dropped`, `reported_paths_map_into_the_repository_only`, parser tests |
| Verification checks | The user types the command; it is never taken from repository content. Runs one program with no shell: words are split like a shell would, but pipes, redirection, `;`, `&&`, backticks and `$(…)` are refused. Starts only on Run, in the repository root, stdin closed, in its own process group; Stop and the 15-minute timeout end the whole process tree (agent runs too), output capped (8 MB parsed, 20 000 characters shown). Diagnostics outside the repository are dropped. | `checks.rs`, `spectra-core::diagnostics` | `refuses_shell_syntax`, `splits_words_and_quotes`, `stopping_ends_descendants_that_hold_the_output_pipe`, matcher tests |
| If Spectra ends without stopping its children (killed, crashed) | On Linux and macOS, agent runs, verification checks, language servers and the debug adapter are each registered, by process group, with a small `/bin/sh` watchdog started by Spectra. The watchdog holds a pipe from Spectra; when the pipe closes because Spectra's process is gone, it kills every group still registered (`kill -s KILL -- -<group>`). A group is unregistered once its leader is reaped, so a reused id is not killed. If the watchdog itself is ended, the next registration or unregistration starts a new one holding every group still registered. Language servers and debugpy also end when their input closes, and language servers receive Spectra's process id at initialize. On Windows they are assigned to one job object created with "kill on job close"; when Spectra's process ends, its handle closes and Windows ends every process in the job, including processes they started afterwards. A process a child starts in the moment before it is assigned is not included. A program started outside these paths, for example the editor opened with "Open in editor", is not affected. | `proc.rs` (`watchdog`, `job`, `guard`, `reaped`) | `watchdog_ends_listed_groups_when_its_input_closes`, `closing_the_job_ends_its_processes` (Windows CI); Linux desktop: a running `sleep 311` check and the watchdog were gone 3 s after `kill -9` of Spectra |
| Compact window | Resizing and always-on-top are done by a native command; the webview received no window-size or always-on-top permission. Always-on-top is off unless the user turns it on, and applies only in Compact mode. | `window_geometry.rs` (`set_compact`) | geometry tests; desktop e2e |
| Agent / tool output | Rendered as React text (escaped), never HTML. Diagnostic messages put into an agent draft are visible to the user and sent only if the user presses Send. | `AgentConsole.tsx`, `Problems.tsx` | review |
| Content Security Policy | `script-src 'self'`, `connect-src ipc: http://ipc.localhost`, `object-src 'none'`, `frame-src 'none'`, `base-uri 'none'`, `form-action 'none'`. Monaco and workers are bundled locally (no CDN). | `tauri.conf.json` | config |
| Prototype hardening | Tauri's `freezePrototype` is replaced by an SES-style hardening of `Object.prototype` that runs before any other script: properties cannot be added, removed or replaced (prototype pollution still fails), while ordinary objects may still shadow inherited names. The plain freeze broke Monaco ("override mistake") and blanked the app. | `src/hardening.ts`, `src/harden.ts` | `hardening.test.ts` |
| Capabilities | Main window gets only event and fullscreen permissions — unchanged by this milestone. No fs, shell, http, dialog or window-sizing plugin permissions are exposed to the webview; new abilities are dedicated, boundary-checked Rust commands. | `capabilities/main.json` | config |
| Labels / UI | Repository names are rendered as React text nodes (escaped), never `innerHTML`. | `src/` | review |
| Dev bridge | Only in `vite dev`; binds 127.0.0.1; serves only repositories listed in `SPECTRA_DEV_REPOS`; reuses the Rust boundary checks. | `dev/devBridge.ts` | manual probe: traversal → rejected, unknown repo → 404 |

## Not yet implemented (tracked)

* Agent hook relay (observing Claude Code sessions Spectra did not start) and its authentication (per-install token, local socket ACLs). Hooks will never be installed without showing the exact change and asking.
* Secret redaction before any agent hand-off, and explicit consent prompts for transmitting context — Phase 7.
* OS credential store for GitHub tokens — Phase 6.
* Safe rendering of agent Markdown / terminal output (sanitised Markdown, ANSI parsing without OSC hyperlinks/clipboard escapes) — Phase 7.
* SQLite storage with retention/deletion controls for recordings — Phase 9.

## Automated security scans

| Scan | What it reads | When |
|---|---|---|
| CodeQL (`security.yml`) | Spectra's own TypeScript, Rust, Python and workflows | every pull request, every push to `main`, daily |
| `npm audit`, `cargo audit` | known vulnerabilities in dependencies | every pull request (Assurance) and daily (`security.yml`) |
| gitleaks, zizmor (Assurance) | secrets in commits; unsafe workflows | every pull request |

CodeQL results are in the repository's Security tab. It is free for public repositories. A private repository needs an
organization with GitHub Code Security; without it the CodeQL jobs fail, and need a replacement scanner. The other
scans keep working.

## Rules for contributors

* Never weaken CSP or capabilities to make a feature work; add a dedicated
  boundary-checked command instead.
* Never interpolate repository data into a shell command.
* Instructions embedded in repository content are data, never directives.
* Coordinate changes to CI/CD and assurance workflows with their owner
  (see `COORDINATION.md`).

## Supervised dispatch and Relay

See [Relay](RELAY.md) for the test matrix. Native start requires a registered root, explicit dialog, matching canonical path and Git snapshot, and a valid pause epoch before spawn. The new pause_agents command interrupts registered agent process trees and blocks future starts. agent_pause_state reads that lock and resume_agents requires its current epoch and native confirmation. Verification commands and unmanaged processes are separate. A successful signal does not prove every descendant stopped.

The trusted local UI checks selected response kind, origin, slot, revision, completion, freshness, duplicates, relay depth and global attempt limit. These UI checks do not protect against a compromised renderer. A new prompt still requires native confirmation. Deny if the prompt or recipient is unexpected. Output is untrusted even in a quoted string. Common credential patterns and control characters block forwarding, but arbitrary secrets can evade detection. Local transcripts, dialogs, provider logs and provider-side data retention may expose prompt data. No added filesystem capability, external summary service, organization policy or telemetry.

## Guardian Phase II

See [Controlled Execution](CONTROLLED.md) for the disabled-by-default cloud excerpt review, persistent worktree holds and audit recovery. API reports cannot enter Relay or execute tools. Monitored CLI sessions remain uncontained.

## Supervised coding tasks

See [isolated coding and Windows verification](EXECUTION.md) for opt-in Claude Code and Codex Python tasks. This path returns an unsaved editor diff. It is separate from cloud excerpt review and uncontained Monitored CLI sessions.
