# Assurance bootstrap

Require **Required assurance** and **Review readiness** on main through repository rulesets. Do not bypass either. The trusted review workflow runs from the default branch; initial installation requires independent review before merge and administrator setup. Codex is primary. Claude fallback is fail-closed: CLAUDE_REVIEW_BOT_ID must be independently verified and configured, and an authenticated Codex unavailability receipt must be supported. The proposed receipt marker is not a verified provider contract; fallback is not operational until this is resolved. Never treat an owner comment as agent approval.

Frontend root package must provide lint, typecheck, test:ci, deadcode and build scripts. Native checks assume src-tauri/Cargo.toml. Before application code lands, adapt these paths to actual architecture and add explicit feature tests. Current policy tests are structural smoke tests, not behavioral proof.

Outstanding: independent review, branch rulesets, secret scanning, SAST, desktop packaging, native capability tests, agent contracts, filesystem/worktree safety, performance, accessibility, diagnostics, replay, coverage and behavioral gate tests. Do not represent this bootstrap as full application assurance.
