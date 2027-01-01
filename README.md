# Spectra

**Intelligence in motion.** A spatial development environment for AI-assisted software engineering.

Spectra renders a repository as a living spatial environment — files and folders as luminous
**Stars**, their hierarchy as the **Radiant Amber Silk** web — generated procedurally from the
repository's real structure, so every repository has its own geometry. It is being built to let
developers watch, steer, review and debug the work of Claude Code, Codex and themselves.

![Votic rendered by Spectra](docs/media/votic-overview.png)

## Agent Guardian

Managed agents start in an offline-only profile. Linux requires Bubblewrap and prlimit. Other platforms refuse isolated launches. Explicitly monitored CLI turns require separate native consent and run with user permissions. See the [security guide](docs/GUARDIAN.md) before enabling them.

## Status

Core product milestone: desktop shell, security boundaries, real repository indexing,
deterministic 3D layout, stars and silk with semantic zoom and visualization modes, a repository
switcher with worktrees, conflict-safe source editing, Claude Code and Codex runs through their
official CLIs with comets and a unified agent console, diagnostics with spatial navigation, and
Ambient / Workspace / Focus / Compact operating modes.
See [`docs/FEATURE_STATUS.md`](docs/FEATURE_STATUS.md) for exactly what works and how it was verified.

The master brief's work since then (Guardian, Relay and group conversations, Mission Control, Editor
Genesis, Replay, notifications, distribution and automated assurance) and the redesign are in `main`.
[`docs/FINAL_REPORT.md`](docs/FINAL_REPORT.md) summarises what is complete, what is
partial, the evidence for each, and the decisions that are yours.

## Spectra website

The website lets visitors explore a read-only snapshot of selected files from Spectra’s public repository. It includes
the 3D map, keyboard search, and source viewing. Local folders, file editing, and agent execution require the desktop app.

Build and preview the web edition from the repository root.

```sh
npm ci --ignore-scripts
cargo build --locked --manifest-path src-tauri/Cargo.toml -p spectra-core --bin spectra-index
npm run build:website
npm run preview:website
```

Assurance tests both the development bridge and the compiled website. To publish, set the repository’s
**Settings → Pages → Source** to **GitHub Actions**, then run **Publish Spectra website** from `main`. The workflow
tests the build in Chromium and publishes the tested `dist-website/` artifact to GitHub Pages.

## Documentation

* [Final evidence report](docs/FINAL_REPORT.md)
* [Gap matrix](docs/GAP_MATRIX.md)
* [Local verification](docs/LOCAL_VERIFICATION.md)
* [Automated assurance coverage](docs/ASSURANCE_COVERAGE.md)
* [Architecture](docs/ARCHITECTURE.md)
* [Integrations](docs/INTEGRATIONS.md)
* [Security](docs/SECURITY.md)
* [Development](docs/DEVELOPMENT.md)
* [Desktop distribution](docs/DISTRIBUTION.md)
* [Organization policy](docs/ORGANIZATION_POLICY.md)
* [Benchmarks](docs/BENCHMARKS.md)
* [CI/CD coordination](docs/COORDINATION.md)

## Planned subscription-wide agent safety and oversight

**Roadmap only; not a claim of implementation.** Agent safety is a baseline product requirement,
not a paid upgrade. Every subscription tier, including any free tier, Plus, Pro, Teams and
Enterprise, must provide the same fundamental safeguards for supported agent operations.

- Human-authorized assignments with explicit repository, worktree, directory, operation and
  collaboration boundaries; agents cannot expand their own permissions.
- Enforce least privilege through supported sandboxes, filesystem restrictions, credential
  protection, worktree isolation and provider-native approvals. Block unauthorized actions where
  enforceable; clearly disclose monitoring-only capabilities for externally managed agents.
- Require approval for sensitive or out-of-scope actions, including destructive operations,
  remote writes, deployment and access to protected resources.
- Provide delegation, conversation-loop and usage limits, with spending controls where supported;
  never silently incur additional API charges.
- Detect overlapping edits, protect unsaved changes, record decisions and execution evidence,
  and provide pause/cancel/emergency-stop controls for managed sessions. Do not promise that
  cancellation reverses completed actions or stops unmanaged processes.
