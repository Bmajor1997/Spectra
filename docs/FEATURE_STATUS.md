# Feature status matrix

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
| Source | Diff of unsaved changes; up to three equal-width panels side by side | ✅ | U (store), D |
| Source | LSP, tabs, commit | ⬜ | — |
| Agents | Claude Code managed runs (`claude -p --output-format stream-json`) | ✅ | U (parser), I (replay of a live stream), D (live run in the app) |
| Agents | Codex managed runs (`codex exec --experimental-json`) | 🧪 | U (parser); **no live Codex run** (CLI not installed here) |
| Agents | Unified agent console: one conversation per repository, continue / new, stop | ✅ | U, D (Claude Code) |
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
