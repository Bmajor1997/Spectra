# Resource usage

Master brief §18 asks Mission Control to show resource usage. Guardian H2 and the Guardian addendum's resource protection section ask Spectra to monitor what agents use and to enforce limits where enforcement is real.

**Mission Control → Resource usage** shows each agent run that Spectra started in this worktree, both while it runs and for the ten most recent runs that ended. Each value comes from one of two sources, and the page keeps them apart:

- **Measured.** Spectra reads these from the operating system: elapsed time, CPU time, memory, processes and output bytes.
- **Reported by the CLI.** These are tokens, plus Claude Code's own cost estimate, taken from the CLI's output stream. Spectra does not check them. The cost is the CLI's estimate: it is not a bill, and it is not a spending limit.

![Resource usage after a run was stopped at the memory ceiling](media/resource-usage.png)

## What is shown

| Column | Source | While running | After the run |
|---|---|---|---|
| Time | Spectra's clock | Elapsed, against the 15-minute limit | Duration |
| CPU time | OS, every 2 s | User + system time of the run's processes, including children they waited for | Highest seen |
| Memory | OS, every 2 s | Current and peak | Peak |
| Processes | OS, every 2 s | Current and peak | Peak |
| Output | Spectra's stream reader | Bytes against the 8 MiB limit | Total |
| Reported by the CLI | CLI stream | Tokens in (including cached), tokens out, Claude's cost estimate | Same; "none reported" if the CLI sent nothing |

Above the table is a line with the limits that apply:

- concurrent runs in use across all worktrees, against the global ceiling;
- 15 minutes per run;
- 8 MiB of output and 2 MiB of diagnostics per run;
- the memory ceiling.

The page refreshes every two seconds.

## How it is measured

- **Linux.** Spectra reads `/proc/<pid>/stat` every two seconds and counts these processes:
  - the run's process group (each run is started in a group of its own);
  - every descendant of the group leader, which includes an isolated run's sandbox, since the sandbox starts a new session.

  Memory is resident memory summed per process. Pages that processes share are counted more than once, so the total can be higher than the memory really in use.
- **Windows.** Each run is put in a job object of its own, nested in Spectra's kill-on-close job, which still ends everything when Spectra exits. Spectra reads from that job:
  - total CPU time;
  - active processes;
  - the list of its processes, whose working sets (resident memory) are summed, as on Linux.

  The ceiling is compared against that current memory, not the job's peak, so a run whose memory went down again is not stopped for what it used earlier. This code is compiled and checked with clippy for Windows, and a Windows-only test samples a real process in a run job on CI's Windows runner; it has not been run on a Windows desktop.
- **macOS and other platforms.** CPU, memory and processes are not measured. The page says "not measured". Output and reported usage are still shown.

## Memory ceiling (enforced)

The ceiling is per run. Choose Off, 1, 2, 4 or 8 GiB and press **Review memory ceiling**.

- **Approval.** Guardian shows a native approval, like it does for capacity changes. Without that approval, nothing changes.
- **Enforcement.** At each measurement, a run above the ceiling is stopped and its session is quarantined. This is the same path as the 15-minute and output limits.
  - Guardian records "Memory ceiling exceeded" as the incident.
  - Other runs in that worktree are stopped.
  - The worktree is held until you review and release it.
- **Scope.** A new ceiling also applies to runs that are already going, from their next measurement.
- **Default.** The ceiling is off, and it is held in memory: when Spectra restarts, it is off again.

![Guardian's incident for a run stopped at the ceiling](media/resource-ceiling-incident.png)

**What the ceiling does not do**

- It is a check made every two seconds, not an OS memory controller. Memory used and released between two measurements is not caught, and a fast allocation can go past the ceiling before the run is stopped.
- Processes that leave the run's group and lose their parent are not counted, and processes Spectra did not start are not shown.
- CPU time and process count are measured but not limited, except inside the Linux offline sandbox, which has its own OS limits (see [GUARDIAN.md](GUARDIAN.md), H2).
- Disk and network use are neither measured nor limited.
- Tokens and cost are not limited. Spectra has no spending limit, and it does not claim one.

## Verification

- **Rust unit tests (`spectra-core` `usage`).** These cover:
  - `/proc/<pid>/stat` parsing, including command names with spaces and parentheses;
  - which processes belong to a run (group, new sessions below it, unrelated processes);
  - CPU and memory totals;
  - reading Claude's `result` and Codex's `turn.completed` usage, with Codex turns added up and negative costs dropped;
  - peaks and the ceiling comparison.
- **Vitest (`state/resources.test.ts`).** These cover:
  - sizes and durations;
  - the cells shown while running and after the end;
  - "not measured" and "none reported";
  - Windows memory shown as on Linux.
- **Desktop on Linux, with a stub Claude CLI.** The stub started two child processes holding 300 and 200 MiB.
  - Mission Control showed 530 MiB and 3 processes while the run went.
  - After it ended, it showed the peaks and the stub's reported 4,600 tokens in, 560 out and $0.0421 estimate.
  - With a 1 GiB ceiling approved, a run that allocated another 1.5 GiB was stopped after 2 s at a peak of 2.0 GiB. Guardian showed "CL-01 quarantined: Memory ceiling exceeded", and no processes from the run were left.
- **Not tried.** Signed-in CLIs, Windows and macOS.
