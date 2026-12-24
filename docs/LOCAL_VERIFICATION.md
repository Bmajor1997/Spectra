# Local integration and security testing (§39)

Written on 2026-12-22 on `feature/local-verification`, which sits on top of the
PR stack of that day (#57 to #64). All of it has been in `main` since 2026-12-23.

**No check here ran on Windows or macOS by hand, and no Spectra-managed run used
a signed-in Claude Code or Codex.** The work ran in a Linux cloud container. Its
`claude` binary is the one running this session. Starting it from Spectra would
reuse that session's sign-in, which the brief rules out, so the app ran with a
separate, empty home folder and stand-in CLIs.

Each result is marked by where it ran:

| Label | Meaning |
|---|---|
| **U** | Unit or integration test (Rust or Vitest), run in the gates |
| **L** | Live test on Linux in this workspace, against the real sandbox |
| **D** | The real desktop app on Linux under Xvfb, driven by hand, with disposable repositories and stand-in `claude` and `codex` scripts that print each CLI's stream format |
| **CI** | GitHub Actions on the PR stack |

Earlier desktop checks are linked rather than repeated. Checks marked "today"
were run for this report.

## Results

| Item | Evidence | Result and limits |
|---|---|---|
| Real Claude Code execution | **CI** `sandbox` job: the pinned Claude Code binary, in a container with no network, against recorded model replies (`two_way_agent_pipes`, `guardian-probe.sh`). **D** earlier ([EXTERNAL_SESSIONS.md](EXTERNAL_SESSIONS.md)): a real `claude -p` 2.1.355, run from a terminal, observed through hooks | The binary runs under Spectra's pipes and edited the disposable file. A run started from Spectra with a signed-in Claude Code has **not** been observed |
| Real Codex execution | **CI** as above, with the pinned Codex binary | Same as Claude Code. No signed-in Codex session has been observed |
| Concurrent agent instances | **D** today. **U** `aggregate_rate_and_uncontained_concurrency_are_bounded` | Claude Code and Codex ran at once, each in its own process group with its own child. At the default limit of 1, the second was refused ("Launch ceiling reached"). Raising the limit asked in Guardian and was refused while a run was active (since changed: it can be raised beside a running agent, see GUARDIAN.md) |
| Bidirectional communication | **CI** `two_way_agent_pipes`. **D** earlier ([GUARDIAN.md](GUARDIAN.md#agent-conversations-through-relay)) | Prompts reach each CLI on stdin and its replies come back. Pair conversations ran three turns from one approval |
| Group conversations | **U**, **D** earlier ([GROUP_CONVERSATIONS.md](GROUP_CONVERSATIONS.md)) | Not repeated today |
| Live six-question summaries | **U** `relay.test.ts` ("summarizes six questions…"). **D** earlier (Relay handoffs, [RELAY.md](RELAY.md)) | The summaries are deterministic and say so. Not repeated today |
| Persistent conversation history | **U**, **D** (history fold) | Folded into the stack from #15, with saved Relay decisions (#21) and conversation Replay (#24). After a normal window close and a restart, the conversation was back under "Earlier". A denied Relay request was back under "Earlier launches", decision only (no prompt or quoted reply). Both files are owner-only |
| Authorized multi-file coding | **D** earlier ([ASSIGNMENTS.md](ASSIGNMENTS.md#verification)). **CI** pinned CLIs edited a disposable file | An assignment run's in-scope file passed and an out-of-scope file was flagged and journaled. No signed-in agent wrote real code |
| Unauthorized operation prevention | **D** today and earlier. **U** `repository_text_cannot_grant_operations`, `substitution_overbooking_and_stale_grants_are_denied` and others | Refused today, with nothing started: a prompt while dispatch was paused, a second run at the limit, and any prompt while the audit journal failed its check. Deny in Guardian sends nothing ([GUARDIAN.md](GUARDIAN.md)) |
| Filesystem isolation | **L** today: `offline_probe` (Bubblewrap). **CI** `sandbox` job: `isolated_python` (Docker) | Offline profile: a file outside, `/home`, `/etc/passwd` and `/run` are not visible; nothing is writable; a symlink escape fails; child processes are contained. Docker cells run as user 10001, read-only, with all capabilities dropped. **Monitored mode is not sandboxed**, and the app says so in every approval |
| Network restrictions | **L** today: no route inside the offline profile. **CI**: only `lo` in a cell | Network access is removed, not filtered by destination. Monitored runs have the account's full network |
| Credential protection | **D** (§38 third pass, [ACCESSIBILITY_AUDIT.md](ACCESSIBILITY_AUDIT.md)). **U** `credentials_are_withheld_and_text_is_shortened`. **CI** `isolated_python` asserts no `OPENAI_API_KEY`; gitleaks on every push | A synthetic credential-shaped line from an agent quarantined the run and never reached the log. Only synthetic values were used |
| Permission escalation prevention | **U** `policy_rejects_expansion_and_provider_switches`, `sharing_cannot_add_options_tools_destinations_or_credentials`, `cloud_approval_is_single_use_and_cannot_be_delegated_or_downgraded`. **D** earlier: a reply holding `--dangerously-skip-permissions` was held | Fixed-rule screening; paraphrased attempts can pass it, and execution still needs its own approval |
| Guardian notifications | **D** (§38 third pass) | The sidebar, the status bar ("Security · 1") and notifications showed the quarantine. No operating-system notification was seen: Xvfb has no notification service |
| Automatic quarantine | **D** (§38 third pass) | The run was stopped, the slot quarantined and the worktree paused |
| Emergency interruption | **D** today | With two agents running, **Stop all agents** ended both agents and their children, and paused dispatch. Prompts were refused until **Resume dispatch** was approved in Guardian. Fixed today: the panel listed the stopped runs for up to five seconds |
| Process termination | **D** today. **U** `proc::tests::*` | Stop for one run ended the agent and its child. Killing Spectra outright (SIGKILL) let its watchdog end a running agent and its child. Checked with `ps` each time |
| Resource limits | **D** today (launch ceiling). **CI** `isolated_python`: cgroup `pids.max` ≤ 48, `memory.max` ≤ 768 MiB | The 15-minute run limit and the 8 MiB / 2 MiB output caps were not exercised today |
| Recovery | **D** (§38 third pass) and today | A hold survived a restart and was released through Guardian. After the tampered journal was restored, Guardian verified again |
| Audit integrity | **D** today. **U** `audit_detects_edits_truncation_and_missing_files_without_storing_subject` | Changing one record from "approved" to "denied" turned the status to "Status unknown · Audit integrity failure" and refused every run. Fixed today: the refusal now says why, and that Spectra does not repair the journal |
| Application restart behavior | **D** today | After a restart, monitored mode is back to the offline profile and the launch limit back to 1; holds persist. Conversations and Relay decisions persist (see above) |
| Repository switching | **D** today | A run kept going while another repository was open, and its transcript was intact on return. Guardian's status is per worktree. Fixed today: a lone breadcrumb ("ob…") was cut short |
| Filesystem watching | **U**, **D** (watcher fold, [GENESIS.md](GENESIS.md)) | The OS watcher (from #16) reports a change; Editor Genesis walked the repository 0.40 s after a file was created, and only every 15 s otherwise. Repositories not watched are walked every 1.5 s. Source panels also poll their open files |
| Editor Genesis | **U**, **D** ([GENESIS.md](GENESIS.md)) | Creations, edits, renames, deletions, Pause and Return to Live, comparison and attribution checked with a stand-in CLI in monitored mode. Offline-profile agents write an isolated copy, so their writes appear only once applied |
| Replay | **D** earlier ([REPLAY.md](REPLAY.md)) and in the history fold | Replay of the activity timeline works. The console's Replay stepped through a conversation saved in an earlier launch |
| Desktop notifications | **U** (`desktop_notify`) | Not shown on Xvfb. Not checked on Windows or macOS |
| Background operation | **D** earlier ([BACKGROUND.md](BACKGROUND.md)) | With a stand-in tray host on a private session bus |
| Multi-monitor layouts | **U** (`window_geometry`), **D** simulated (§38 third pass) | Xvfb shows one monitor. Only a window remembered on a missing monitor was checked |

## Found and fixed

- After **Stop all agents**, the Guardian panel kept listing the stopped runs
  for up to five seconds. It now re-reads when the number of running agents
  changes. Checked: two seconds after the stop it read "0 running here".
- The global-limit selector showed 1 whatever the ceiling in force. It now
  shows the ceiling until another value is chosen.
- A repository root's breadcrumb was cut to 70 % of its own width by a rule
  from the §38 pass.
- A prompt refused because the audit journal failed its check showed only
  "Audit integrity failure".
- **Windows CI:** the live LLDB test failed with no reason. The debugger now
  reports why an adapter stopped before it answered: its exit code and the end
  of its error output. On GitHub's Windows runner that is 0xC0000135: Windows
  cannot load `lldb-dap` because a DLL it needs is missing. The test now skips
  there, as it does when LLDB is absent, and LLDB on Windows is recorded as
  unverified.

## Not done

- **On your Windows computer**, in a disposable repository and a separate
  Windows account or virtual machine:
  - a Spectra-managed run with your signed-in Claude Code, and one with Codex;
  - OS notifications;
  - two monitors at different scales;
  - the installers.

  These use your own sign-in and may incur provider usage, so they need your go-ahead.
- **Not exercised:** the per-run time limit and output caps.
