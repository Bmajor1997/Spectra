# Feature status matrix

## Guardian status

Native session admission, approval binding, worktree interruption, quarantine, bounded streams, local recovery previews and audit receipts are implemented. Linux offline isolation has a synthetic negative probe. Provider-level autonomy, spend limits and complete tree verification are unsupported. See [all fourteen controls](GUARDIAN.md).

The Guardian workspace is a security center with eight sections (Overview, Live Activity, Threats and Incidents, Authorizations, Agent Monitoring, Audit History, Quarantine and Recovery, Security Policies), all read from native state. The live feed covers the current session only; earlier sessions are in Audit History as digests. Verified on the Linux desktop under Xvfb; not on Windows or macOS. See [Security center](GUARDIAN.md#security-center).

Legend: ✅ implemented & tested · 🟡 partial · 🧪 implemented, not yet verified live · ⬜ not started.
"Tested" names the kind of verification: **U** unit, **I** integration
(real filesystem/git/Rust binary), **E** end-to-end (Chromium + real
repositories via dev bridge), **D** desktop end-to-end (the Tauri app
driven under Xvfb on Linux, real repositories, screenshots reviewed),
**M** manual visual review of screenshots.

Windows: the Rust workspace passes `clippy` for `x86_64-pc-windows-msvc`;
the Windows installer and a run on Windows have **not** been verified in
this environment.

| Area | Feature | Status | Verification |
|---|---|---|---|
| Shell | Tauri 2 app, strict CSP, least-privilege capabilities | ✅ | builds + tests on Linux; Windows target type-checked (clippy) |
| Shell | Prototype hardening without the "override mistake" (replaces `freezePrototype`) | ✅ | U (`hardening.test.ts`), D (black screen fixed) |
| Shell | Window sized to the display work area, DPI-aware, geometry restored safely | ✅ | U (resolution × scaling matrix), D |
| Shell | Error boundaries per region with recovery | ✅ | U, D |
| Shell | Native repository picker, CLI initial repository | 🟡 | CLI path D; picker not exercised headlessly |
| Repositories | Switcher: recents, favorites, browse, search, remove, branch/worktree. A damaged `repositories.json` is moved aside (`repositories.unreadable-<time>.json`), never overwritten; one that cannot be read at all is left alone and not saved that session | ✅ | U (library), D |
| Repositories | Per-repository state: camera, mode, selection, expanded folders | ✅ | U, D |
| Indexing | Real repository walk, .gitignore, default exclusions | ✅ | U, I |
| Indexing | Configurable include/exclude rules (core API) | 🟡 | U; no UI yet |
| Indexing | Symlink safety, node cap | ✅ | U |
| Git | Branch, HEAD, worktrees, uncommitted changes, conflicts | ✅ | U, I, E |
| Layout | Deterministic, repository-specific 3D geometry | ✅ | U, E |
| Layout | Incremental layout keeping existing stars fixed | ✅ | U (`scene.rs` rescan test), D (watcher rescans) |
| Layout | Persistent positions across sessions and tree changes: saved per repository and reused when it is reopened; removed files keep their place for 30 days ([ARCHITECTURE.md](ARCHITECTURE.md#spatial-memory)) | ✅ | U (format, validation, ageing, cap, reopen), D (Linux: positions file unchanged after restart; after five files were added while Spectra was closed, all 11 earlier stars reopened at their saved positions) |
| Visualization | Semantic zoom with hysteresis; Universe / Nearby / Full detail; density budget | ✅ | U (`detail.test.ts`), D |
| Visualization | Activity decay; error / warning / resolved star states | ✅ | U, D |
| Visualization | Adaptive silk (stationary shimmer, emphasis by focus) | ✅ | E, M |
| Visualization | Label prioritisation | ✅ | U, M |
| Visualization | Scale: 100 → 100k files | ✅ | benchmark on synthetic fixtures (`docs/BENCHMARKS.md`) |
| Panels | Resizable inspector / source panels, persisted | ✅ | U (`layout.test.ts`), D |
| Source | Monaco Review, local bundling, language workers | ✅ | E, D |
| Source | Explicit edit mode, save (Ctrl+S) / discard, inline confirmations | ✅ | U (core), D |
| Source | Conflict-safe saves: version check, atomic write, refuses `.git`/symlinks/binary/new files | ✅ | U (`source.rs`), D |
| Source | External change detection (polling), compare / reload / overwrite | ✅ | D |
| Source | Diff of unsaved changes; pinned scrollable grid with expansion | ✅ | U (store), D |
| Source | Editor tabs, search within files and language servers already installed (sections below); commits in Source Control | ✅ | U, D (Linux) |
| Agents | Claude Code managed runs (`claude -p --output-format stream-json`) | ✅ | U (parser), I (replay of a live stream), D (live run in the app) |
| Agents | Codex managed runs (`codex exec --experimental-json`) | 🧪 | U (parser); **no live Codex run** (CLI help checked separately) |
| Agents | Unified agent console: one conversation per repository, provider and slot, continue / new, stop | ✅ | U, D (Claude Code) |
| Agents | Group conversations: you and two to four agents taking turns, agents choosing the next speaker, per-agent turns, messages added mid-group, one Guardian approval per message ([GROUP_CONVERSATIONS.md](GROUP_CONVERSATIONS.md)) | ✅ | U, D (stub CLIs, Linux) |
| Agents | Resource usage in Mission Control: measured time, CPU, memory, processes and output per run, CLI-reported tokens and cost, and an optional enforced memory ceiling ([RESOURCE_USAGE.md](RESOURCE_USAGE.md)) | ✅ | U, D (stub CLI, Linux) |
| Agents | Comets from real file events (Claude orange, Codex blue, human white) | ✅ | U, E, D |
| Agents | A point of light per agent session beside the file it was last observed at, with its name (CL-01, CX-01), eleven states, and a tail along the path it flew. In Replay, from the record. See [AGENT_CORES.md](AGENT_CORES.md) |
| Security risks | A file with an unresolved risk pulses red at one of four severities until a later scan or Guardian resolves it, also after a restart; labels, folders that stand for their files, overview, list, filter and focus. See [SECURITY_RISKS.md](SECURITY_RISKS.md) | ✅ | U, B (pixels of each severity), D (Linux: scan, restart, partial fix, clean scan) |
| Agents | Observing Claude Code sessions Spectra did not start (lifecycle hooks, installed only after a reviewed diff and Guardian's approval; observation only, not controlled) | ✅ | U (installer, relay protocol, payloads captured live), D (Linux: real `claude -p` sessions at user and repository scope observed; stale review, deny and removal) — [EXTERNAL_SESSIONS.md](EXTERNAL_SESSIONS.md) |
| Agents | Observing Codex sessions Spectra did not start (Codex lifecycle hooks in `~/.codex/hooks.json`) | 🧪 | U (payloads shaped like Codex's hook schemas), D (Linux: hooks installed through the UI; the installed command run as Codex runs it, with schema-shaped payloads); **no live Codex session** (Codex not installed) |
| Agents | "May edit files" for one run, from the console or the Assignment Board, named in Guardian's approval; a run that was refused actions ends as incomplete, not completed | ✅ | U |
| Agents | Permission prompts answered from Spectra | ⬜ | without "May edit files", runs use each agent's own settings, and what those refuse is shown, not answered |
| Diagnostics | Verification checks (one program, no shell) with problem matchers | ✅ | U (matchers, splitter), D (tsc) |
| Diagnostics | Agent tool failures and git conflicts as problems | ✅ | U |
| Diagnostics | Spatial navigation: star states, folder aggregation, fly-to + line highlight, F8 | ✅ | U, D |
| Diagnostics | Verified resolution on re-run; resolution actions (fix, ask original agent, independent review, re-run) | ✅ | U, D |
| Diagnostics | Python debugger over DAP (debugpy already installed; breakpoints, stepping, call stack, variables, output) | ✅ | U (allowlist, launch, path confinement, routing), D (Linux) |
| Diagnostics | Security scanner results: SARIF (Semgrep, Trivy, Gitleaks, Checkov, CodeQL…) and `npm audit --json` run as checks become located Security problems; secrets in findings withheld ([SECURITY_SCANNERS.md](SECURITY_SCANNERS.md)) | ✅ | U (SARIF, npm audit, withholding, confinement), D (Linux: real npm audit; SARIF file) |
| Diagnostics | CI failures linked to source: GitHub check runs for HEAD, annotations and job logs placed on tracked files; resolved only when CI completes without them ([CI_FAILURES.md](CI_FAILURES.md)) | ✅ | U (check runs, annotations, path mapping, real Windows log, merge rules), D (Linux: real Spectra CI for c5c9e08) |
| Diagnostics | Debuggers for other languages, when installed: C, C++, Rust and other native programs under GDB 14+ or LLDB (`lldb-dap`); Go under Delve; JavaScript under js-debug | ✅ | U (program and package discovery, launch configurations), I (live GDB, LLDB, Delve and js-debug sessions through Spectra's relay), D (Linux: Rust under GDB, Go under Delve, JavaScript under js-debug) |
| Operating modes | Ambient / Workspace / Focus / Compact, state preserved across switches | ✅ | U (`operating.test.ts`), D |
| Operating modes | Compact window + user-controlled always-on-top (native, no new webview permission) | ✅ | U (geometry), D (resize/restore) |
| Accessibility | Reduced motion, glow/size controls, high contrast, accessible navigator, ARIA | ✅ | axe audit (browser) and desktop review on Linux: [ACCESSIBILITY_AUDIT.md](ACCESSIBILITY_AUDIT.md); screen readers not checked |
| Filesystem | Watcher: external changes rescan the open repository; stars, camera, history and activity stay; neutral touch on changed stars | ✅ | U (path filter, coalescing), D (Linux: create, edit, commit, delete) |
| Filesystem | Editor Genesis: created, changed, renamed and deleted files, found by a walk the OS watcher triggers (every 1.5 s for repositories it does not watch, 15 s as a safety net for the one it does); history and versions saved on this device across launches, within limits, with a confirmed clear; compare with the previous version or the last commit; Pause and Return to Live; inferred agent attribution ([GENESIS.md](GENESIS.md)) | ✅ | U (`genesis.rs`, `genesis.test.ts`), D (Linux desktop) |
| Replay | Replay workspace over the activity timeline ([REPLAY.md](REPLAY.md)) | ✅ | U (`playback.test.ts`), D (Linux desktop) |
| Detached panels and displays | Activity Timeline and security activity in their own windows; move windows between displays ([DETACHED_PANELS.md](DETACHED_PANELS.md)) | ✅ | U, D (Linux desktop, virtual monitors) |
| Context menus and shortcuts | Right-click and Shift+F10 menus with agent actions; shortcut list ([SHORTCUTS_AND_MENUS.md](SHORTCUTS_AND_MENUS.md)) | ✅ | U, D (Linux desktop) |
| Layouts and docking | Named layouts; dockable console and Problems; inspector side ([LAYOUTS.md](LAYOUTS.md)). A damaged `panels.json` is moved aside like the repository list, so saved layouts are never overwritten | ✅ | U, D (Linux desktop) |
| System tray | Tray status, configurable close and minimize ([BACKGROUND.md](BACKGROUND.md)) | ✅ | U, D (Linux, stand-in tray host) |
| Command palette | Ctrl+K palette with global search ([COMMAND_PALETTE.md](COMMAND_PALETTE.md)) | ✅ | U, D (Linux desktop) |
| Onboarding | Seven-step resumable setup guide ([ONBOARDING.md](ONBOARDING.md)) | ✅ | U, E (browser smoke), D (Linux desktop) |
| Notifications | Notification center with categories, unread, filters, preferences ([NOTIFICATIONS.md](NOTIFICATIONS.md)) | ✅ | U, D (Linux desktop) |
| GitHub activity notices | — | ⬜ | — |
| Teams | See README roadmap | ⬜ | out of scope for this milestone |
| Organization policy (local) | Administrator file that can only tighten Guardian; locks when unusable ([ORGANIZATION_POLICY.md](ORGANIZATION_POLICY.md)) | ✅ | unit and integration tests; desktop app on Linux (active and locked). Windows and macOS not run |
| Performance | FPS meter, index/layout timings, scale benchmark | ✅ | E, benchmark (software GL only) |

Nothing listed as ⬜ is presented as functional in the UI. "Ask Claude Code" /
"Ask Codex" only open the agent console with a draft; Send is disabled when
that agent's CLI is not found (the console shows "not found") or outside the
desktop app. Checks and saving need the desktop app and say so.

## Supplemental interoperability branch

This work builds on PR #5 through f55c31b3af29bc58aaa6a66e99497602524536d0.
It is pending desktop validation. See [interop evidence](INTEROP.md) before enabling
additional providers or remote writes. No Teams features were added.

| Acceptance criteria | Evidence and remaining gaps |
|---|---|
| 1–3 | Registry dispatch and ACP v1 controlled peer tested. Existing native CLI adapters reused. Extra provider process launch, live simultaneous providers and renderer-independent onboarding remain unverified. |
| 4–6 | Scoped slots, isolated draft and transcript tests, duplicate launch rejection and independent pending dispatch tested. Concurrent real CLI processes and desktop interruption unverified. |
| 7–8 | Short labels, classification, text filtering, status, assignment excerpt and unread session markers implemented. Filter logic tested. Visual, accessibility, diagnostics and folder synchronization incomplete. |
| 9–11 | Disposable Git repository verified staging, unstaging, stale review rejection, authored commit, branch creation/switch, dirty refusal and sibling worktree creation. Partial staging (one change block) and unstaging verified in a disposable repository test and in the Linux desktop build, including a cancelled Guardian prompt. Worktree removal (dirty refusal, ignored-file refusal, symbolic-link refusal, clean removal, branch kept) verified in the disposable repository test and in the Linux desktop build; removal is also refused while a check or debug session Spectra started runs in that worktree, and its language servers are stopped once it is removed; meanwhile Guardian admits no agent run there without holding its gate (`a_running_check_is_known_by_its_worktree`, `a_worktree_being_removed_is_marked_once_until_the_removal_ends`); the Guardian-hold and draft refusals are not exercised by a test. |
| 12–13 | Live read-only probes for PRs, checks, comments, diff and workflow runs. Rules endpoint returned an empty array. Classic protection unavailable. Push, fetch and pull verified against a controlled remote and checked against it afterwards ([REMOTE_WRITES.md](REMOTE_WRITES.md)); push, create-pr and a refused reviewer request also run on GitHub against a disposable private repository; a successful reviewer request not yet run (needs a second account). Check-to-source navigation unverified. |
| 14–15 | Launch by validated file path implemented for two editors. No live launch test, extension, selection telemetry, unsaved edit detection in external editors or authenticated editor connection. |
| 16–17 | Recent write overlap heuristic tested. Dirty switches blocked. Existing draft/version checks retained. No desktop race, semantic or cross-worktree attribution proof. |
| 18–20 | Limitations documented. Existing core and frontend tests passed. Full desktop regression unverified. Teams excluded. |

## Individual communication

[Relay and Mission Control](RELAY.md) add supervised one-hop requests, local decision history, six-question summaries, run evidence, completion indicators and a native emergency dispatch lock. Controlled routing and interlock tests cover policy behavior. Authenticated joint sessions, real interruption on Windows and provider-enforced file or spending restrictions remain unverified.

## Guardian Phase II

See [Controlled Execution](CONTROLLED.md) for the disabled-by-default cloud excerpt review, persistent worktree holds and audit recovery. API reports cannot enter Relay or execute tools. Monitored CLI sessions remain uncontained.

## Supervised coding tasks

See [isolated coding and Windows verification](EXECUTION.md) for opt-in Claude Code and Codex Python tasks. This path returns an unsaved editor diff. It is separate from cloud excerpt review and uncontained Monitored CLI sessions.

## Editor tabs and search within files

- **Editor tabs.** The source panel shows a strip of up to 12 recently opened files, newest first. A tab with unsaved edits is marked with a dot. Its × is disabled while it has edits, and opening more files never pushes it off the strip (the oldest tab without edits leaves instead), so leaving the strip never drops an edit. Files kept open beside have no tab. Switching tabs restores unsaved drafts.
- **Search within files.** Press Ctrl/Cmd+Shift+F or click Find in the statusbar to search for literal text, optionally case-sensitive, across the indexed files of the open repository. Search stops at 500 matches or 5,000 files. It skips binary, unreadable and too-large files and reports how many it skipped. Unsaved drafts are searched as they appear in the editor. Clicking a result opens the file and highlights the line. Search only reads files; it never writes them.
- **Verification.** Unit tests cover the matcher. The flow was checked in Chromium through the dev bridge and in the Linux desktop app under Xvfb: search results, opening a file at a result's line, switching tabs, and keeping an unsaved tab with its draft restored. It has not been tested on Windows.

## Code intelligence (TypeScript and JavaScript)

- **What works.** Spectra uses the language service built into the editor. It runs in the app and launches nothing. In `.ts`, `.tsx`, `.js` and `.jsx` files, the following work across a file and the relative imports it loads:
  - hover types and documentation;
  - go to definition (F12 or Ctrl+click), which opens the target file in Spectra at the definition;
  - peek and find references;
  - completions;
  - signature help.
- **What it reads.** Up to 80 related files, three import levels deep, read-only through the same bridge as the source panel; a file with unsaved edits in a closed tab is read from those edits, not from the disk. The least recently used files leave first. Imports are loaded again shortly after an edit (so new imports work) and every 30 seconds (so changes on disk show up). Files open in an editor are seen with their unsaved edits, and a file you close stays visible to the files that import it.
- **Limits.** Spectra does not load a project's packages (`node_modules`), `tsconfig.json` or path aliases.
  - Type errors are not shown in the editor, because they would be guesses. Syntax errors are still shown. The repository's own checks remain the source of truth for types.
  - Rename is turned off, because it would change files that are not open and leave them unsaved.
  - Python, Rust, Go and C/C++ can use a language server already on PATH, started with approval (next section). Other languages get syntax highlighting only. Spectra does not install language servers.
- **Debugger.** Python through debugpy, native programs (C, C++, Rust…) through GDB or LLDB, Go through Delve and JavaScript through js-debug, all over the Debug Adapter Protocol (next sections). Spectra installs no debuggers.
- **Verification.** Unit tests cover import discovery and resolution. In Chromium through the dev bridge and in the Linux desktop app under Xvfb:
  - hover on an imported function showed its signature and doc comment from the other file;
  - F12 opened that file at line 40 in a new tab;
  - in Chromium, no errors were shown in the editor and none on the page.

  It has not been tested on Windows.

## Code intelligence from installed language servers (Python, Rust, Go, C/C++)

- **What works.** For Python, Rust, Go and C/C++ files, the source panel offers to start a language server that is already on PATH: Pyright (`pyright-langserver`), rust-analyzer, gopls or clangd. Spectra installs nothing; if the server is missing the header says "not found". Starting one asks for Guardian's native approval (operation `language-server`), which shows the server's path and what it may do. Once running, the editor shows the server's hover, go to definition (F12 opens the target file in Spectra), find references and the server's diagnostics as squiggles, also in Review mode. The same button stops it; all servers stop when Spectra exits. If a server exits or crashes on its own, the button offers to start it again.
- **Limits that keep it read-only.** The native side relays only document sync and read-only queries (hover, definition, type definition, references, highlights, symbols, signature help, completion). Requests from the server are answered natively: edits (`workspace/applyEdit`) are refused, documents are not opened on its behalf and configuration comes from Spectra. Rename, formatting, code actions and commands are not available. Model URIs are rewritten to the repository's real location natively, so the web view never handles host paths, and documents outside the repository are refused. rust-analyzer starts with build scripts, procedural macros and check-on-save turned off, so project code is not run; it still runs `cargo metadata`, and gopls runs `go`, which can download dependencies. Definitions in installed packages (outside the repository) are not shown. On Windows only `.exe` servers are started (no `.cmd` shims). Guardian's Stop all agents does not stop language servers; their own button does.
- **Verification.** Rust unit tests cover the method allowlist, URI confinement, native root and settings at initialize, native answers to server requests and framing. Linux desktop build with Pyright on a disposable repository: the approval dialog appeared, hover showed a function's signature and docstring from another file, a type error showed as a squiggle in Review mode, F12 opened the definition's file in Spectra, Stop ended the server process, and after the server was killed from outside it could be started again; no server remained after Spectra exited. rust-analyzer, gopls and clangd were not exercised (not installed here). Not yet checked on Windows or macOS.

## Python debugger (debugpy, Debug Adapter Protocol)

- **What works.** In the desktop app, a Python file's header has **Debug** when Python is on PATH.
  - Click the gutter left of the line numbers to set or remove a breakpoint.
  - **Debug** runs the saved file with `python -m debugpy.adapter` and stops at breakpoints and at uncaught exceptions.
  - The panel under the editor has Continue / Pause (F5), Step over (F10), Step into (F11), Step out (Shift+F11) and Stop.
  - It shows the call stack (clicking a frame opens its file at that line), variables by scope (expanded on demand), and the program's output.
  - The paused line is highlighted in the editor.
- **Requirements.** Spectra installs nothing: debugpy must be importable by the Python on PATH (for example `pip install debugpy` in an activated virtual environment). If it is not, starting says so. Starting asks for Guardian's native approval (operation `debugger`). The dialog names the file and the interpreter, and says that the program runs unsandboxed with the user's privileges, as it would from a terminal.
- **Limits that keep it controlled.**
  - The launch configuration is built natively. The program is a `.py` file inside the repository (symbolic links out of it are refused), it runs in the repository root, and output goes to the panel. No arguments, environment or interpreter come from the web view.
  - Only stepping and inspection requests are relayed. Expressions are not evaluated: there is no watch, debug console input or setting of variables, and breakpoint conditions and log messages are not sent.
  - Requests from the adapter (`runInTerminal`, `startDebugging`) are refused, and child processes are not debugged.
  - Paths are repository-relative in the web view. Breakpoint files must be inside the repository. Frames in the standard library or installed packages show their file name only and cannot be opened.
  - Breakpoints are kept for this launch only and do not follow edits made while debugging.
  - The interpreter is started with `-P` (Python 3.11+) or `-I`, so the repository's folder is not on its import path while debugpy loads. With `-I`, user site-packages are not used either.
  - Stop, closing Spectra and the adapter exiting all end the program: Spectra asks debugpy to end it, then kills the adapter and the program's process if it is still running.
- **Verification.**
  - Rust unit tests cover the request allowlist, the native launch configuration, breakpoint path confinement (including `..`, absolute paths and a symbolic link out of the repository), exception filters, refusal of adapter requests, and path rewriting.
  - Linux desktop app under Xvfb, with debugpy 1.8.23 installed only in a scratch virtual environment, on Python 3.13:
    - a breakpoint stopped on line 8 and showed locals and output;
    - Step into stopped in the called function;
    - Continue ended with exit code 0;
    - Pause on an endless loop showed the loop counter;
    - Globals expanded;
    - Stop and closing the window left no debugpy or program process;
    - cancelling the approval showed "Cancelled".
  - Not tested on Windows or macOS.

## Native debuggers (GDB and LLDB, Debug Adapter Protocol)

![Rust program paused under GDB](media/native-debugger.png)

- **What works.** In the desktop app, a C, C++, Rust, Objective-C, Zig, Swift, Fortran, D, Nim or Odin source file has **Debug…** when GDB or LLDB is installed.
  - Breakpoints are set in the gutter as for Python.
  - **Debug…** lists the programs built in the repository and the debuggers found. **Start** runs the chosen program under that debugger.
  - The panel is the same as for Python: stepping, call stack, variables by scope (Arguments, Locals, Registers), output, Stop (also Shift+F5). The header names the debugger.
- **Requirements.** Spectra installs nothing.
  - GDB 14 or later (it has the `-i dap` interpreter), or `lldb-dap` (also found as `lldb-dap-14` … `lldb-dap-24`, `lldb-vscode`, or inside Xcode on macOS).
  - The program must already be built with debug information (`cc -g`, `cargo build`). Spectra does not build it.
  - Starting asks for Guardian's native approval (operation `debugger`). The dialog names the program and the debugger.
- **Which programs are offered.** Native executables (ELF, PE or Mach-O, and executable on Unix) are listed from:
  - the repository root;
  - the build folders `target/debug`, `target/release`, `build`, `out`, `bin`, `cmake-build-*`, `Debug`, `Release`, `x64/Debug` and `zig-out/bin`, up to two levels deep, at the root and in each top-level folder (a workspace such as `native/target/debug`).

  Libraries, Cargo's `deps` and `incremental` folders and CMake's internals are skipped. Symbolic links are not followed. At most 50 programs are listed.
- **Limits that keep it controlled.**
  - The launch configuration is built natively. The program must be a native executable inside the repository. It runs in the repository root with no arguments. No command, argument or environment comes from the web view.
  - The same request allowlist as for Python applies: no expressions, watches, console input, setting variables, conditions or log messages. Adapter requests such as `runInTerminal` are refused.
  - GDB is started with `-nx`. Auto-loading of `.gdbinit` files and Python scripts from the repository or its libraries is turned off, so opening a repository cannot run its GDB scripts. `debuginfod` downloads are turned off. One consequence is that Rust's pretty-printers are not loaded: a `String` or `Vec` shows its fields, not its text.
  - LLDB runs with a temporary empty home folder as its working directory, so no `.lldbinit` is read. The program still gets your real home folder in its environment.
  - GDB 15 cannot launch a program whose path contains spaces. Spectra refuses such a program under GDB and suggests LLDB.
  - Break on thrown C++ exceptions is not turned on.
- **Verification.**
  - Rust unit tests cover program discovery (build folders, libraries skipped, non-executables skipped, nested workspaces) and the native launch configurations.
  - Live tests drive GDB 15.1 and lldb-dap 18 over the protocol on a C program compiled by the test (including a repository path with spaces): stop at a breakpoint, check the stack frame and line, continue, exit. They are skipped when the compiler or debugger is missing.
  - Linux desktop app under Xvfb with a Rust program built by Cargo in a subfolder:
    - **Debug…** listed both programs found;
    - Guardian named the program and GDB;
    - the breakpoint stopped in `rusty::total` on line 10 with `sum` 0, then 700 after Continue, and the first order's `quantity` 2 and `price_cents` 350;
    - Stop ended the session and left no GDB or program process.
  - Not tested on Windows or macOS by hand. On GitHub's Windows runner, GDB's live session passes. LLVM's `lldb-dap` there cannot be loaded (exit 0xC0000135, a DLL it needs is missing), so the live LLDB test skips on that runner and LLDB on Windows is unverified. If an adapter exits before it answers, the debug panel now shows a failure with its exit code and the end of its error output, naming a missing DLL when Windows reports one.
- **GDB's launch order.** GDB 14 and 15 start the program as soon as it is launched, before the editor's breakpoints arrive, so a short program could finish before stopping. Spectra holds GDB's launch until the editor's configuration is done. Breakpoints set before it are pending and are resolved when the program loads, so the first breakpoint is always hit.

## Go debugger (Delve) and JavaScript debugger (js-debug)

![Go program paused under Delve](media/go-debugger.png)

![JavaScript paused under js-debug](media/js-debugger.png)

- **What works.** In the desktop app:
  - a `.go` file has **Debug…**, which lists the Go main packages of the repository (folders with a non-test `.go` file declaring `package main`, four levels deep at most; `vendor`, `testdata`, hidden folders and folders starting with `_` are skipped) and runs the chosen one under Delve;
  - a `.js`, `.mjs` or `.cjs` file has **Debug**, which runs it with Node.js under js-debug.

  Breakpoints, stepping, call stack, variables, output and Stop work as for the other debuggers.
- **Requirements.** Spectra installs nothing.
  - Delve: `dlv` on PATH, or in `GOPATH/bin` or `~/go/bin` where `go install` puts it, and `go` on PATH. A Delve release supports a range of Go versions. If they do not match, Spectra shows Delve's own message (for example "Go version go1.24.7 is too old for this version of Delve").
  - js-debug: `dapDebugServer.js` from the `js-debug-dap` release of microsoft/vscode-js-debug. Spectra looks for it in these places:
    - unpacked as `js-debug` in the local data folder: `~/.local/share/js-debug` on Linux (or `$XDG_DATA_HOME/js-debug`), `~/Library/Application Support/js-debug` on macOS, `%LOCALAPPDATA%\js-debug` on Windows;
    - installed by Mason (`js-debug-adapter`).

    Node.js must be on PATH.
- **How they run.**
  - Delve builds the package with `go build` in the repository (its `go.mod`). The binary goes to a temporary folder that is removed with the session, never into the repository. `GOTOOLCHAIN=local` stops Go from downloading another toolchain, and the program sees that variable too. Delve dials in to a port Spectra listens on (127.0.0.1, one connection). The program's output is relayed (`outputMode: remote`).
  - js-debug runs from an empty temporary folder and listens on 127.0.0.1 on a port it picks. It runs the program in a second session, which it asks for with `startDebugging`. Spectra opens that session itself, once. It passes on only js-debug's target id and name, and moves the editor onto that session. The editor sees one session, with the program's breakpoints, stops and variables and output from both. Further `startDebugging` requests (child processes, workers) are refused.
  - The launch configurations are built natively. For Delve that means mode `debug`, no build flags, no arguments, and the output path set by Spectra. For js-debug it means the Node.js Spectra found, no runtime arguments, the internal console, and child processes not attached. Nothing from the web view reaches them.
- **Limits.**
  - While a js-debug session runs, any program on this computer can connect to its port. Programs of other users can too, on a shared computer. The same holds for Delve's listening port until Delve connects.
  - Building a Go package can run compilers that cgo calls, and the approval dialog says so.
  - TypeScript is not run directly: debug the compiled JavaScript.
- **Verification.**
  - Rust unit tests cover:
    - Go package discovery;
    - js-debug's port banner;
    - the Delve and js-debug launch configurations, with hostile fields from the web view dropped.
  - Live tests run all four native adapters (GDB 15.1, lldb-dap 18, Delve 1.25.2 with Go 1.24, js-debug 1.151.0 with Node.js 22) through Spectra's relay as the editor drives it, in a repository path with a space. Each test stops at a breakpoint in `twice` and checks the line, the repository-relative path and the file name, then continues to the end. The Delve test also checks that the build left nothing in the package folder. The tests are skipped when the tools are missing.
  - Linux desktop app under Xvfb, with Delve and js-debug installed for this test:
    - JavaScript: `tool.mjs` stopped on line 4 in `total` with `p` 350, then `p` 275 and `sum` 350 after Continue. The output showed `total 625` and the session ended with no js-debug or Node.js process left.
    - Go: `cmd/hello` was listed and Guardian named the build. The program stopped in `main.twice` on line 6 with `x` 21, and `y` was 42 after Step over. Stop left no Delve or program process, and the package folder held only `main.go`.
  - Not tested on Windows or macOS.

## Observatory shell

The [gap matrix](GAP_MATRIX.md) tracks the master brief. This milestone adds the Observatory palette and tokens, the orbital emblem and a persistent, collapsible sidebar with Overview, Live Explorer, Communication, Source Control, Mission Control and Guardian workspaces. The sidebar also shows the repository, runtime, Guardian status and Stop all agents. Editor Genesis, Replay and Notifications appeared as "soon" and opened an explanation, not a mock; all three are now implemented. Ambient and Compact keep Live Explorer without the sidebar. Verification: U (`shell.test.ts`, `operating.test.ts`), E (browser smoke), D (Linux desktop under Xvfb, each workspace screenshotted). Not verified on Windows.

## Conversation history

Agent console transcripts are kept on this device (desktop only) and shown read-only under "Earlier" after a restart. One file per repository lives in `history/` under the app's local data folder, written atomically and owner-only on Unix. Only lines the console already shows are stored; reasoning items never reach the transcript. Text that looks like a credential is replaced before writing, using the same pattern check as Guardian (it can miss secrets). Limits: 600 lines per conversation, 48 conversations per repository, 4,000 characters per line and 8 MiB per file. The least recently active conversations are dropped to stay within the count and the size. Saves and deletes run one at a time, so a delete is never undone by a save in progress. A file that is not valid JSON is never overwritten: saving stops with a message until the history is deleted. Single unreadable lines are skipped. Saved lines are never sent to an agent, cannot be forwarded through Relay and do not resume a provider session. Saving can be turned off in the console. Lines from while it is off are never written, even after it is turned back on; lines recorded before it was turned off and not yet written are saved once it is back on. Deleting a repository's history needs a native confirmation. Relay decisions (below) and notifications ([NOTIFICATIONS.md](NOTIFICATIONS.md#history)) are also kept on this device; Replay reads the saved conversation lines. Windows applies no owner-only file mode here; the folder inherits the user profile's permissions. Verification: U (`history.rs`, `history.test.ts`), D (Linux desktop under Xvfb: save, restart and reload, merge, cancel and confirm delete).

The console lists a run's lines after its prompt even when a fast CLI answers before the start call returns: those lines wait for the prompt, so the saved history and Replay keep the right order.

## Replay

**Replay** in the agent console steps through what one conversation recorded: lines saved on this device from earlier launches, then this launch's lines. Play, pause, step and scrub; the recorded gaps between lines are shortened (0.15–1.5 s, then divided by the 1×–8× speed). Steps that name a file point the scene at it (without adding to Back and Forward); a list shows the files named so far. Replay uses the lines recorded when it opened. Replay only re-shows recorded console lines: agents are not re-run, prompts are not re-sent and file contents are not reconstructed, so files are shown as they are now. Verified in the Linux desktop build with a synthetic saved conversation (step, play to the end, file follow). Not yet checked on Windows.

## Saved Relay decisions

Mission Control keeps a local record of each decided Relay request (denied, expired, blocked, submitted or started) so earlier launches appear under **Earlier launches · saved on this device · read only**. Only the decision is saved: participants, purpose, the developer's objective, outcome, failure text and times. The quoted agent response and the generated prompt are never written, so a saved entry cannot be dispatched again. Credential-like text is withheld (Guardian's check plus any `sk-` key or URL with user information), files are owner-only on Unix, at most 300 decisions per repository are kept, and deleting them needs a native confirmation. Writes run one at a time, also across Spectra windows (an operating-system lock on a file beside the history, which the system releases when a window closes or crashes, so no lock is ever left behind), decisions saved during this launch can be deleted right away, a file that cannot be read is never overwritten (single bad entries are skipped), and a decision pending when the window closes or reloads is sent before it goes. Verified in the Linux desktop build by loading a synthetic saved file and deleting it (cancel and confirm); saving a decision made through live agents is covered by unit tests only, because no authenticated agent CLIs were available. Not yet checked on Windows.

## File watcher

The desktop app watches the open repository with the operating system's file notifications (`notify` crate). Changes are grouped after 400 ms of quiet (at most every 2 s during a continuous burst) and trigger one rescan, never more than one at a time and at least one second after the previous one ended. Once watching starts, one rescan catches up with changes made while the repository was being indexed. Existing stars keep their positions; new files and folders are placed around them. The camera, navigation history and current activity carry over. Changed stars get a neutral touch: the watcher cannot tell who changed a file, so it never shows an agent or a person as the author, and it keeps the colour an agent or person was given for the same change within the previous 5 seconds. Dependency and build folders, files the index leaves out through `.gitignore`, `.ignore`, `.git/info/exclude` or global excludes, and Git internals other than HEAD, the index and refs are ignored (a file merely named like a build folder, such as `build`, still counts, and so does a tracked file covered by an ignore rule or inside a default-excluded folder such as `vendor`, since its edits change Git status; a `!` rule in `.git/info/exclude` wins over the global excludes, as for the index). Editing `.git/info/exclude` re-reads the rules and rescans. In a linked worktree, its Git directory and the shared one outside the working tree are watched too, and a folder opened inside a repository watches that repository's Git directory, so staging, commits and branch switches made elsewhere show up. When a folder is moved, replaced or removed, the ignore rules cached for it are read again. A rescan result is dropped and retried if another load finished meanwhile (for example after a Git action), so an older scene never replaces a newer one. A rescan that fails is retried quietly (no error banner); changes that arrive while another load runs wait for it instead of being dropped. Watch and stop requests reach the desktop shell in the order they were made. When the system refuses to watch a folder, the status bar says "changes not watched". Limits: very large repositories rescan in full on each burst; watching on Windows and macOS is only covered by CI builds, not a live test.

## Notifications

The status bar shows **Notifications** once there is a notice, from this launch or saved from an earlier one ([history](NOTIFICATIONS.md#history)). The [notification center](NOTIFICATIONS.md) page lists every notice with categories, filters and preferences. Each notice comes from a real run or check event (finished, failed, stopped or timed out, with exit code and duration for checks); nothing is synthesized. **Show** opens the matching agent session or the Problems panel (from Ambient or Compact it first switches to the Standard layout, where they are visible; from a workspace page it goes to Communication for a session and to Live Explorer for Problems). Notices are kept for this launch (at most 100) and are not written to disk. Verified in the Linux desktop build with a check run; not yet checked on Windows.

**Desktop notifications.** While the Spectra window is not focused, each notice is also shown as an operating-system notification, through the Tauri notification plugin. Each one shows only the outcome: for checks, "Check passed" or "Check failed" with the exit code and duration; for agents, who finished or failed. Check commands and agent exit reports stay in the app, because the operating system may keep its own notification history. Notifications are at least two seconds apart. One that arrives sooner is held and shown when the gap ends, and several held notices become one summary, so none is lost. The in-app list always keeps every notice. The webview gets no notification permission. It asks a Spectra command, and the desktop shell checks focus itself. Turn them off with the **Desktop** checkbox in the Notifications panel; the choice is remembered. Verified in the Linux desktop build under Xvfb with a D-Bus session monitor:
- with another window focused, a finished check sent an OS notification (the run recorded before this change showed `Notify("Check passed: sleep 4", "exit 0 · 4.0 s")`; titles now omit the command);
- with Spectra focused, a re-run added to the in-app list and sent nothing.

No notification server was running, so how the notification looks was not checked. Not yet checked on Windows; unpackaged development builds may show it under a generic app name.
