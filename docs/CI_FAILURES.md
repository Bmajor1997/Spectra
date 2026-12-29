# Checks & Workflows

![Checks and Workflows in the Linux desktop app, showing real GitHub results for a commit of this repository](media/checks-workflows.png)

Open **Review → Checks**, or **Review** in the classic sidebar, or click **CI** beside the branch. The **CI** button says what most needs attention, such as `CI · 1 failed`. Choose **Refresh** to read GitHub CI. Spectra uses the GitHub CLI signed in with `gh auth login`. Guardian asks before the first read. With session approval, the results load when the screen opens, and active results refresh every 30 seconds while GitHub CI is open. A failed refresh shows the last successful result as stale. Check your connection or approval and choose **Refresh** to retry.

The default view uses the current branch’s single open pull request from the origin repository when available. Otherwise it reads local HEAD. The first list also offers up to 30 other open pull requests. **Pull request checks** in Readiness opens one by its number. **Recent runs** lists up to 20 branch runs. Choose one to inspect its jobs, then choose the first option to restore the commit summary. Compare **Checks at**, **Local HEAD** and the PR head before acting. Only a full commit query for local HEAD can update Problems. Other commits have no local source links.

The **Commit statuses** group includes the latest result for each status context, including external CI and Review readiness. A pending status does not identify whether work is queued or running.

Workflows with a failure come first, and the first failed job with a known source line is chosen, or else the first failed one. Expand a workflow and choose another job to inspect its status. The summary counts jobs, or the workflow itself until it reports jobs. Failed jobs show the failing step, **Open source** for a tracked location, and a collapsible **Job log** excerpt. **View job on GitHub** uses the GitHub CLI to open an Actions job externally. GitHub sometimes supplies neither a queue reason nor a start time.

**Local checks** shows commands from this session. Choose **Open problems and checks** to run a command with the usual Guardian approval. **Problems → Load CI for HEAD** still reads the checkout directly.

## CI failures linked to source

Master brief §28 asks Spectra to show CI/CD failures with the other diagnostics and let the developer locate the source. In **Problems**, the **GitHub CI** box shows CI results for the commit at HEAD. Spectra reads them from GitHub with the GitHub CLI, which you have already signed in to (`gh auth login`). Spectra stores no token, and nothing is written to GitHub.

![Problems panel with GitHub CI results for a commit](media/ci-failures.png)

## What it does

1. **Load CI for HEAD.** Guardian asks first, naming the repository and commit. "Approve for this session" covers reading this kind of GitHub information for the rest of the session, as it does in Source Control.
2. **Read the check runs.** Spectra reads GitHub's check runs for that commit. When a check was re-run, only the newest run counts. A run is the same check as another only with the same name, CI app and check suite (workflow run), so two workflows' `build` jobs are counted separately and a passing one never hides a failure. The summary shows how many checks failed, passed, are still running, or ended another way (cancelled, skipped).
3. **Read each failed job** (at most 10):
   - **Annotations:** the file and line GitHub recorded, from `::error file=…` workflow commands and Actions problem matchers.
   - **The job log**, for GitHub Actions jobs. It is read with Spectra's own problem matchers: tsc, eslint, rustc/cargo, gcc/clang, mypy/ruff, pytest, Python tracebacks and Rust test panics. Only errors are taken from a log, because a log also holds every warning the build printed.
   - **The failing step and the end of the log** (60 lines, up to the first error), shown under **Log** with a link to the job on github.com.
4. **Place findings on files.** Located findings become problems on those files: the star turns red, F8 steps through them, and clicking one opens the line.

## Linking CI paths to this checkout

CI reports paths in several forms:
- relative to the repository root, checked first, so a folder named `work` is never mistaken for the runner's;
- absolute under the runner's workspace, recognised only at the start of the path: `/home/runner/work/R/R/…`, `/Users/runner/work/R/R/…`, `D:\a\R\R\…`, `/__w/R/R/…` in container jobs, or a self-hosted runner's `…/_work/R/R/…`;
- relative to the step's working directory, often a subfolder;
- with Windows separators.

Spectra maps each path onto the local checkout and keeps it only if that file is tracked there (`git ls-files`):
- A relative path that is the unique tail of one tracked file is accepted. For example, `src\watcher.rs` from a step run in `src-tauri` becomes `src-tauri/src/watcher.rs`.
- An ambiguous tail, a path outside the repository, or one that names no file is not shown as a location. This includes the `.github` that GitHub uses for job-level annotations. It is counted as "elsewhere" on its job instead.

If tracked files differ from HEAD, the box says that reported lines may have moved.

## Reported, then verified

A CI finding says which commit and job reported it. A finding is cleared only by a later load in which every check has completed and the finding is no longer reported; the file is then marked resolved, as verified by CI.

These do not clear anything:
- a load while any check is still queued or running (new findings are added);
- a commit with no checks at all, skipped or cancelled checks, or incomplete evidence (including a truncated first page of 100 checks or unavailable Actions logs);
- local checks and agent reports. CI findings are kept separate from them.

## Safety and limits

- Logs and annotations are untrusted text. GitHub masks registered secrets, but any line, message or job name that still looks like a credential is withheld. Lines are cut to 300 characters.
- Links are shown only if they point to `https://github.com/`. For non-Actions checks, copy the available link into a browser.
- Only GitHub is supported, through a plain `github.com` origin.
- Logs come from GitHub Actions only. For other CI services, findings come from their annotations, and the log stays with the service.
- A log larger than 2 MB is not read; the job says why.
- HEAD must be pushed. For a commit GitHub does not have, Spectra says so.

## Verification

- `spectra-core` `ci` tests cover:
  - check-run summaries, including re-runs, other CI apps and non-GitHub links;
  - annotation placement and the "elsewhere" count;
  - a withheld credential;
  - path mapping for each runner layout, step folders, ambiguous tails and outside paths;
  - a trimmed real log from Spectra's own Windows CI (job 156725592330), where the panic is placed at `src-tauri/src/watcher.rs:385:9` and the failing step is found.
- A `diagnostics` test covers the new Rust panic matcher, which also applies to local `cargo test` checks.
- A frontend `merge_ci` test covers: nothing cleared while checks run or when there are none; clearing what completed CI stops reporting; and local check problems left alone.
- Linux desktop, against real GitHub: a scratch worktree of this repository was opened at `c5c9e08`, whose CI failed. Guardian asked (from Problems, naming the commit) and the request was approved once. The result:
  - 9 checks: 3 failed and 6 passed;
  - the Windows test panic was placed on `src-tauri/src/watcher.rs:385:9` for both Windows jobs, and clicking it opened the failing `assert_eq!`;
  - the assurance job showed its failing step and the end of its log, with no source location.
- Nothing was written to GitHub.
- Checks & Workflows, Linux desktop, against real GitHub: pull request #110 and commit `c5c9e08` were read after approval in Guardian's window, in the new and the classic layout.
- `e2e/desktop.mjs` drives the screen on the built Linux app with a stand-in for the GitHub CLI: nothing is read before approval or after a refusal, and **Open source** opens the failing line.
