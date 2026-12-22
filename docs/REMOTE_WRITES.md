# Remote writes

Master brief §26 asks for source control to keep its native authorization and confirmation boundaries. It also asks for remote operations to be verified using controlled repositories, and for Spectra never to push, merge or deploy without authorization.

Spectra has three remote writes. All are in **Source Control → Branches, worktrees & GitHub**:

- **push** sends the current feature branch to origin;
- **create-pr** opens a pull request from it;
- **reviewer** requests a review on that pull request.

Fetch and fast-forward pull are there too. They change the local repository, not the remote.

Each operation asks twice:
1. a confirmation in the panel, which shows what will be sent;
2. Guardian's native approval.

Remote writes are never covered by a session approval. Spectra never pushes by itself. It has no force push, no merge, no deletion of remote branches and no deployment.

## What Spectra checks

**Before a remote write**

- **Push** sends exactly the commit that was confirmed. The confirmation records the push address, the branch and HEAD. If any of them changed before approval, nothing is pushed. Spectra refuses to push from `main` or `master`.
- **Create PR** first reads the branch back from the remote. If the remote's branch is not at the local HEAD, it asks you to push first. The base is the repository's default branch, read from GitHub, and the PR list shows it as `repo · branch @ commit → base`.
- **Reviewer** finds the one open pull request from the current branch. If there is none, or more than one, it stops and says so. It accepts a single GitHub account.
- **Create PR and Reviewer** both need the association that **prs** showed. If the repository, branch, HEAD commit or default branch changed since then, they are refused.

**After a remote write**

- **Push** reads the branch back from the remote with `git ls-remote`, not from the local tracking ref. It reports success only if the remote shows the pushed commit. Otherwise it reports the commit the remote shows, for example when a server hook moved the branch.
- **Create PR** checks GitHub's answer: the pull request must have the reviewed branch, commit and base. If GitHub created something else, Spectra says so and links to it.
- **Reviewer** checks that GitHub lists the account as a requested reviewer. GitHub can accept a request and still leave the account off the list, for example when the account has no access to the repository. Spectra reports that case as not done.

**Why a write failed.** When git or GitHub refuses, Spectra shows what it said: the last lines of its error output, up to 600 characters. This covers protected branches, rejected hooks, authentication and validation errors. A message that looks like it holds a credential is withheld, including one a server sends behind git's `remote:` prefix.

**GitHub API.** Create PR and Reviewer use GitHub's documented REST endpoints through `gh api`:
- `POST /repos/{repo}/pulls`;
- `GET /repos/{repo}/pulls?head=`;
- `POST /repos/{repo}/pulls/{n}/requested_reviewers`.

They return what is needed to check the write. **prs** uses REST too.

**Still needs `gh`.** Viewing a PR, its patch and its checks still use `gh pr view` and `gh pr diff`. Spectra never reads `gh`'s credentials; sign in with `gh auth login` outside Spectra.

## Verification

**Controlled remote (Rust test `interop::tests::controlled_remote_writes`, Unix).** The test sets up a local remote:
- a bare repository on disk;
- an origin that keeps its GitHub form (`git@github.com:example/fixture.git`);
- a repository-local SSH command that delivers to the bare repository, so git uses its real transport.

The test runs in a child process with global, system and environment-injected git configuration removed. A machine's own URL rewrites therefore cannot send it to a real server. It checks:
- push from `main` is refused;
- a push is reported only once the remote shows it;
- a confirmation for an older HEAD pushes nothing;
- a server hook's refusal reaches the developer;
- a server message holding `token=…` is withheld;
- a push that a server hook undid is reported with the commit the remote shows;
- fetch and fast-forward pull bring in another clone's push;
- pull refuses diverged history rather than merging it.

**Unit tests.**
- Checking GitHub's answers: wrong head commit, wrong base, validation error, no PR, two PRs, reviewer listed or not.
- Error reasons: shortened, and withheld when they look like a credential.

**Read-only live check.** The new REST reads were run against GitHub: the default branch, the open-PR list and finding a branch's PR.

**Not yet verified.** Creating a pull request and requesting a reviewer have not been run on GitHub. That needs a disposable repository; none of the owner's repositories is disposable, and the brief rules out testing on them. Not tried from the desktop app on Windows or macOS.