- Distinguish proposed, agreed, authorized, executed and independently verified actions.
  Provide inspectable authorized communication records and alerts for unexpected activity.
- Treat agent messages as untrusted data; an agent-to-agent request cannot override human policy.

### Individual Plus and Pro experience

Retain contextual conversation text boxes for small numbers of agents, with concise summaries,
expandable authorized transcripts, execution evidence, approvals and local assignment controls.
Use the same six-question summary format described below. Keep routine communication visually
quiet. Plus and Pro may differ in capacity and advanced workflow features, but not in essential
safety, permission enforcement or the ability to inspect and interrupt supported agent activity.
Exact tier limits and pricing remain separate commercial decisions.

## Future endeavor — Spectra Teams and Enterprise

**Planned, not implemented.** Teams will extend the individual Spectra experience with a shared spatial development
environment for engineering teams. Individual capabilities will remain available without
a Teams subscription. This roadmap does not authorize implementation.

### Shared development universe

- Real-time presence for human developers and AI agents across repositories, branches and worktrees.
- Shared spatial repository views, with the existing Stars, Radiant Amber Silk, and orbital comet motion.
- Select a participant to inspect authorized activity, assigned tasks, active files, diagnostics and worktree context.
- Equal-sized live code panels for concurrent file activity, subject to access and sharing permissions.
- Support teams of any practical size; do not hard-code a three-developer limit.

### Participant colors and scalable identity

Start with five visually distinct human colors, not multiple similar shades of the same hue.
The initial palette is not a team-size limit.

| Participant | Planned comet color |
| --- | --- |
| Primary human developer (local viewer) | Pure white `#FFFFFF` |
| Developer 2 | Emerald green `#00C853` |
| Developer 3 | Electric violet `#A855F7` |
| Developer 4 | Hot pink `#FF4081` |
| Developer 5 | Lemon yellow `#F4FF50` |
| Claude Code | Vibrant orange `#FF8C00` |
| Codex | Electric blue `#4C8DFF` (from `#2979FF`, which is under 4.5:1 as text on panels) |
| Automated testing agents | Bright cyan `#00E5FF` |
| Security agents | Silver `#A8B3C2` |

White is reserved for the primary human developer in their own view. Agent colors are reserved
for their respective roles. Red is reserved for errors and crashes, not participant identity.
Keep Radiant Amber Silk and diagnostic severity indicators visually separate from participant
identity; use explicit diagnostic symbols where severity and identity colors could overlap.

#### Future Spectra Participant Identity Engine

- Use perceptual color distances (OKLab) to maximize separation between participant colors.
- Exclude reserved agent and diagnostic colors when assigning additional human colors.
- Evaluate contrast and distinguishability against the actual dark scene, including bloom,
  motion trails and simultaneous comet activity.
- Simulate common color-vision deficiencies and validate accessibility with non-color identifiers.
- Preserve stable participant assignments across sessions, with the local-viewer white convention.
- When distinct colors are exhausted, intentionally reuse human accent colors with stable, distinct
  identifiers and trail patterns rather than assigning increasingly similar shades.
- AI sessions of the same provider may share a provider color, with unique session identifiers
  (for example CL-01 and CL-02). Additional provider colors require accessibility validation.
- Maintain separate human, provider, session and participant identities; color is not the primary key.
- Support teams of any practical size, subject to measured rendering and usability limits.

#### Additional participant identifiers

- Floating initials or short names for individual developers.
- Subtle distinct trail patterns as a secondary identifier.
- Agent symbols to distinguish humans from AI agents.
- Hover details for full participant identity and authorized activity.
- Participant filters to reduce visual clutter in large teams.

Preserve the established orbital movement, comet appearance, pulsating Stars and Radiant Amber
Silk. The five-color palette is the approved starting design, but perceptual separation must
still be validated in the actual 3D renderer; color alone is not sufficient for accessibility.
All of these capabilities are future roadmap items, not implementation instructions.

### Human and AI collaboration across editors

