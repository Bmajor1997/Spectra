# Replay

The **Replay** workspace (Operations in the sidebar) steps through the
repository's [activity timeline](TIMELINE.md) over the live 3D view (master
brief §30). It only reads the retained record: it never writes to the
repository, re-runs an agent, re-sends a prompt or changes Guardian state.

![Replay at a failed check, with the file an agent reported changing marked in space](media/replay-workspace.png)

## What it does

| Brief item | How |
|---|---|
| Timeline playback, pause, seek, speed | Play and Pause; step back and forward; a seek bar over every entry; 1×–16×. Recorded gaps are shortened to 0.12–1.5 s, then divided by the speed |
| Significant event navigation | ⏮ and ⏭ jump to the previous or next incident, quarantine, recovery, emergency stop, policy violation, run outcome, run that could not start, failed check, accepted verification, or change of branch or HEAD |
| Agent filtering | Chips for each agent session and person in the record; playback covers only the chosen ones |
| File-change inspection | The Files tab lists every file the record names up to the cursor, with its latest outcome, who and whether it was observed or reported. A file still in the repository can be shown in space; one that is gone is marked "(gone)" |
| Conversation inspection | The Runs tab lists runs with their recorded status. For the chosen run it shows the messages recorded up to the cursor |
| Test-result inspection | The Checks tab: each check's outcome, command and duration up to the cursor |
| Security incident inspection | The Incidents tab: high and critical entries, quarantine, recovery, emergency stops and policy violations up to the cursor |
| Historical spatial visualization | Thin rings mark the stars of files the record names up to the cursor: champagne for observed, grey for reported, green for verified, and bright amber at the cursor. **Follow in space** moves the camera to the cursor's file without leaving Replay, opening the file or adding to Back and Forward |
| Assignment reconstruction | The Assignments tab rebuilds each assignment's status from its recorded actions (created → Planned; Start, Resume, Reopen → Active; Pause; Complete; Verify; Cancel) with its history |
| Return to Live | Leaves Replay for Live Explorer and removes the rings |

## Missing evidence

Replay says what the record does not hold rather than filling it in:

- The stars are the repository **as it is now**. Past file contents, past
  positions and files that no longer exist are not reconstructed. A file that is
  gone appears only in the Files list, marked "(gone)".
- The record starts when the timeline was added. Replay shows when the record
  starts, and says so when it is empty.
- A pause of more than 30 minutes between two entries is shown as "Nothing
  was recorded for … before this entry".
- Dropped or unreadable entries (beyond the latest 5,000, or unreadable lines)
  are reported.
- Messages are shortened and limited to the first 40 per run. Prompts and
  check output are not kept, and reasoning is never part of what Spectra reads.
- Assignment titles and objectives are not part of the record; a status that no
  recorded action sets is shown as "status not in the record".

Replay works on the entries recorded when it opened; **Reload** adds newer ones.

## Relation to the console's Replay

The agent console also has a Replay (folded in from PR #24). It steps through one
conversation's saved console lines. That PR and this workspace use different
files (`state/replay.ts` and `ui/Replay.tsx` there; `state/playback.ts` and
`ui/ReplayWorkspace.tsx` here) and can both exist: one is a single
conversation in full, the other is the whole repository's record.

## Verification

- `vitest src/state/playback.test.ts` covers:
  - reconstruction up to the cursor (runs, files, checks, incidents, assignment status and history);
  - run attribution;
  - conversation up to the cursor;
  - significant-event jumps;
  - actor filtering;
  - pacing;
  - gap detection.
- Linux desktop under Xvfb, on the timeline recorded in the [timeline check](TIMELINE.md#verification):
  - opening Replay at the latest entry;
  - ⏮ twice to the run's completion;
  - the Runs tab with that run's message;
  - checks shown as 0 before the check happened;
  - seek to the start and play through at 2×;
  - Follow in space through the reported file change, staying in Replay;
  - filtering to CL-01;
  - Return to Live, which leaves no rings and no opened file.
- Not exercised on the desktop: gaps, gone files, assignment and incident tabs with assignment events, the 5,000-entry limit. Not run on Windows or macOS.
- While checking, one bug was found and fixed: any camera move used to switch to Live Explorer and open the file, so following a file left Replay. Camera requests now carry a `quiet` flag that does neither, and Replay uses it.
