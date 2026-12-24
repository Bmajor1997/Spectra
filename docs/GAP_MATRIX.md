# Master brief gap matrix

Written on 2026-12-20 against `main` at 426e712 plus the Observatory shell branch.
It classifies every phase of the master implementation brief using what the code
and tests show today. It is a planning record, not a claim that anything below
"implemented" works.

Legend: **Verified**: implemented and tested (the kind of test is named) ·
**Unverified**: implemented, not yet exercised where it matters (for example on
Windows) · **Partial**: some of the requirement exists · **Missing**: not built ·
**Unsupported**: cannot be built honestly with today's provider or OS interfaces.

## Environment readiness

This work ran in a **remote Linux cloud container**, not on the owner's Windows PC.

| Item | State here | Consequence |
|---|---|---|
| OS | Linux (4 CPUs, 15 GB RAM) | Desktop runs are Linux under Xvfb with software GL |
| Node / npm | node 22 | Frontend gates run here |
| Rust | cargo 1.97 | Native build, clippy (also for `x86_64-pc-windows-msvc`), tests |
| Docker | Engine binary present | Controlled tasks can be exercised on Linux only |
| Claude Code CLI | Installed; no authenticated run attempted | No live agent run in this session |
| Codex CLI | Not installed | No live Codex run |
| Windows, WebView2, Visual Studio Build Tools, WSL, Docker Desktop | Not available | Cannot be verified here; CI's `windows-latest` job builds, packages and launch-smokes the app |

## Phases

