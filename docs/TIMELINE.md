# Activity timeline

The **Activity Timeline** workspace (History in the sidebar) is a persistent,
chronological record of what happened in a repository (master brief §29). It is
read-only: it shows retained entries and never re-runs, re-sends or changes
anything.

## How Spectra knows each entry

Every entry carries one of three sources, shown as a tag and usable as a filter:

| Source | Meaning | Examples |
|---|---|---|
| **observed** | Spectra did it or saw it itself | Approvals and denials in Guardian's window, a run starting, an agent CLI's exit status, a check's exit code, your saves, a change of branch or HEAD seen on open or rescan, emergency stops, quarantine and recovery |
| **reported** | An agent's own output said so; not checked against the disk | A file the agent says it created, changed or deleted; a message it wrote |
| **verified** | An outcome confirmed independently | An accepted independent verification on the Assignment Board |

An agent run that exits 0 is **observed** as "Completed": that is the CLI's
exit status, not a verified result.

## What is recorded

| Brief item | Entry | Source |
|---|---|---|
| Agent messages | Each message an agent run writes (the first 40 per run; then one entry saying how many more are in the conversation). Reasoning is not part of the stream Spectra reads | reported |
| Assignment changes | Created, changed, widened, status, run refused, out-of-scope, verification accepted | observed (verification: verified) |
| File modifications, creation and deletion | What agents report changing; your saves in the editor | reported / observed |
| Git operations | Branch or HEAD changes seen when the repository is opened or rescanned, whoever made them. Spectra performs no git writes on this branch | observed |
| Commits | The latest 200 of the open branch, with their author and message. Read from Git each time, never stored in the timeline, so **Delete timeline…** leaves them. A message that looks like a credential is withheld | observed |
| Test and build results | Checks you run from Problems: passed, failed with exit code, timed out or stopped, with the command and duration. Spectra does not guess whether a command was a test or a build | observed |
| Security incidents, quarantine, recovery | Guardian's events: blocked, held, quarantined, released, resumed, emergency stops, policy changes | observed |
| Approval decisions | Requested, approved once, approved for the session, denied, expired, for runs, handoffs, conversations, checks and saves | observed |
| Agent completion | Completed, failed or stopped, and runs that could not start after approval (with the reason) | observed |

Entries are added as things happen from this version on. Earlier activity
was not recorded and is not reconstructed.

## Storage and privacy

- One file per repository, `timeline/<repository key>.jsonl` under the app's
  local data folder, created owner-only on Unix (Windows applies the user
  profile's permissions).
- Summaries are at most 240 characters. Text that looks like a credential is
  replaced with "[withheld: looks sensitive]" using Guardian's check, which can
  miss secrets.
- Prompts are not stored; agent messages are (shortened).
- A file over 4 MiB is compacted to its newest half. A read returns the latest
  5,000 entries; unreadable lines are skipped and counted.
- **Delete timeline…** removes the repository's file after a native
  confirmation. Guardian's sealed, digest-only audit journal is separate and is
  not affected.
- The timeline is written best effort: a failure to write it never stops the
  work it describes. The sealed journal remains the authoritative audit record.

## Search and filters

Free-text search over summaries, files, outcomes, actors and categories;
source checkboxes; category chips; and an actor menu. Entries are grouped by
day, newest first; the page shows the latest 400 matches. A file entry opens
that file in Live Explorer when it still exists.

## Files and Decisions

History's *Files* and *Decisions* tabs (File History and Decisions in the classic layout) are this timeline, sorted by file and narrowed to answers and refusals. They store nothing of their own.

## Relation to Replay

The [Replay workspace](REPLAY.md) is built on this timeline.

## Verification

- `cargo test -p spectra-core timeline` (append and read back, owner-only mode,
  credential withholding and shortening, repository-key validation, skipped
  lines, compaction keeping the newest entries) and `activity` (readable run and
  session subjects); `vitest src/state/timeline.test.ts` (filters, search, day
  grouping).
- Linux desktop under Xvfb with a stand-in Claude Code CLI in a disposable
  repository: opening the repository; enabling monitored mode (approval and
  policy change); an agent run's request, start, reported file change and
  message, and completion; a check's request, approval and failure with its exit
  code; search for "check". Saves, branch and HEAD changes, verification
  acceptance and **Delete timeline…** are covered by code paths and unit tests
  but were not exercised on the desktop. Not run on Windows or macOS.

![The Activity Timeline after an agent run and a check](media/activity-timeline.png)
