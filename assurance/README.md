# Assurance bootstrap

Require **Required assurance** and **Review readiness** on main through repository rulesets. Do not bypass either. The trusted review workflow runs from the default branch; initial installation requires independent review before merge and administrator setup. Codex is primary. The Claude fallback runs only while Codex reports its usage limit, and is accepted only from the trusted workflow's own run: see [docs/REVIEW_FALLBACK.md](../docs/REVIEW_FALLBACK.md). Never treat an owner comment as agent approval.

Frontend root package must provide lint, typecheck, test:ci, deadcode and build scripts. Native checks assume src-tauri/Cargo.toml. Before application code lands, adapt these paths to actual architecture and add explicit feature tests. Current policy tests are structural smoke tests, not behavioral proof.

Outstanding: independent review, branch rulesets, secret scanning, SAST, desktop packaging, native capability tests, agent contracts, filesystem/worktree safety, performance, accessibility, diagnostics, replay, coverage and behavioral gate tests. Do not represent this bootstrap as full application assurance.