- Support concurrent human developers and multiple independent AI coding sessions, including
  multiple sessions of the same provider. A representative future test scenario is ten human
  developers and five AI agents; this is not a capacity limit or verified benchmark.
- Human developers may use Spectra's native editor or authorized external editor bridges such as
  VS Code and Cursor; evaluate JetBrains and other editors later. Do not require a single IDE.
- Share authorized presence, active file, saved changes, test/debug activity and assignment
  context through explicit collaboration connections. Git history alone cannot establish live
  remote editing activity. Distinguish saved changes from unsaved edits and inferred activity.
- Local Git remains the source of truth for code changes; GitHub is the primary remote
  collaboration integration. Shared workflows may include staging, diffs, commits, branches,
  worktrees, pushes, pull requests, human/AI reviews and CI/CD status, subject to permissions.
- Keep agents available across repository switches and independent assignments; preserve session
  identity, provider approval boundaries and worktree isolation.
- Detect overlapping file or line edits, incompatible interfaces and cross-worktree changes where
  evidence permits. Distinguish potential overlaps from confirmed Git merge conflicts; never
  silently overwrite unsaved edits or automatically merge another participant's work.
- Proposed visual distinction: human comets use a solid luminous core and smooth dissipating
  particle trail; AI comets use a subtle secondary orbital particle and slightly segmented
  particle trail. Validate these treatments for clarity and accessibility before adoption.
  Preserve the existing orbital motion and avoid adding large avatars or permanent trail lines.
- Use a collapsible participant panel showing authorized names, human/AI type, provider,
  session, assignment, repository/worktree and observable activity. Filter by humans, AI,
  provider, individual participant, active status, repository, folder or associated diagnostics.
  Apply adaptive density and label management to keep larger teams readable.

### Individual versus Teams boundary

Native source editing, local Git and GitHub operations, optional external editor integration,
multiple local repositories/worktrees, independent multi-provider AI conversations and local
participant identification belong to the individual experience (Plus and Pro, subject to feature limits). Teams extends these
capabilities with shared remote human presence, authorized collaborative activity, cross-developer
conflict detection, organization-wide agent coordination, shared repository views and team
administration. Do not gate individual multi-agent communication behind Teams.

The future collaboration engine should build on the workspace manager, source control, editor
bridges, agent manager, participant identity and diagnostics systems without duplicating them.
These are roadmap design proposals only; no Teams implementation is authorized.

### Planned team capabilities

- Cross-worktree and cross-developer conflict detection, including overlapping edits, potential
  merge conflicts, incompatible interfaces and conflicting migrations.
- Collaborative diagnostics and debugging: share evidence, assign issues, navigate to the correct
  worktree and source line, edit with permission, request agent review, and verify fixes.
- AI agent coordination: task assignments, dependencies, status, approvals and independent reviews
  through supported integrations.
- Multi-repository organization command center and team notifications.
- Engineering analytics: build and test health, pull request cycle time, regressions, resolution
  time, agent usage and estimated costs where observable. Avoid individual productivity rankings.
- Organization roles, repository-scoped permissions, audit logs, security policies and retention
  controls. Distinguish enforceable controls from monitored external policies.
- Local-first operation with secure, tenant-isolated real-time synchronization. Share activity
  metadata by default; source code, diffs and uncommitted work require explicit authorized sharing.
  Never expose secrets or private model reasoning.

### Teams and Enterprise — intelligent activity orchestration

Extend the shared universe with assignment-based activity clusters derived from real repository,
worktree and task context, not fabricated structural links. Preserve Stars, Radiant Amber Silk
and orbital comets. Provide Personal (default), Team, Project, Enterprise (where authorized)
and Diagnostics perspectives. Prioritize the local developer, assigned agents, selected
participants, errors, approvals and nearby relevant work. Dim or aggregate distant activity,
use stationary presence for idle participants, and reveal individual comets on zoom or selection.
Rendering visibility must never determine whether an authorized agent can continue working.

A representative scenario is six humans and six AI agents (Claude Code, Codex, Gemini CLI,
Cursor, GitHub Copilot CLI and Grok, subject to verified integration support). Group activity
by actual assignments and reveal individual participants progressively. Scale to larger teams
through adaptive rendering budgets, filtering and project/team aggregation; validate performance
and accessibility rather than promising untested capacity.

