# Feature status matrix

Legend: ✅ implemented & tested · 🟡 partial · 🧪 implemented, not yet verified live · ⬜ not started.
"Tested" names the kind of verification: **U** unit, **I** integration
(real filesystem/git/Rust binary), **E** end-to-end (Chromium + real
repositories via dev bridge), **M** manual visual review of screenshots.

| Area | Feature | Status | Verification |
|---|---|---|---|
| Shell | Tauri 2 app, strict CSP, least-privilege capabilities | ✅ | builds + tests on Linux; Windows build not yet run |
| Shell | Native repository picker, CLI initial repository | 🟡 | compiled; picker not exercised headlessly |
| Indexing | Real repository walk, .gitignore, default exclusions | ✅ | U, I |
| Indexing | Configurable include/exclude rules (core API) | 🟡 | U; no UI yet |
| Indexing | Symlink safety, node cap | ✅ | U |
| Git | Branch, HEAD, worktrees, uncommitted changes | ✅ | U, I, E |
| Layout | Deterministic, repository-specific 3D geometry | ✅ | U, E (4 real repos distinct) |
| Layout | Size-dependent extent, collision avoidance | ✅ | U |
| Layout | Incremental layout keeping existing stars fixed | ✅ (API) | U; not yet driven by watcher |
| Layout | Persistent positions across tree changes (SQLite) | ⬜ | Phase 9 |
| Stars | Spherical, brightness-only pulsation, hierarchy, halos | ✅ | E, M |
| Stars | Enlarged invisible pick targets, hover/selection | ✅ | E |
| Stars | Amber activity illumination | 🟡 | shader path present; needs agent events |
| Silk | Curved filaments, fine core, layered glow, stationary luminosity, depth falloff, hierarchy width | ✅ | U (geometry), E, M |
| Navigation | Orbit/pan/dolly, eased fly-to, overview | ✅ | E |
| Navigation | Semantic zoom (folder reveals children) | ✅ | U, E |
| Navigation | Breadcrumbs, back/forward, search + fly-to, keyboard | ✅ | U, E |
| Navigation | Per-repository persistent camera | ✅ | manual |
| Navigation | Agent following | ⬜ | Phase 4/5 |
| Source | Monaco Review (read-only), local bundling, language workers | ✅ | E |
| Source | Editing, tabs, diff, LSP, save/commit | ⬜ | Phase 6 |
| Accessibility | Reduced motion, glow/size controls, high contrast, accessible navigator tree, ARIA search | ✅ | manual; automated a11y audit pending |
| Agents | Claude Code hook parser | 🧪 | U |
| Agents | Codex JSONL parser | 🧪 | U |
| Agents | Session state machine (Completion Signals core) | 🧪 | U |
| Agents | Live transport, comets, Agent Console | ⬜ | Phases 4, 7 |
| Filesystem | Watcher, Genesis | ⬜ | Phase 3 |
| Notifications, diagnostics, debugger, replay, GitHub | — | ⬜ | Phases 6–9 |
| Performance | FPS meter, index/layout timings | ✅ | E (software GL only) |

Nothing listed as ⬜ is presented as functional in the UI: "Ask Claude Code" /
"Ask Codex" buttons are visibly disabled with an explanatory tooltip.
