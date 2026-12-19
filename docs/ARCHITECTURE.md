# Spectra architecture

## Agent Guardian

The existing Runs interlock owns spectra-core Guardian policy. The shell creates non-serializable permits, binds launch evidence to child pipes and revalidates under the interlock before spawning. Mission Control requests policy transitions through native dialogs. [Boundary matrix](GUARDIAN.md).

Spectra is a local-first desktop application: a Rust core behind a Tauri 2 shell,
with a React/TypeScript frontend that renders a genuine 3D scene with
Three.js / React Three Fiber and custom GLSL.

```
┌───────────────────────────── Webview (untrusted-content renderer) ─────────────────────────────┐
│ React UI (src/ui)        Spatial renderer (src/render)        Scene logic (src/scene, pure TS) │
│  TopBar · RepoSwitcher    Stars (instanced spheres + halos)     SceneModel · semantic zoom      │
│  Inspector · SourcePanel  Radiant Amber Silk (ribbon shader)    detail · activity · labels       │
│  AgentConsole · Problems  Comets (points shader)                 search · history · silk geometry │
│  Operating modes · Status CameraRig · LabelProjector             stores: spectra · agents · diag  │
│                                   ▲ bridge (src/bridge): Tauri IPC, or dev-only HTTP bridge     │
└───────────────────────────────────┼─────────────────────────────────────────────────────────────┘
                                    │ commands: repositories & library · worktrees · source read/write ·
                                    │           agent runs · checks · compact window   events: agent-*, check-ended
┌───────────────────────────────────┼──────────── Tauri shell (src-tauri) ─────────────────────────┐
│ Registry of user-authorised roots (opaque repoId) · library · agents.rs · checks.rs · geometry  │
└───────────────────────────────────┼─────────────────────────────────────────────────────────────┘
┌──────────────────── spectra-core (src-tauri/crates) ───────┐ ┌── spectra-agents ─────────────┐
│ id       stable 64-bit node identity from relative path        │ │ event    normalised AgentEvent │
│ rules    default + user include/exclude, .gitignore            │ │          + Provenance          │
│ index    bounded, symlink-safe repository walk                 │ │ claude   hook payload parser   │
│ layout   deterministic hierarchical 3D layout + relaxation     │ │ codex    exec JSONL parser     │
│ git      branch/HEAD/worktrees/status (hardened subprocess)    │ │ session  Completion-Signal     │
│ security path normalisation + boundary enforcement             │ │          state machine         │
│ source   bounded reads; version-checked atomic writes          │ │ claude_stream  stream-json     │
│ diagnostics  problem matchers for tool output                  │ └────────────────────────────────┘
│ scene    serialisable Scene (schema 1)  · bin: spectra-index   │
└────────────────────────────────────────────────────────────────┘
```

## Subsystem map (requirement §4)

| # | Subsystem | Location | State |
|---|-----------|----------|-------|
| 1 | Desktop shell | `src-tauri` | Implemented (Linux-verified build; Windows packaging config present) |
| 2 | Spatial rendering engine | `src/render` | Implemented: stars, halos, silk, camera, labels |
| 3 | Repository discovery & indexing | `spectra-core::index`, `rules` | Implemented |
| 4 | Procedural layout engine | `spectra-core::layout` | Implemented (full + incremental API) |
| 5 | Filesystem event engine | — | Not started (source panels poll the open file) |
| 6 | Git & worktrees | `spectra-core::git` | Read-only state implemented; operations Phase 6 |
| 7 | Claude Code adapter | `spectra-agents::claude_stream`, `agents.rs` | Managed runs (verified live); hook relay for outside sessions not started |
| 8 | Codex adapter | `spectra-agents::codex`, `agents.rs` | Managed runs (unit-tested; not run live) |
| 9 | Agent communication | `src/agents/conversation.ts`, `src/state/agents.ts`, `AgentConsole.tsx` | Unified per-repository conversation, continue/new/stop |
| 10 | Agent notifications | — | Phase 7 |
| 11 | Source editor | `src/ui/SourcePanel.tsx`, `spectra-core::source` | Review / edit / diff, conflict-safe saves, side-by-side panels |
| 12 | Diagnostics & debugging | `checks.rs`, `spectra-core::diagnostics`, `src/state/diagnostics.ts`, `Problems.tsx` | Checks, problem matchers, spatial navigation; no debugger |
| 13 | Recording & replay | — | Phase 9 |
| 14 | Local persistence | localStorage (prefs, camera, per-repo view, check commands); `repositories.json`, `window.json` | SQLite not started |
| 15 | Security & authorisation | registry, `security`, CSP, capabilities | Implemented for current surface |
| 16 | Workspace & panels | `src/App.tsx`, `src/ui/layout.ts`, `operating.ts` | Resizable panels; Ambient / Workspace / Focus / Compact |
| 17 | Performance monitoring | status bar FPS, index/layout timings, `npm run bench` | Basic + scale benchmark |