| Phase | Requirement | State | Evidence or gap |
|---|---|---|---|
| A | Discovery, environment check, gap matrix | Verified | This document |
| B | Guardian C1–C7, H1–H7 | Partial | Per-control status and residual risk in [GUARDIAN.md](GUARDIAN.md). C2 containment is Linux offline only; monitored CLI sessions are unsandboxed; no network broker, spend limit or OS sandbox on Windows or macOS |
| B | Guardian redesign addendum (§1–§16) | Partial | Per-section status, tests, verification and remaining work in [GUARDIAN_REPORT.md](GUARDIAN_REPORT.md). Group conversations: [GROUP_CONVERSATIONS.md](GROUP_CONVERSATIONS.md); security notices were added in #38 |
| B | Emergency stop | Verified | Native pause epochs; tests in `proc.rs` / `interlock.rs`. Descendant death not asserted |
| C | Relay, one-hop handoffs, six-question summaries | Verified (unit, integration) | [RELAY.md](RELAY.md). Two live authenticated CLIs together not verified |
| C | Assignment Board (§19), autonomy levels and assignment-scoped communication (§14, §25) | Verified (unit, desktop on Linux) | [ASSIGNMENTS.md](ASSIGNMENTS.md). Observer, Controlled, Supervised, Collaborative; Delegated shown but not offered. Scope is observed, not enforced, for monitored CLIs; Observer's read-only stop acts on reported writes; resource usage is in Mission Control ([RESOURCE_USAGE.md](RESOURCE_USAGE.md)) |
| C | Persistent communication history | Verified (unit, desktop on Linux) | Folded in from #15, #21 and #24: console transcripts and Relay decisions are saved per repository (owner-only files) and shown read-only under "Earlier" after a restart; the console's Replay steps through them. See FEATURE_STATUS.md, "Conversation history" |
| D | Observatory palette, tokens, typography, spacing, motion | Verified (desktop screenshots, browser smoke) | `src/styles.css` `:root` tokens, `src/theme.ts` |
| D | Orbital emblem in the app | Verified (desktop screenshots) | `src/ui/Emblem.tsx`, sidebar and welcome |
| D | Orbital emblem as packaged app icon | Verified (in `main`, packaged in CI) | `src-tauri/icons/emblem.svg` is the source of `icon.png` and `icon.ico` (every Windows size from 16 to 256 px); regeneration steps in DEVELOPMENT.md, "App icon" |
| D | Persistent collapsible sidebar with groups, repository, runtime, Guardian status, emergency stop | Verified (unit, desktop screenshots) | `src/ui/Sidebar.tsx`, `src/state/shell.ts` |
| D | Overview, Mission Control, Guardian, Source Control, Communication workspaces | Verified (desktop screenshots) | `src/ui/Workspaces.tsx`. All data comes from observed state |
| D | Navigation never stops or restarts agents | Verified (code path) | Pages overlay the stage; the scene, console and runs stay mounted |
| E | Live Explorer (spatial view, comets) | Verified | Existing; browser smoke 17/17 |
| E | Filesystem watcher | Verified (unit, Linux desktop) | Folded in from #16: the open repository is watched through the OS (`notify`) and rescanned after 400 ms of quiet; Editor Genesis walks it when the OS reports a change, every 15 s as a safety net, and every 1.5 s for repositories not watched. Source panels still poll their open files. Windows and macOS backends not run by hand. [GENESIS.md](GENESIS.md) |
| E | Editor Genesis | Verified (unit, Linux desktop) | [GENESIS.md](GENESIS.md). History and versions are saved across launches within limits, with a confirmed clear; attribution is inferred from reported writes |
| F | Source Control (stage, commit, branch, worktree, GitHub status) | Partial | [INTEROP.md](INTEROP.md), [REMOTE_WRITES.md](REMOTE_WRITES.md). Push, fetch and pull verified against a controlled remote; push, create-pr and reviewer are checked with the remote or GitHub after they run. Push and create-pr run on GitHub against a disposable private repository and verified; reviewer reached GitHub and its refusal was reported (a successful request needs a second account). Hunk staging (#22) and worktree removal (#23) are folded into the stack and checked on the Linux desktop |
| F | Diagnostics (checks, problem matchers, agent failures) | Verified | FEATURE_STATUS.md |
| F | CI failures linked to source (§28): GitHub check runs for HEAD | Verified on Linux against real Spectra CI; GitHub Actions logs only, other CI services by annotation | CI_FAILURES.md |
| F | Security scanner results (§28): SARIF and npm audit reports as located findings | Verified on Linux (npm audit, SARIF file); Semgrep/Trivy/Gitleaks themselves not run | SECURITY_SCANNERS.md |
| F | LSP, debugger | Language servers on PATH; Python (debugpy), GDB, LLDB, Go (Delve) and JavaScript (js-debug) debuggers | — |
| G | Replay and timeline | Superseded | See the §29 and §30 rows below |
| G | Notification center (§31) | Verified (unit, desktop on Linux) | [NOTIFICATIONS.md](NOTIFICATIONS.md). Every §31 category from a real event, except GitHub activity (not available, stated). Unread, filters, grouping, navigation, per-category preferences, critical security in every layout. The latest 100 notices are kept on this device, owner-only and redacted, with a confirmed Clear |
| G | Group conversations (§13, §17, Guardian §6) | Verified (unit, desktop on Linux with stub CLIs) | [GROUP_CONVERSATIONS.md](GROUP_CONVERSATIONS.md). The developer and two to four agents take turns; one approval per developer message; each agent hears everything since its last turn; an agent can choose the next speaker or hand the floor back; per-agent turns; the developer can add a message mid-group after Guardian's approval; screened, held, stopped and continued. Not tried with signed-in CLIs, on Windows or macOS |
| G | Mission Control resource usage (§18, Guardian H2) | Verified (unit, desktop on Linux with a stub CLI) | [RESOURCE_USAGE.md](RESOURCE_USAGE.md). Per run: time, CPU, memory and processes measured from /proc (Linux) or a per-run job (Windows, not run there), output bytes, and tokens and cost as reported by the CLI. Optional per-run memory ceiling, enforced every 2 s by stopping and quarantining. Not measured on macOS; no disk, network or spending limit |
| G | Accessibility and usability audit (§38, Guardian §13) | Verified (browser axe, desktop on Linux) | [ACCESSIBILITY_AUDIT.md](ACCESSIBILITY_AUDIT.md). 0 axe violations on 22 page states, visible focus on 79 stops, no page scroll from 1024×640 to 3840×2160, high contrast across the interface. Screen readers, Windows, macOS and real GPUs not checked |
| G | Detached panels and multi-monitor support (§34) | Verified (unit, desktop on Linux with two virtual monitors) | [DETACHED_PANELS.md](DETACHED_PANELS.md). The Activity Timeline and Guardian's live security activity open in their own read-only windows; Spectra's windows move between displays and reopen where they were |
| G | Context menus, contextual agent actions, keyboard shortcuts (§34) | Verified (unit, desktop on Linux) | [SHORTCUTS_AND_MENUS.md](SHORTCUTS_AND_MENUS.md). Menus on stars, Navigator, Problems and editor selections; actions only draft prompts; shortcut list generated from the handler's table |
| G | Saved workspace layouts and dockable panels (§34) | Verified (unit, desktop on Linux) | [LAYOUTS.md](LAYOUTS.md). Inspector left/right; console and Problems float or dock left, right or bottom with resizable docks; named layouts. Drag-to-dock not done |
| G | System tray, background status, close and minimize behavior (§34) | Verified (unit, desktop on Linux with a stand-in tray host) | [BACKGROUND.md](BACKGROUND.md). Defaults unchanged; tray choices only where a tray host exists. Minimize to tray, real panels, Windows and macOS not exercised |
| G | Command palette and global search (§34) | Verified (unit, desktop on Linux) | [COMMAND_PALETTE.md](COMMAND_PALETTE.md). The palette from #17 plus workspace commands, Return to Live and search across files, agents, conversations, assignments and incidents. Tray and close/minimize: [BACKGROUND.md](BACKGROUND.md). Layouts and docking: [LAYOUTS.md](LAYOUTS.md). Menus and shortcuts: [SHORTCUTS_AND_MENUS.md](SHORTCUTS_AND_MENUS.md). Detached windows and multi-monitor: [DETACHED_PANELS.md](DETACHED_PANELS.md) |
| G | Guided onboarding (§33) | Verified (unit, browser, desktop on Linux) | [ONBOARDING.md](ONBOARDING.md). Seven steps from real state, resumable, one agent enough, isolation against monitoring explained, accessible dialog. Screen readers, Windows and macOS not checked |
| G | Replay workspace (§30) | Verified (unit, desktop on Linux) | [REPLAY.md](REPLAY.md). Playback over the timeline with seek, speed, significant-event jumps, agent filter, file, run, check, incident and assignment inspection, marks in space and Return to Live. Past contents and positions are not reconstructed; gaps and gone files not exercised on the desktop |
| G | Unified activity timeline (§29) | Verified (unit, desktop on Linux) | [TIMELINE.md](TIMELINE.md). Persistent per repository; observed, reported and verified entries; search and filters. saves, HEAD changes and deletion not exercised on the desktop |
| G | Agent connection center (§32) | Verified (unit, desktop on Linux) | [INTEGRATIONS.md](INTEGRATIONS.md#agent-connections). Installation, version from the install layout, runtime, active runs, execution profile and isolation per CLI, with guidance for what is missing. Sign-in is not checked (credentials are not read); version is "not determined" for installs without a readable layout; Windows and macOS not run |
| G | Developer interoperability (§27): observing Claude Code and Codex sessions started outside Spectra | Verified (unit, desktop on Linux with live Claude Code 2.1.355); Codex with schema-shaped payloads only | [EXTERNAL_SESSIONS.md](EXTERNAL_SESSIONS.md). Observation only: Guardian does not control these sessions. Editor selection and workspace sync need an IDE extension and are not implemented |
| H | CI/CD and automated assurance (§40) | Verified (CI configuration, local runs) | [ASSURANCE_COVERAGE.md](ASSURANCE_COVERAGE.md) maps each §40 area to named tests, their kind and job; Assurance checks that every named test exists. Added: an axe accessibility gate on the browser build, a macOS launch check, tests for the Editor Genesis watcher thread. Not in CI: driving the packaged app's windows, real providers |
| H | Entitlements, billing | Missing | Must not be activated without approval |
| H | Teams / Enterprise (§36) | Partial | Local foundation only: an administrator policy file that can only tighten Guardian and locks when unusable, and the developer identity shown in the Security Center ([ORGANIZATION_POLICY.md](ORGANIZATION_POLICY.md)). Shared workspaces, roles, organization audit and seats need a service and approval |
| H | Packaging and distribution (§37) | Partial | [DISTRIBUTION.md](DISTRIBUTION.md). Install, upgrade and uninstall checked in CI for the Windows MSI and NSIS and the Linux .deb (Linux also verified locally); draft-release workflow with checksums and provenance attestations (not run); not signed (certificates need purchase approval); auto-update built (signature and signed-version checks verified against a local server; owner creates the release key) |
| H | Website (§37) | Partial | Static page in `website/` (purpose, agents, features, Guardian capabilities and limits, platforms, plans, download); not deployed: hosting and domain need approval |
| I | Verification and report | Partial | [FINAL_REPORT.md](FINAL_REPORT.md) (§43). Merged. The independent review by Codex (§42) has not run on the last pull requests: its limit was reached |

## Order of work

1. Observatory shell (this branch).
2. Persistent local history (Communication, Relay decisions), which Replay and Notifications need.
3. Filesystem watcher feeding the existing incremental layout.
4. Command palette and onboarding.
5. Guardian gaps that can be enforced locally; anything else stays labelled "not enforced".

Entitlements, billing, signing, website and Teams wait for the owner's decisions.
