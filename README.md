# Spectra

**Intelligence in motion.** A spatial development environment for AI-assisted software engineering.

Spectra renders a repository as a living spatial environment — files and folders as luminous
**Stars**, their hierarchy as the **Radiant Amber Silk** web — generated procedurally from the
repository's real structure, so every repository has its own geometry. It is being built to let
developers watch, steer, review and debug the work of Claude Code, Codex and themselves.

![Votic rendered by Spectra](docs/media/votic-overview.png)

## Status

Core product milestone: desktop shell, security boundaries, real repository indexing,
deterministic 3D layout, stars and silk with semantic zoom and visualization modes, a repository
switcher with worktrees, conflict-safe source editing, Claude Code and Codex runs through their
official CLIs with comets and a unified agent console, diagnostics with spatial navigation, and
Ambient / Workspace / Focus / Compact operating modes.
See [`docs/FEATURE_STATUS.md`](docs/FEATURE_STATUS.md) for exactly what works and how it was verified.

## Documentation

* [Architecture](docs/ARCHITECTURE.md)
* [Integrations](docs/INTEGRATIONS.md)
* [Security](docs/SECURITY.md)
* [Development](docs/DEVELOPMENT.md)
* [Benchmarks](docs/BENCHMARKS.md)
* [CI/CD coordination](docs/COORDINATION.md)

## Future endeavor — Spectra Teams

**Planned, not implemented.** Teams will extend Spectra Premium with a shared spatial development
environment for engineering teams. Individual Premium capabilities will remain available without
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
| Codex | Electric blue `#2979FF` |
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
participant identification belong to the individual Premium experience. Teams extends these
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

### Commercial model and rollout

Teams is planned as a paid per-human-seat subscription: adding developers increases the subscription
cost. Do not impose an arbitrary three-seat cap. Agent identities are distinct from human seats;
agent usage limits and pricing, seat administration, billing terms and exact prices remain to be
defined. Premium remains the full individual development experience.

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
