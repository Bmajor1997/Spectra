# Product functional assurance

Run `python3 scripts/check-functional.py` at the root for reference validation. It does not run tests.
Assurance captures existing test output and passes it to the same command with `--suite` and `--log`.
Each functional artifact describes one suite for the checked-out commit, including the merge candidate on PRs.
The "Functional report" job puts every suite of the run in one table, judges it with `scripts/check_evidence.py` and
keeps the result as `combined-functional-report`. Required assurance needs this job, so a missing report stops a merge.

## Criteria, evidence and changes

Each acceptance criterion in docs/PRODUCT_CAPABILITIES.json has an ID, a sentence a person could check, what it covers, and
the strongest `method` that must prove it: `journey` (the built product), `component` or `contract`. Each check lists its
`criteria`. A criterion passes only when all of its own checks pass. Checks of a component or of logic prove no platform.

The job finds the newest report of a successful Assurance run on `main` that this commit builds on. It accepts only
this repository's own workflow, a push, scheduled or manual run, the exact commit, a matching digest and a known format.
Reports expire after 90 days; the weekly run renews them. Without a usable report the job says so and compares only the
promises, using the inventory of the base commit. That run's report can become the first baseline.

| Reported as | Meaning | Stops a merge |
|---|---|---|
| regression | Passed before, now failed, skipped, missing or without its platform | Yes |
| failed check | Failed without an earlier pass | Yes |
| missing evidence | A suite this change needed left no result | Yes |
| disconnected | A listed screen, endpoint, command, action or table is gone, or the product opens or asks for something that does not exist | Yes |
| unauthorized change | A capability, criterion, check, platform or priority was removed or weakened | Yes, until a `Safeguard-Change:` reason names its exact ID |
| authorized retirement or requirement change | The same, with such a reason | No, the reviewer judges the reason |
| newly verified, newly unverified, new capability, configuration change | Information | No |

A suite that a change did not need keeps its earlier proof with that commit and date, so a partial run cannot replace a
complete one. A reason never excuses a failed check.

## Screens, endpoints and controls

`node scripts/check-surfaces.mjs` reads the syntax of the product and lists each screen, endpoint, command, form action,
stored table and native module. docs/PRODUCT_SURFACES.json gives each one a place: the capability it serves, or a class
with a reason. An "ambiguous" surface waits for the owner. A new one is reported and never blocks.
Something that is asked for and does not exist, or a listed surface that is gone, stops a merge.

The script also names code that may be unfinished: a control without an action, a hidden failure, a failure reported as
success, sample data, a screen nothing opens, and a check that only looks that something is shown. These are hints for a
reviewer, not defects. A reviewed one goes under `reviewed` with its reason, and a reason that no longer matches fails.

`scripts/check_breaks_test.py` changes one line of the product in a temporary copy, for each entry of
scripts/check_breaks.json, and expects the check of that criterion to fail and to pass again afterwards.

## Performance

`node scripts/check_performance.mjs` measures the workloads in scripts/check_performance_workloads.mjs at least ten times
each, on made-up data. docs/PERFORMANCE_BASELINES.json keeps earlier measurements with their revision, system, runner, data
and method. A result is only named for review when it is slower than every kept measurement and its median is more than half as long again.
Shared runners are noisy, so this never stops a merge. An incomplete baseline does.

## Requirements

docs/FUNCTIONAL_ASSURANCE_REQUIREMENTS.json lists what this framework must do, by section of the owner's original
assignment. It holds no results: each run works out every state from its evidence and refuses a written one. An open
requirement says what remains, and a blocked one names a gap with the owner's action. The share verified describes the
framework. The health of the product is the criteria and the gap register, and the two are never added together.

`scripts/check_evidence_test.py` breaks made-up products in each of these ways and shows that the result changes. What
no check can see: whether a sentence describes the product well, whether an assertion is strong enough, and
functionality that nobody wrote down. The reviewer judges those.

## Single suites

Read each one together with Required assurance and Review readiness. A named pass proves only that
assertion. Missing, ambiguous and skipped mapped results fail their collecting job. Separate suites remain
unverified in that artifact. The denominator is inventory rows, including open evidence gaps.
Keep CI logs and artifacts with the review.

For the UI report, pass Vitest JSON via `--suite ui --log` and the browser output via
`--smoke test-results/e2e/results.json`. The browser development bridge covers the Vite development server.
Pass production website results via `--website test-results/website/results.json`. That suite serves the compiled
site under `/Spectra/` and checks snapshot recovery, keyboard search, and the read-only source view.

`e2e/desktop.mjs` does. It completes one journey per capability on the built Linux and Windows apps: real windows,
Guardian's own approval window, Git repositories, worktrees, processes and restarts. Pass its results via
`--suite desktop --log test-results/desktop/results.json`. The agent programs are stand-ins, so it says
nothing about signed-in agents, and it does not drive the macOS app.

## Manual evidence

Use a disposable repository and offline fixture agents. Switch worktrees, attempt a stale save, coordinate authorized turns, quarantine and stop a process tree. Inspect audit, child exit and replay after restart. Keep native consent boundaries. Use the existing bench workload for spatial performance.

Use `--manual observations.json` only with reviewed evidence. Supply an array with one record per
capability and platform. Give the capability ID in `capability`, the exact checkout in `sha`, every criterion ID in
`criteria`, a `result` of passed or failed, and `platform`, `version`, `device`, `settings` (such as TalkBack and text
size), `procedure`, `expected`, `observed`, `reviewer`, `evidence` (a link) and `date`. An incomplete record is refused.
Pass the successful UI and desktop reports, each as its
own `--companion`, when processing backend output for the same SHA. Only complete mapped results plus independent manual evidence
on all declared platforms qualify. The script validates structure, not reviewer identity.
Keep the evidence link and observed outcome in review. Never infer native, live provider or screen reader success from component or contract checks.
A failed check needs triage. Reuse the existing register ID on recurrence, mark returned and retain prior
resolution evidence. For confirmed defects record P0 for a blocked primary purpose, loss or unauthorized
access, P1 for a critical workflow gap. Include reproduction, impact, minimum fix and review link.
Owner-approved retirement requires reason and history in the register, a Safeguard-Change trailer and
independent review. Roll back framework changes by reviewed revert, retaining evidence.

## Read-only AI audit

`.github/workflows/functional-audit.yml` runs every Wednesday on `main`, and by hand from the Actions tab. Claude Code
reads the product, its inventory, the gap register, the last two reports and the week's changes with file reading and
searching only. It uses the credential of the fallback review (docs/REVIEW_FALLBACK.md) and that subscription's
limits, so it costs nothing extra. Without the credential the run fails with a message, and no merge depends on it.

The findings are in the summary of the run and in its `functional-audit` file. They come from a model: reproduce one before
it enters the gap register. No job can write to the repository, comment, approve or merge.
To audit by hand, give .github/reviewer/audit-prompt.md to a reviewer in a read-only session without credentials.