### Spectra Relay — communication and six-question summaries

Provide a collapsible communication center with Live, Summaries, Approvals, Alerts and History.
Default to concise six-sentence summaries answering exactly these six questions:

| Question | Required content |
| --- | --- |
| Who? | Participants and session identities |
| What? | Discussion, issue or proposed action |
| Why? | Reason and relationship to the authorized assignment |
| Where? | Repository, worktree and affected files |
| How? | Proposed or agreed technical approach |
| What's next? | Next action, unresolved decisions and required approval |

Update summaries on meaningful decisions, scope changes, approvals, failures and completion,
not every message. Link each summary to authorized underlying messages and execution evidence.
Identify missing or uncertain information rather than inventing agreement or results.
Progressively reveal title/status, six-question summary, technical details, full available
conversation, and commands/tool calls/diffs/tests/approval evidence. Support inspect files,
approve, reject, redirect and pause/cancel where authorized and supported.

Routine messages produce no additional moving particles. Use subtle indicators for new or active
conversations, a contextual summary card for selected conversations, brief decision notifications,
persistent approval indicators and security alerts. Save completed summaries to authorized history.
Do not expose private reasoning, secrets or unauthorized source content.

### Spectra Mission Control — team governance

Build on subscription-wide safety rather than duplicating it. Assign each agent an objective,
supervising developer, repository/worktree, allowed directories and operations, collaboration
partners, spending limits and approval policy. Organization policy sets maximum permissions;
agents cannot grant themselves additional authority.

Planned autonomy levels: (1) Observer, read/recommend only; (2) Supervised, propose changes
for approval; (3) Controlled, execute scoped authorized work (recommended default);
(4) Collaborative, coordinate with authorized agents within scope; (5) Delegated, manage
approved multi-agent assignments within policy. No level bypasses mandatory safeguards.

Escalate unresolved disagreements, repeated conversation loops, permission expansion requests,
overlapping edits, out-of-scope actions and unauthorized deployment attempts. Block where
enforceable and notify the responsible supervisor. Record completion summaries and verification.
Provide role-scoped approval queues, shared policy administration, audit logs and retention,
with emergency interruption of supported managed sessions.

### Enterprise command center

Provide authorized organization-wide oversight of connected developers, active agents,
repositories, assignments, files being modified, conversations, pending approvals, unresolved
decisions, conflicts, running tests, completed assignments and security violations.
Selecting a metric focuses the relevant activity or Relay summary and supporting evidence.
Apply tenant isolation, repository permissions and retention rules to summaries and transcripts.
Teams receives shared project/team oversight; Enterprise extends it with organization-wide
policy, cross-team aggregation and governance. Essential agent safeguards remain available
on every tier. All of these additions are future roadmap items, not implementation authorization.

### Commercial model and rollout

Teams is planned as a paid per-human-seat subscription: adding developers increases the subscription
cost. Do not impose an arbitrary three-seat cap. Agent identities are distinct from human seats;
agent usage limits and pricing, seat administration, billing terms and exact prices remain to be
defined. Plus and Pro are individual subscription editions; exact commercial limits remain to be defined.

Proposed rollout: (1) organization accounts, permissions, secure synchronization and shared
presence; (2) conflict detection, collaborative debugging, multi-repository views and notifications;
(3) agent orchestration, analytics and governance; (4) enterprise identity and compliance options.

All capabilities above are future scope, not claims of current availability.

## Quick start

```sh
npm ci
npm run tauri dev          # desktop app
npm run app -- <repo>      # desktop app, opening a repository on launch
```

## Guardian Phase II

See [Controlled Execution](docs/CONTROLLED.md) for the disabled-by-default cloud excerpt review, persistent worktree holds and audit recovery. API reports cannot enter Relay or execute tools. Monitored CLI sessions remain uncontained.

## Supervised coding tasks

See [isolated coding and Windows verification](docs/EXECUTION.md) for opt-in Claude Code and Codex Python tasks. This path returns an unsaved editor diff. It is separate from cloud excerpt review and uncontained Monitored CLI sessions.
