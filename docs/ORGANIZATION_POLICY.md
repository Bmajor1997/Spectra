# Organization policy (master brief §36, local foundation)

An administrator can put a policy file on a computer to make Guardian stricter for everyone who
uses Spectra there. The file can only **remove** permissions, so it cannot weaken Guardian. There
is no setting that allows something Guardian would otherwise refuse or ask about.

![Security Policies with an organization policy in effect](media/org-policy-active.png)

## Where it goes

| System | Path | Who may change it |
|---|---|---|
| Windows | `%ProgramData%\Spectra\policy.json` | Administrators (ProgramData's default permissions; Spectra does not check them on Windows) |
| macOS | `/Library/Application Support/Spectra/policy.json` | root only: Spectra checks |
| Linux | `/etc/spectra/policy.json` | root only: Spectra checks |

Spectra reads the file when it starts. Restart Spectra after changing it.

## What it can say

```json
{
  "version": 1,
  "organization": "Example Org",
  "maxConcurrentAgents": 2,
  "allowedAgents": ["codex"],
  "allowMonitoredRuns": false,
  "allowSessionApprovals": false,
  "allowRemoteWrites": false,
  "allowAgentSettingsChanges": false
}
```

| Setting | Effect | Where it is enforced |
|---|---|---|
| `maxConcurrentAgents` (1, 2, 3 or 6) | The concurrent-run ceiling is the **lower** of this and the developer's own choice | Guardian's admission check (`spectra-core`) |
| `allowedAgents` | Runs of agents not listed are refused (the empty list refuses all). Every kind of run counts as its agent: a managed run, a controlled task and a cloud review (Claude Code, `claude-cell`, `anthropic-api`; Codex, `codex-cell`, `openai-api`); a run Spectra cannot attribute is refused | Guardian's admission check |
| `allowMonitoredRuns: false` | Only isolated (offline profile) runs; monitored, unsandboxed runs are refused | Guardian's admission check |
| `allowSessionApprovals: false` | "Approve for this session" is not offered and earlier session approvals are not used; Guardian asks every time | Guardian's authorization path |
| `allowRemoteWrites: false` | Push, pull request creation and reviewer requests are refused without asking | Guardian's authorization path |
| `allowAgentSettingsChanges: false` | Installing or removing Spectra's hooks in Claude Code or Codex settings is refused | Guardian's authorization path |

Omitted settings leave Guardian as it is. `version` is required.

## When the file is wrong

If the file is present but cannot be used, Spectra **locks** rather than ignoring it. That covers:

- invalid JSON, an unknown or misspelt setting, or a wrong value;
- larger than 64 KiB;
- not a regular file;
- on Linux and macOS, the file or its folder not owned by root, or writable by anyone else.

While locked:

- every agent run is refused;
- remote writes and agent settings changes are refused;
- session approvals are off;
- the ceiling is one run.

The Security Center shows why. The journal records `org-policy-locked` as a High event at start-up.

![A locked policy in the Security Center](media/org-policy-locked.png)

A missing file means no policy. A user who cannot write to the policy location cannot remove the
policy. Spectra has no setting, flag or environment variable in release builds that points it
elsewhere. Debug builds read `SPECTRA_DEV_ORG_POLICY` for testing.

## Developer identity

The Security Policies view names the operating-system account and computer Spectra runs as.
Each account keeps its own journal and timeline in its own data folder, so records of different
developers on one computer are kept apart. Inside one account, records say **You**, an agent
session label, or **Spectra**.

## Not built (needs decisions or infrastructure)

Everything else §36 lists needs a shared service, accounts and the owner's approval of the
infrastructure. None of it exists:

- shared workspaces, assignments and conversation history;
- roles and role-based access;
- administrative supervision across computers;
- organization-level audit records;
- seat-based entitlements;
- policy distribution (beyond an administrator placing the file).

## Verification

- **`spectra-core` unit tests** (`guardian::org`):
  - parsing;
  - each restriction;
  - every permissive value equals no policy;
  - malformed and misspelt files are errors;
  - a malformed file locks;
  - a world-writable file is not trusted.
- **Integration tests** (`tests/org_policy.rs`) on Guardian's real admission path:
  - a disallowed agent is refused;
  - the ceiling is lowered but never raised;
  - isolated-only refuses monitored runs;
  - a locked policy refuses every run.
- **Desktop app (Linux, Xvfb, debug build)** with a root-owned policy file:
  - the Overview and Security Policies show it, with "Never: organization policy asks every time";
  - sending to Claude Code was refused with "Organization policy does not allow Claude Code runs" before any Guardian window;
  - with a misspelt setting the policy locked, and a High incident was recorded;
  - "Write this change…" for Claude Code's hooks was refused without a Guardian window, and the settings file's checksum was unchanged.
- **Not run:** Windows and macOS; a remote-write refusal in the app (it is covered by the same authorization check as the settings-change refusal above).
