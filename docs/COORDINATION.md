# Coordination with the CI/CD and assurance workstream

Codex owns Spectra's CI/CD, security and engineering-assurance workflows
(`.github/workflows/**`, `assurance/`, rulesets). This codebase is shaped to
satisfy those gates as written rather than changing them:

* The Cargo workspace root is `src-tauri/`, with `default-members` covering
  the shell, `spectra-core` and `spectra-agents`, so the native job's plain
  `cargo clippy/test --locked` in `src-tauri` checks every crate, and
  `cargo audit` finds `src-tauri/Cargo.lock`.
* `src-tauri/icons/icon.ico` exists because `tauri-build` needs it on the
  Windows runner.
* The root `package.json` provides `lint`, `typecheck`, `test:ci`,
  `deadcode` (knip) and `build`, with an npm lockfile for `npm ci`.

## One workflow change, for review

`cargo-audit 0.21.2` (as pinned) cannot parse the current RustSec advisory
database: it fails on CVSS 4.0 entries (e.g. RUSTSEC-2026-0207) before
scanning anything, so the gate fails for every Rust change. The pin is
bumped to `0.23.0`, which loads all advisories and reports no
vulnerabilities for this lockfile. Nothing else in the workflows changed.

## Dependency note

`monaco-editor@0.58.0` pins `dompurify@3.4.17` (GHSA-qm7q-q8h9-jg8q,
GHSA-hrxw-jjj6-2g2j, high). `package.json` overrides it to the patched
`^3.5.1`; `npm audit` reports 0 vulnerabilities. Remove the override once
Monaco ships the fix.

## Regression coverage

The frontend job builds `spectra-index`, requires the Rust-to-TypeScript
contract test, and runs the Playwright development-bridge smoke test. See
[testing requirements](TESTING-REQUIREMENTS.md) for remaining native, live
provider, and future-feature scenarios.
