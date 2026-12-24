# Developer interoperability (master brief §27)

Spectra should complement the IDE and terminal a developer already uses. This page covers
observing Claude Code and Codex sessions started outside Spectra, and what was found for
each other §27 item.

## Sessions started outside Spectra (observation only)

![Agent Connections listing a Claude Code session started in a terminal](media/external-sessions.png)

**What it does.** Agent Connections has a section **Sessions started outside Spectra**.

- With Spectra's hooks installed, Claude Code and Codex sessions started anywhere (a
  terminal, an IDE's terminal) report session, prompt, tool and file events to the running
  Spectra. The agents that Spectra starts itself run the same hooks, but they carry
  `SPECTRA_MANAGED` in their environment and the hook then reports nothing: they are followed
  as runs, not listed here a second time.
- Each session is listed with:
  - its state (idle, working, waiting in the agent, ended);
  - its latest activity (a tool name, a repository-relative path, or a command's program
    name only);
  - counts of tools and files;
  - whether it works in the repository on screen, another open repository, or none.
- Files the session touches in the repository on screen light up on the map, and the
  agent's comet flies to them, as for runs Spectra starts.
- Every session is marked **Observed · not controlled**.

**What it does not do.** This is observation, not enforcement.

- Spectra cannot pause, stop or restrict these sessions.
- Guardian does not control them, and Guardian's Stop all agents does not reach them.
- They are not contained by Guardian's offline profile, and they are not on the Assignment
  Board.
- Their permissions stay entirely with the agent: the hook prints nothing and always exits
  0, so it never answers a permission question, blocks a tool or adds context.
- Nothing about these sessions is shown as protected or blocked.

**How it works.**

| Part | What it is |
|---|---|
| Hook command | `"<Spectra executable>" --observe-relay claude-code` (or `codex`), registered for the agent's documented lifecycle events. Claude Code: SessionStart, SessionEnd, UserPromptSubmit, PreToolUse, PostToolUse, PostToolUseFailure, Stop, StopFailure, Notification. Codex: SessionStart, SessionEnd, UserPromptSubmit, PreToolUse, PostToolUse, Stop. Each entry has a 10-second timeout. |
| Relay | The Spectra executable started with `--observe-relay` exits before any window or state starts. It reads the hook's JSON from stdin (at most 8 MiB) and reads `observe.json` from Spectra's local data folder. It sends the JSON to `127.0.0.1:<port>`, giving up after 300 ms to connect and 2 s to write. It prints nothing and exits 0 whether or not Spectra is running. |
| Listener | Spectra listens on 127.0.0.1 on a free port. At start it writes `observe.json` (port, plus a random 256-bit token for this launch, readable by your account only) to its local data folder, and removes the file on exit. A connection must start with that token. Other connections are refused and counted. At most 16 connections are handled at once. |
| Parsing | Claude Code and Codex hook payloads use the same names (`session_id`, `hook_event_name`, `cwd`, `tool_name`, `tool_input`). Both go through the existing hook parser, `spectra-agents/src/claude.rs`. Codex's file edits arrive as `apply_patch`, and the file headers in the patch become file events. |
| Attribution | Events are attributed to the agent the hook names and the session id it reports. The session's working folder (`cwd`) is matched to the innermost open repository. File paths are made repository-relative natively, and paths outside the repository are dropped. |
| Privacy | Payloads are parsed and dropped. Prompts, tool inputs, file contents, assistant messages and commands' arguments are not kept or shown. The web view receives only the event type, agent, session, repository and relative path. Transcript paths in the payload are ignored, and transcripts are never read. The session list is kept in memory and is empty after a restart. |

## Installing and removing the hooks

![Guardian asking before Spectra writes the hooks](media/external-hooks-guardian.png)

Nothing is installed silently. For each settings file, **Review install** (or **Review
update**, **Review removal**) shows the exact change before anything happens:

- a summary of how many Spectra entries are added or removed;
- whether the file is rewritten with standard indentation;
- the before/after diff.

**Write this change…** then opens Guardian's native dialog (operation `integration`). It
asks every time: no session approval is offered. The file is written only if:

- you approve; and
- the file is byte-for-byte what you reviewed, checked both before and after the dialog.

Otherwise nothing is written and you review again.

The new file replaces the old one atomically. If a user-wide settings file is a symbolic link (into a dotfiles repository, for example), Spectra writes the file it points to, so the link stays a link. A repository's `.claude` folder or `.claude/settings.local.json` that is a link (or a Windows junction) is refused instead, before the review and again before the write: the repository's content is untrusted, and such a link could send the change to any file, such as the user-wide settings, while the approval names the in-repository path. Agent Connections shows the repository target as unreadable with the reason.

A hook that connects in the moment between Spectra publishing `observe.json` and being ready is dropped (its relay gives up quietly); observation continues.

| Target | File | Covers |
|---|---|---|
| Claude Code, user | `~/.claude/settings.json` (`$CLAUDE_CONFIG_DIR/settings.json` when set) | Every Claude Code session for your account |
| Claude Code, repository | `<repository>/.claude/settings.local.json` | Claude Code sessions in that repository. Git does not ignore this file by default and Spectra does not change `.gitignore`, so keep it out of commits |
| Codex, user | `~/.codex/hooks.json` (`$CODEX_HOME/hooks.json` when set) | Every Codex session for your account |

- **Only Spectra's entries change.** Spectra recognises its own entries by the
  `--observe-relay` argument. Installing first removes any older Spectra entries, so there
  are no duplicates and an old path is replaced. Removing takes out only those entries,
  plus any group or event left empty. Your other hooks, keys and their order stay as they
  are.
- **A file Spectra cannot read as JSON is never changed.** It is reported as "Cannot be
  changed".
