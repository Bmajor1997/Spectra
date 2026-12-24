# Security risks on the map

A file with an unresolved security risk is red until the risk is resolved. Code: `src-tauri/crates/spectra-core/src/findings.rs`, `src/scene/risks.ts`, `src/state/risks.ts`, `src/render/shaders/risk.ts`, `src/render/RiskTags.tsx`, `src/ui/Risks.tsx`.

![The pulse at four severities, and a label's card](media/crimson-pulse.png)

*The findings in these pictures are test data.*

## Where risks come from

| Source | Severity | Resolved when |
|---|---|---|
| A security scan run in Problems ([SECURITY_SCANNERS.md](SECURITY_SCANNERS.md)) | The report's own | A later run of the same command ends and its whole report no longer has it, not even among results that name no file here |
| A quarantined session: the files its run reported changing | Critical | The hold is released in Guardian's own window |
| A conversation that Guardian holds | That of the rule | It is no longer held. It has no file, so it is in the lists and not on the map |

Closing a card, dismissing a problem, or going to another view resolves nothing. A scan that fails, is stopped or is cut off resolves nothing either: one that ran out of time or was killed, that says in its report that it failed, or that ends with an exit code of 2 or more without saying that it got through, only adds what it found (Brakeman's 3 means "found"). An npm finding is its package: a new advisory text or a published fix does not make it a new one. Of two runs of one command the later one counts, whichever ends last. While Guardian's report cannot be read, what it held last stays marked and the overview says "Not sure". Findings are kept on this device for each worktree (`findings/` in the app's local data), so they are still red after a restart. If the disk does not take them they stay open until Spectra closes; a file that cannot be read is said in the overview, never shown as "none", what is scanned meanwhile is shown and put into it when it can be read again, and a damaged one is kept aside at the next scan. What can still be read of it stays open; that the rest is lost is said, and the overview says "Risks not known" or "Not sure", until someone says in the list that the scans were run again. Of the findings a scan opens, up to 200 are written to the timeline, the most serious first, and the end of each of those; the others are counted.

**The map shows what was reported. It protects nothing, and no red is no proof of safety.** The overview says "None in last scan" only when the last scan got through, placed all it found, and Guardian's report can be read; otherwise "Risks not known".

## The pulse

The star itself turns red. Its place, size and threads stay as they are.

| Severity | Colour | Peak | One breath |
|---|---|---|---|
| Low | `#941818` | 30 % | 6 s |
| Moderate | `#D51C1C` | 50 % | 5 s |
| High | `#FF3030` | 75 % | 4 s |
| Critical | `#FF0000` | 100 % | 3 s |

- The peak is relative to an agent's light. Between breaths the light falls to 40 % of the peak, never to nothing.
- A new risk rises from the star's own colour within 1.4 seconds. A change of severity, and the way back, are as smooth.
- Several risks in one file show the most serious; when that is resolved, the next.
- With reduced motion or paused animation the star glows steadily at its severity.
- From far away the glow keeps a least size in pixels. The star does not grow.
- `security` and `pulse` in `src/theme.ts` hold the values; a test checks that the style sheet has the same colours.

## Labels

"Security Risk: High" under the file's name, "High Risk" from afar. Words do not pulse. A label is a button: point at it or focus it for the card, choose it for the incident, or for the list if there are several. Labels keep clear of each other and of other marked stars. The most serious come first, at most 40; where there is no room a less serious one leaves only its glow, and the list has them all.

- **A file that is not drawn** is stood for by the nearest folder that is, with "unresolved risks inside" and the counts. Its card says that nothing is wrong with the folder itself. Each risk is counted once, and is marked on the file or on a folder, never both.
- **Marks closer than 30 pixels** share one label ("5 risks in 2 places") and part at 42.

![Sixty risks in a repository of 2,000 files](media/security-risks-map.png)

## Overview

Beside Guardian in every view: how many are unresolved, by severity, always for the whole repository. It opens the list: choose a severity, go to the most serious, the next or the previous, show all places, let everything else recede (security focus), or draw only these files. A filtered map says which risks it leaves out, and folders that are still drawn keep standing for them.

Details, the map as a list, the command palette and search have them as well. Every way leads to the same incident card in Guardian: a notice opens the most serious finding of its scan, or the hold or message it is about, and the line in the Activity Timeline that began an incident has **Open incident** while that is open, or **Show the 2 alike** when a scan said the same of several places in the file. After a restart, a hold's line has no such link, because when it began is not known then. If a link's incident is not open any more, the page says so.

The card has the scanner's own explanation, advice and link, if its report brings them. They are marked as the scanner's words: Spectra does not check them, and it does not open the link.

![A finding's card, opened from the timeline](media/incident-advice.png)

## Replay

Shows the risks that the timeline has as open at that moment. Those found before the record begins are not in it, nor those past the 200 of one scan.

## Seen in the desktop app

![The list and the incident card in the Linux desktop app](media/security-risks-desktop.png)

Linux under Xvfb, a disposable repository and a made-up report printed by `cat`: approved in Guardian, five risks found and marked; still there after closing and starting the app; three gone after a scan without them, the rest after a clean one, each in the timeline. Not run: Windows, macOS, a real graphics card, and a real quarantine.

## Cost

One extra attribute on the existing stars: no further objects, and no timer for a file. Where risks are marked is worked out when a risk, or what is drawn, changes, not for each frame.

Linux container **without a graphics card**, development build, 1280 × 800, six agents, 3.5 seconds each. While moving, the camera and all agents set off every 0.7 seconds, and with risks all 200 findings change every 2 seconds. Runs differ by about 30 %.

| Files | | Before | No risks | 200 risks |
|---|---|---|---|---|
| 1,000 | at rest | 12 frames/s, 3.2 ms script | 11, 3.9 ms | 10, 6.9 ms |
| 1,000 | moving | 11, 16.6 ms | 9, 28.4 ms | 7, 43.0 ms |
| 2,000 | at rest | 12, 2.8 ms | 11, 3.7 ms | 11, 5.8 ms |
| 2,000 | moving | 8, 27.1 ms | 9, 25.3 ms | 7, 50.0 ms |
| 5,000 | at rest | 6, 5.5 ms | 6, 6.3 ms | 6, 6.8 ms |
| 5,000 | moving | 5, 39.8 ms | 5, 38.5 ms | 4, 68.4 ms |

## Checks

- Rust: findings opened, kept, merged and closed; an unreadable file is an error, not "none"; severities from SARIF and npm.
- Vitest: inheritance, counting once, wording, joining, the pulse through rescans, Replay.
- `npm run e2e:risks` (in CI): measures the drawn pixels of each severity, and goes through labels, list, filter, focus, card and reduced motion.
