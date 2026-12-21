# Feature status matrix

## Guardian status

Native session admission, approval binding, worktree interruption, quarantine, bounded streams, local recovery previews and audit receipts are implemented. Linux offline isolation has a synthetic negative probe. Provider-level autonomy, organization policy, spend limits and complete tree verification are unsupported. See [all fourteen controls](GUARDIAN.md).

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
| Repositories | Switcher: recents, favorites, browse, search, remove, branch/worktree | ✅ | U (library), D |
| Repositories | Per-repository state: camera, mode, selection, expanded folders | ✅ | U, D |
| Indexing | Real repository walk, .gitignore, default exclusions | ✅ | U, I |
| Indexing | Configurable include/exclude rules (core API) | 🟡 | U; no UI yet |
| Indexing | Symlink safety, node cap | ✅ | U |
| Git | Branch, HEAD, worktrees, uncommitted changes, conflicts | ✅ | U, I, E |
| Layout | Deterministic, repository-specific 3D geometry | ✅ | U, E |
| Layout | Incremental layout keeping existing stars fixed | ✅ (API) | U; not yet driven by a watcher |
| Layout | Persistent positions across tree changes (SQLite) | ⬜ | — |
| Visualization | Semantic zoom with hysteresis; Universe / Focus / Full detail; density budget | ✅ | U (`detail.test.ts`), D |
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
| Source | LSP, tabs, commit | ⬜ | — |
| Agents | Claude Code managed runs (`claude -p --output-format stream-json`) | ✅ | U (parser), I (replay of a live stream), D (live run in the app) |
| Agents | Codex managed runs (`codex exec --experimental-json`) | 🧪 | U (parser); **no live Codex run** (CLI help checked separately) |
| Agents | Unified agent console: one conversation per repository, provider and slot, continue / new, stop | ✅ | U, D (Claude Code) |
| Agents | Comets from real file events (Claude orange, Codex blue, human white) | ✅ | U, E, D |
| Agents | Observing sessions Spectra did not start (Claude Code hook relay, Codex app-server) | ⬜ | not implemented; see `INTEGRATIONS.md` |
| Agents | Permission prompts answered from Spectra | ⬜ | runs use each agent's own settings; prompts are shown, not answered |
| Diagnostics | Verification checks (one program, no shell) with problem matchers | ✅ | U (matchers, splitter), D (tsc) |
| Diagnostics | Agent tool failures and git conflicts as problems | ✅ | U |
| Diagnostics | Spatial navigation: star states, folder aggregation, fly-to + line highlight, F8 | ✅ | U, D |
| Diagnostics | Verified resolution on re-run; resolution actions (fix, ask original agent, independent review, re-run) | ✅ | U, D |
| Diagnostics | Debugger (DAP), CI/CD status, security scanners | ⬜ | — |
| Operating modes | Ambient / Workspace / Focus / Compact, state preserved across switches | ✅ | U (`operating.test.ts`), D |
| Operating modes | Compact window + user-controlled always-on-top (native, no new webview permission) | ✅ | U (geometry), D (resize/restore) |
| Accessibility | Reduced motion, glow/size controls, high contrast, accessible navigator, ARIA | ✅ | manual; automated a11y audit pending |
| Filesystem | Watcher, Genesis | ⬜ | — |
| Notifications, replay, GitHub | — | ⬜ | — |
| Teams | See README roadmap | ⬜ | out of scope for this milestone |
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
| 9–11 | Disposable Git repository verified staging, unstaging, stale review rejection, authored commit, branch creation/switch, dirty refusal and sibling worktree creation. No desktop click-through, hunk controls or worktree removal. |
| 12–13 | Live read-only probes for PRs, checks, comments, diff and workflow runs. Rules endpoint returned an empty array. Classic protection unavailable. Remote writes and check-to-source navigation unverified. |
| 14–15 | Launch by validated file path implemented for two editors. No live launch test, extension, selection telemetry, unsaved edit detection in external editors or authenticated editor connection. |
| 16–17 | Recent write overlap heuristic tested. Dirty switches blocked. Existing draft/version checks retained. No desktop race, semantic or cross-worktree attribution proof. |
| 18–20 | Limitations documented. Existing core and frontend tests passed. Full desktop regression unverified. Teams excluded. |

## Individual communication

[Relay and Mission Control](RELAY.md) add supervised one-hop requests, local decision history, six-question summaries, run evidence, completion indicators and a native emergency dispatch lock. Controlled routing and interlock tests cover policy behavior. Authenticated joint sessions, real interruption on Windows and provider-enforced file or spending restrictions remain unverified.

## Guardian Phase II

See [Controlled Execution](CONTROLLED.md) for the disabled-by-default cloud excerpt review, persistent worktree holds and audit recovery. API reports cannot enter Relay or execute tools. Monitored CLI sessions remain uncontained.

## Supervised coding tasks

See [isolated coding and Windows verification](EXECUTION.md) for opt-in Claude Code and Codex Python tasks. This path returns an unsaved editor diff. It is separate from cloud excerpt review and uncontained Monitored CLI sessions.

## Conversation history

Agent console transcripts are kept on this device (desktop only) and shown read-only under "Earlier" after a restart. One file per repository lives in `history/` under the app's local data folder, written atomically and owner-only on Unix. Only lines the console already shows are stored; reasoning items never reach the transcript. Text that looks like a credential is replaced before writing, using the same pattern check as Guardian (it can miss secrets). Limits: 600 lines per conversation, 48 conversations per repository, 4,000 characters per line and 8 MiB per file. The least recently active conversations are dropped to stay within the count and the size. Saves and deletes run one at a time, so a delete is never undone by a save in progress. A file that is not valid JSON is never overwritten: saving stops with a message until the history is deleted. Single unreadable lines are skipped. Saved lines are never sent to an agent, cannot be forwarded through Relay and do not resume a provider session. Saving can be turned off in the console. Lines from while it is off are never written, even after it is turned back on. Deleting a repository's history needs a native confirmation. Relay decision history, Replay and notifications are still not persisted. Windows applies no owner-only file mode here; the folder inherits the user profile's permissions. Verification: U (`history.rs`, `history.test.ts`), D (Linux desktop under Xvfb: save, restart and reload, merge, cancel and confirm delete).

## Replay

**Replay** in the agent console steps through what one conversation recorded: lines saved on this device from earlier launches, then this launch's lines. Play, pause, step and scrub; the recorded gaps between lines are shortened (0.15–1.5 s, then divided by the 1×–8× speed). Steps that name a file point the scene at it (without adding to Back and Forward); a list shows the files named so far. Replay uses the lines recorded when it opened. Replay only re-shows recorded console lines: agents are not re-run, prompts are not re-sent and file contents are not reconstructed, so files are shown as they are now. Verified in the Linux desktop build with a synthetic saved conversation (step, play to the end, file follow). Not yet checked on Windows.
