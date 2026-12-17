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

## Quick start

```sh
npm ci
npm run tauri dev          # desktop app
npm run app -- <repo>      # desktop app, opening a repository on launch
```
