# Claude fallback review

Codex reviews pull requests first. When Codex says it has reached its usage limit, Claude Code reviews the commit
instead, and **Review readiness** accepts that review.

## Set it up once

1. On your computer, run `claude setup-token` and sign in with your Claude subscription. It prints a token.
2. On GitHub, open the repository's **Settings**, then **Environments**, then **New environment**. Name it `claude-review`.
3. Under **Deployment branches and tags**, choose **Selected branches and tags** and add `main`. This stops a workflow
   changed on another branch from reading the token. If `claude-review` is already listed, a run created it without this
   limit: open it and add the limit.
4. Under **Environment secrets**, add `CLAUDE_CODE_OAUTH_TOKEN` with the token as its value.

Do not add required reviewers to this environment, or each review waits for a click. Without the token the review job
fails with a message, and Review readiness stays closed. The workflow starts working once it is on `main`.

## When it runs

All of these must be true:

- Codex's own account has posted its usage limit notice on the pull request in the last 24 hours, and has not
  completed a review of the latest commit.
- **Required assurance** passed on that commit.
- The pull request is open, not a draft, not from a fork, and targets `main`.
- Claude has not reviewed that commit yet.

An approval from Codex stops counting when the pull request is pointed at a different base branch. If Codex is out of
usage by then, push a new commit so that Claude can review it.

It starts when Assurance passes or when Codex posts the notice. If the notice is old, comment `@codex review`: Codex
either reviews or posts a new notice. To start it by hand, run **Claude fallback review** from the Actions tab with the
pull request's number.

## What it decides

Findings marked P0, P1 or P2 are posted as review conversations and block. P3 notes do not. Fix the findings, push, and
resolve the conversations; the new commit gets a new review. Each review uses your Claude subscription's limits.

## Why it can be trusted

- The pull request's text could try to direct the reviewer. The job that runs Claude has a read-only GitHub token,
  and Claude has file reading and searching only, inside one folder: no shell, no web access, no writing. Settings, hooks, skills
  and `CLAUDE.md` files from the pull request are ignored.
- A separate job, with no model, posts the result.
- Review readiness does not trust the comment. It asks GitHub whether that run was `claude-review.yml` on `main` and
  whether it has a successful approval job named for the exact commit.

It is still a model's review and can miss problems or be misled. It does not replace the tests.

GitHub cannot tell one workflow's result from another's. Someone who can already push to this repository could add a
workflow that reports a passing review itself, or push a tag called `main`. The safeguard check reports every new or
changed workflow so that a reviewer sees it, but only trusted people should have write access.