- **The executable path must be safe in a shell.** Both agents run hook commands through a
  shell, so an executable path containing characters a shell would expand (`$`, `` ` ``,
  `"`, `\`, `!` and line breaks on Unix; `"`, `%`, `` ` ``, `$` and line breaks on Windows)
  is refused.
- **After moving Spectra, update the hooks.** The status then reads "Needs update", and
  **Review update** rewrites the path.
- **Codex's own trust step still applies.** Codex runs a new user hook only after you
  review it in Codex's `/hooks` menu (its `trusted_hash` mechanism). Spectra does not set
  or bypass that. Hooks also stop running if an administrator sets
  `allow_managed_hooks_only` in Codex's `requirements.toml`.
- **When sessions appear.** An agent reads its hooks when a session starts, so sessions
  that were already running when the hooks were installed do not appear.

## Verification

| What | How | Result |
|---|---|---|
| Installer merge and removal | Unit tests (`observe.rs`) | Other hooks and keys kept, in order; reinstall does not duplicate; another Spectra path reads as outdated; removal restores the original exactly; non-JSON refused; key order kept; reformatting reported |
| Relay protocol | Unit test over a real 127.0.0.1 socket | Correct token accepted; wrong token and unknown agent refused; endpoint file mode 0600 |
| Codex payloads | Unit test against the shape of Codex's generated `pre-tool-use.command.input.schema.json` (openai/codex main, December 2026) | `apply_patch` add, update and delete headers become file events attributed to Codex |
| Claude Code payloads | Unit test with payloads captured from Claude Code 2.1.355 | SessionStart, Stop and SessionEnd parsed |
| Desktop, Claude Code user scope (Linux, Xvfb) | Isolated HOME holding an existing set of hooks. Reviewed the diff and approved once in Guardian. Then ran a real `claude -p` (2.1.355) in a scratch repository, from a terminal outside Spectra | Existing hooks kept; the session appeared (Read of README.md, 1 tool, 1 file, ended) and README.md lit up; Guardian journal recorded the request and approval |
| Desktop, stale review | Changed the file after the review, then clicked Write | "changed since you reviewed it"; nothing written |
| Desktop, removal | Review removal, approve | File equal to the original (plus the key added during the stale test), key order kept |
| Desktop, Claude Code repository scope | Install denied: no file created, denial journaled. Installed again and approved, then a second real `claude -p` in that repository | Session observed. `git status` showed `.claude/` untracked, so the UI no longer calls the file ignored |
| Desktop, Codex | **Codex is not installed here.** Installed `~/.codex/hooks.json` through the UI, then ran the installed command line exactly as Codex's command runner does (`$SHELL -lc "<command>"`) with payloads shaped like Codex's schemas | Session listed as Codex and `src/lib.rs` and `src/main.rs` lit up. Relay printed nothing and exited 0, including when Spectra was not running. **A live Codex session has not been observed** |
| Endpoint lifecycle | Desktop | `observe.json` written at start with mode 0600, removed on exit |

Not verified: Windows and macOS (the paths and quoting rules are implemented, but Spectra
has not run there), a live Codex session, and Codex's `/hooks` trust review.

## The other §27 items

| §27 item | Official mechanism investigated | Status in Spectra |
|---|---|---|
| Observing Claude Code sessions launched outside Spectra | Claude Code command hooks (`settings.json`), JSON on stdin | **Implemented** (above), verified live |
| Observing Codex sessions launched outside Spectra | Codex lifecycle hooks (`hooks.json` or `[hooks]` in `config.toml`), same wire names as Claude Code. Codex's `notify` is marked legacy in its source (`legacy_notify.rs`) and reports only turn completion, so Spectra uses hooks | **Implemented**, verified with schema-shaped payloads only |
| Agent event attribution | Hook payloads name the agent (by which hook ran) and the session id. Runs Spectra starts are attributed from their own event streams | **Implemented**. A change made by a process without hooks (an editor, a script) is not attributed to anyone; saved changes are noticed by source-panel polling as external changes only |
| Navigation to external IDEs | Launching the editor's executable with a validated path | **Existing**: the `code` operation opens a file in an installed VS Code after Guardian's approval ([INTEROP.md](INTEROP.md)). No other editor is launched |
| External editor activity | None without an editor extension. Editors expose open and unsaved buffers only to their own extensions | **Not implemented.** Saved changes are seen by polling; unsaved buffers and which editor made a change cannot be known |
| File selection synchronization | VS Code's extension API (`window.onDidChangeActiveTextEditor`) or JetBrains plugins; both need Spectra to ship and the user to install an extension | **Not implemented.** No extension exists, and none is presented as available |
| Workspace synchronization | Same as above (an extension would need to report the editor's workspace folders) | **Not implemented.** Spectra opens a folder or worktree you choose |
| Diagnostics interoperability | Language Server Protocol diagnostics; SARIF; problem matchers on check output; GitHub check runs | **Implemented** through language servers on PATH, check runs, SARIF/npm audit and CI failures (FEATURE_STATUS.md). Diagnostics from an external IDE's own session cannot be read without an extension |
| Debug Adapter Protocol | DAP adapters started by Spectra | **Implemented**: debugpy, GDB, LLDB, Delve and js-debug. Attaching to a debug session an IDE started is not implemented |
| Language Server Protocol | LSP servers on PATH started by Spectra | **Implemented**, read-only (hover, definition, references, diagnostics) for Pyright, rust-analyzer, gopls and clangd |

The supported line between observation and enforcement:

- **Enforced:** Guardian can pause, stop, contain or block only runs Spectra itself starts
  (managed runs, checks, language servers, debuggers).
- **Observed only:** sessions started elsewhere are observed through hooks, and the UI
  says so wherever they appear.
