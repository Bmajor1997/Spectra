# Coordination with the CI/CD and assurance workstream

Codex owns Spectra's CI/CD, security and engineering-assurance workflows
(`.github/workflows/**`, branch protection, required checks, scanners).
This branch intentionally adds **no** workflow files, so nothing here can
overwrite or weaken that work.

## Gates this codebase is ready to run

| Gate | Command | Current result |
|---|---|---|
| Rust format | `cargo fmt --all -- --check` | pass |
| Rust lint | `cargo clippy --workspace --all-targets -- -D warnings` | pass |
| Rust tests | `cargo test --workspace` | 33 pass |
| TS typecheck | `pnpm typecheck` | pass |
| TS unit tests | `pnpm test` | 10 pass |
| Frontend build | `pnpm build` | pass |
| E2E smoke | `pnpm e2e` (needs dev server + `spectra-index` built) | 17/17 |

Linux CI needs the webkit2gtk packages listed in `DEVELOPMENT.md` to compile
`src-tauri`; Windows runners need none beyond MSVC.

## Requests to the assurance workstream

* Please include `spectra-core` and `spectra-agents` in dependency and
  licence scanning; they have no unsafe code.
* The e2e smoke test needs Chromium with WebGL (SwiftShader is sufficient).
* If a gate fails on this branch, the expected response is a fix here, not a
  weakened gate.