## Key decisions

**Layout lives in Rust, not the browser.** It must be deterministic, stable
across sessions and testable without a GPU; Rust gives us that plus speed
(20k files: ~65 ms index, ~450 ms layout on 4 vCPUs). The frontend receives
final positions.

**Identity is path-derived and hash-stable.** `NodeId = splitmix64(fnv1a64(relpath))`.
We deliberately avoid `std::hash::DefaultHasher` (not stable across Rust
releases). Child direction and distance derive from the *child's own id*,
not its sibling index, so adding a file does not reshuffle its siblings
(`sibling_insertion_keeps_full_layout_local` test). Renames will be handled
by the event engine re-keying a node while keeping its position.

**Geometry reflects the real tree.** Directory offset grows with
`ln(1 + subtree size)` and attenuates with depth; file clouds widen with
sibling count; ~9 % of children take long-range offsets for the mix of tight
clusters and wide separations. Bounded relaxation (spatial hash grid) removes
collisions while a spring keeps hierarchy. Incremental mode holds known nodes
fixed (`existing_nodes_do_not_move_when_files_are_added`).

**One draw call per layer.** Stars and halos are `InstancedMesh`es; all silk
filaments are merged into one ribbon buffer expanded in the vertex shader.
Per-node reveal/heat live in a float `DataTexture` so semantic-zoom
transitions and future agent illumination are GPU-side. Hidden stars are
culled in the vertex shader. Sphere tessellation drops with repository size.

**Brightness, never size.** Star pulsation modulates luminance only; the
geometric radius is constant (a minimum on-screen size keeps distant stars
legible). Silk luminosity varies in stationary patches with independent
3–6 s periods; phase never depends on `t − time`, so nothing travels.

**Restrained glow without post-processing.** Instead of a full-screen bloom
pass we render per-star additive halos and a layered filament profile. This
is cheaper, controllable per element (selective by construction), and keeps
bloom "extremely restrained". A selective bloom pass can be added later if
visual testing calls for it.

**Labels are one DOM overlay.** A projector inside the canvas writes label
transforms imperatively each frame with greedy collision avoidance in
priority order. (drei `<Html>` created a React root per label, which raced
under React 19 — found by the e2e suite.)

**Bridge abstraction.** The UI talks to `SpectraBridge`. In the desktop app
that is Tauri IPC. In `vite dev` only, a middleware bridge invokes the same
Rust binary (`spectra-index`) for allow-listed repositories so the UI can be
developed and end-to-end tested in a normal browser against real data. It is
excluded from production builds (`apply: 'serve'`), and production without
Tauri renders an "unavailable" bridge.

**Operating modes hide, never unmount.** A mode only decides which
surfaces show; source editors, the agent console and the problems panel stay
mounted, so a switch cannot drop an unsaved edit or end a session.

**Diagnostics rest on evidence.** Problems come from checks the user ran,
tool failures an agent reported in its own stream, or git conflicts —
never from who touched a file last. A problem's star shows its severity;
folders show the worst problem below them; a re-run that no longer reports
it marks a verified resolution.

## Agent integration model

Adapters convert documented event surfaces into `AgentEvent { agent,
session_id, provenance, kind }`:

* `Provenance::Verified` — from the agent's own interface.
* `Provenance::FilesystemObserved` — from Spectra's watcher (Phase 3).
* `Provenance::Inferred` — Spectra-derived (e.g. comet interpolation); never shown as fact.

`SessionTracker` changes state only on explicit events: filesystem silence
never implies completion, and `TurnComplete` is distinct from task completion.
See `INTEGRATIONS.md`.

## Guardian Phase II

See [Controlled Execution](CONTROLLED.md) for the disabled-by-default cloud excerpt review, persistent worktree holds and audit recovery. API reports cannot enter Relay or execute tools. Monitored CLI sessions remain uncontained.

## Supervised coding tasks

See [isolated coding and Windows verification](EXECUTION.md) for opt-in Claude Code and Codex Python tasks. This path returns an unsaved editor diff. It is separate from cloud excerpt review and uncontained Monitored CLI sessions.
