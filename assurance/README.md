# Assurance bootstrap

Require **Required assurance** and **Review readiness** on main through repository rulesets. Do not bypass either. The trusted review workflow runs from the default branch; initial installation requires independent review before merge and administrator setup. Codex is primary. The Claude fallback runs only while Codex reports its usage limit, and is accepted only from the trusted workflow's own run: see [docs/REVIEW_FALLBACK.md](../docs/REVIEW_FALLBACK.md). Never treat an owner comment as agent approval.

The checks and what they cover are listed in [docs/ASSURANCE_COVERAGE.md](../docs/ASSURANCE_COVERAGE.md); the security scans are in [docs/SECURITY.md](../docs/SECURITY.md).

Outstanding: branch rulesets on `main`, and test-installing the final release installers (only debug ones are installed in CI). Do not represent these checks as full application assurance.
