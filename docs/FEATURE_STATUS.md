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
| Layout | Incremental layout keeping existing stars fixed | ✅ | U (`scene.rs` rescan test), D (watcher rescans) |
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
| Filesystem | Watcher: external changes rescan the open repository; stars, camera, history and activity stay; neutral touch on changed stars | ✅ | U (path filter, coalescing), D (Linux: create, edit, commit, delete) |
| Filesystem | Genesis | ⬜ | — |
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

## File watcher

The desktop app watches the open repository with the operating system's file notifications (`notify` crate). Changes are grouped after 400 ms of quiet (at most every 2 s during a continuous burst) and trigger one rescan, never more than one at a time. Existing stars keep their positions; new files and folders are placed around them. The camera, navigation history and current activity carry over. Changed stars get a neutral touch: the watcher cannot tell who changed a file, so it never shows an agent or a person as the author, and it keeps the colour an agent or person was given for the same change within the previous 5 seconds. Dependency and build folders, files the index leaves out through `.gitignore`, `.ignore`, `.git/info/exclude` or global excludes, and Git internals other than HEAD, the index and refs are ignored (a file merely named like a build folder, such as `build`, still counts, and so does a tracked file covered by an ignore rule, since its edits change Git status; a `!` rule in `.git/info/exclude` wins over the global excludes, as for the index). Editing `.git/info/exclude` re-reads the rules and rescans. In a linked worktree, its Git directory and the shared one outside the working tree are watched too, and a folder opened inside a repository watches that repository's Git directory, so staging, commits and branch switches made elsewhere show up. When a folder is moved, replaced or removed, the ignore rules cached for it are read again. A rescan result is dropped and retried if another load finished meanwhile (for example after a Git action), so an older scene never replaces a newer one. A rescan that fails is retried quietly (no error banner); changes that arrive while another load runs wait for it instead of being dropped. Watch and stop requests reach the desktop shell in the order they were made. Once watching starts, one catch-up rescan picks up changes made while the repository was being indexed. When the system refuses to watch a folder, the status bar says "changes not watched". Limits: very large repositories rescan in full on each burst; watching on Windows and macOS is only covered by CI builds, not a live test.

## Editor Genesis

**Genesis** in the status bar opens a live feed of files and folders created, edited and removed in the open repository, built from the desktop file watcher's rescans. Contents of a new or removed folder are listed with it. The text of each new or edited file is captured when the change is seen (up to 200 KB a file, about 6 MB in all, newest kept, in memory for this launch), so earlier versions can be inspected and an edit is shown as a line diff against the previous captured version; the first edit of a file seen in a launch has no earlier version. **Pause** freezes the feed while new changes are still recorded; inspecting an earlier change pauses it too; **Return to Live** follows the newest again. **Open** selects the file and opens it in the existing editor. A change is credited to an agent only when that agent's own console reported writing, editing, creating or deleting the same path in the 15 seconds before the change was seen (a read, or a report made after it, does not count); otherwise it is shown as not attributed. Renames appear as a removal plus a creation. Each capture is compared with the scene Genesis last recorded, so files a Git action in Spectra brought in or removed (which refreshes the scene before the watcher reports) still appear as created or removed. When a burst is too large for the watcher to name every path (over 64), every new and removed file is still found by comparing the scenes, and the feed says how many changed paths were not named, since edits among them cannot be listed. A failed rescan records nothing, and captures are added in the order the rescans were seen. Verified in the Linux desktop build with external edits (create, edit with diff, new nested folders, delete, pause and return to live). Agent attribution was not exercised live (no authenticated agent CLIs here). Not yet checked on Windows.

The desktop app watches the open repository with the operating system's file notifications (`notify` crate). Changes are grouped after 400 ms of quiet (at most every 2 s during a continuous burst) and trigger one rescan, never more than one at a time. Existing stars keep their positions; new files and folders are placed around them. The camera, navigation history and current activity carry over. Changed stars get a neutral touch: the watcher cannot tell who changed a file, so it never shows an agent or a person as the author, and it keeps the colour an agent or person was given for the same change within the previous 5 seconds. Dependency and build folders, files the index leaves out through `.gitignore`, `.ignore`, `.git/info/exclude` or global excludes, and Git internals other than HEAD, the index and refs are ignored (a file merely named like a build folder, such as `build`, still counts, and so does a tracked file covered by an ignore rule, since its edits change Git status; a `!` rule in `.git/info/exclude` wins over the global excludes, as for the index). Editing `.git/info/exclude` re-reads the rules and rescans. In a linked worktree, its Git directory and the shared one outside the working tree are watched too, and a folder opened inside a repository watches that repository's Git directory, so staging, commits and branch switches made elsewhere show up. When a folder is moved, replaced or removed, the ignore rules cached for it are read again. A rescan result is dropped and retried if another load finished meanwhile (for example after a Git action), so an older scene never replaces a newer one. A rescan that fails is retried quietly (no error banner); changes that arrive while another load runs wait for it instead of being dropped. Watch and stop requests reach the desktop shell in the order they were made. When the system refuses to watch a folder, the status bar says "changes not watched". Limits: very large repositories rescan in full on each burst; watching on Windows and macOS is only covered by CI builds, not a live test.

## Notifications

The status bar shows **Notifications** once an agent run or a check finishes during this launch. Each notice comes from a real run or check event (finished, failed, stopped or timed out, with exit code and duration for checks); nothing is synthesized. **Show** opens the matching agent session or the Problems panel (from Ambient or Compact it first switches to the Workspace layout, where they are visible). Notices are kept for this launch (at most 100) and are not written to disk. Verified in the Linux desktop build with a check run; not yet checked on Windows.

**Desktop notifications.** While the Spectra window is not focused, each notice is also shown as an operating-system notification, through the Tauri notification plugin. Each one shows only the outcome: for checks, "Check passed" or "Check failed" with the exit code and duration; for agents, who finished or failed. Check commands and agent exit reports stay in the app, because the operating system may keep its own notification history. Notifications are at least two seconds apart. One that arrives sooner is held and shown when the gap ends, and several held notices become one summary, so none is lost. The in-app list always keeps every notice. The webview gets no notification permission. It asks a Spectra command, and the desktop shell checks focus itself. Turn them off with the **Desktop** checkbox in the Notifications panel; the choice is remembered. Verified in the Linux desktop build under Xvfb with a D-Bus session monitor:
- with another window focused, a finished check sent an OS notification (the run recorded before this change showed `Notify("Check passed: sleep 4", "exit 0 · 4.0 s")`; titles now omit the command);
- with Spectra focused, a re-run added to the in-app list and sent nothing.

No notification server was running, so how the notification looks was not checked. Not yet checked on Windows; unpackaged development builds may show it under a generic app name.
