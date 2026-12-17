# Spectra

**Intelligence in motion.** A spatial development environment for AI-assisted software engineering.

Spectra renders a repository as a living spatial environment — files and folders as luminous
**Stars**, their hierarchy as the **Radiant Amber Silk** web — generated procedurally from the
repository's real structure, so every repository has its own geometry. It is being built to let
developers watch, steer, review and debug the work of Claude Code, Codex and themselves.

![Votic rendered by Spectra](docs/media/votic-overview.png)

## Status

Foundation milestone (Phases 1–2): desktop shell, security boundaries, real repository indexing,
deterministic 3D layout, stars, silk, semantic-zoom navigation, search and read-only source review,
plus verified-schema parsers for Claude Code hooks and Codex JSONL events.
See [`docs/FEATURE_STATUS.md`](docs/FEATURE_STATUS.md) for exactly what works and how it was verified.

## Documentation

* [Architecture](docs/ARCHITECTURE.md)
* [Integrations](docs/INTEGRATIONS.md)
* [Security](docs/SECURITY.md)
* [Development](docs/DEVELOPMENT.md)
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

### Participant colors

| Participant | Proposed comet color |
| --- | --- |
| Primary human developer (local viewer) | White `#FFFFFF` |
| Additional human developer 1 | Emerald `#34D399` |
| Additional human developer 2 | Violet `#A78BFA` |
| Additional human developer 3 | Rose `#F472B6` |
| Additional human developer 4 | Lime `#A3E635` |
| Additional human developer 5 | Fuchsia `#E879F9` |
| Additional human developer 6 | Teal `#2DD4BF` |
| Additional human developer 7 | Lavender `#C4B5FD` |
| Claude Code | Orange `#F97316` |
| Codex | Blue `#3B82F6` |
| Automated testing agents | Cyan `#22D3EE` |
| Security agents | Proposed silver `#A8B3C2` |

White is always reserved for the primary human developer in their own view. Other human identities
should have stable assignments, with a scalable palette and distinct labels or markers when colors
alone are insufficient. Reserve Claude orange, Codex blue and other agent-role colors; do not assign
them to additional humans. Keep the amber web and diagnostic severity indicators separate from
participant identity. Use accessible contrast and non-color identifiers.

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
