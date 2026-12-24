# Final evidence report (master brief §43)

Updated on 2026-12-24. **Everything built so far is in `main`** (through PR #84), except the changes that come with this update, which are in the pull request that carries it. The first part covers the redesign, by brief. The second part is the report of 2026-12-22 on what was built before; its pull request list is gone, because those pull requests are merged, or closed with their work included.

Each statement here comes from a test, a CI run or a recorded check in the linked documents. Where
something was not run, the report says so.

## The redesign (2026-12-23 and 24)

| Brief | What is in place | Read more |
|---|---|---|
| UX and information architecture | Four views beside a permanent map, Guardian and Stop always on screen, one Attention list, one search, Review in steps, one incident card, Settings by section, design tokens | [VIEWS.md](VIEWS.md) |
| Agent Core and Guardian Core | Every agent and Guardian as a small point of light with its own states, a comet tail when it moves, and joined lights when many are close | [AGENT_CORES.md](AGENT_CORES.md) |
| Agent Light, Crimson Pulse, security visibility | Files with an unresolved risk pulse red by severity, at every distance, until a scan or Guardian says that it is over; counts, labels, list, filter and focus | [SECURITY_RISKS.md](SECURITY_RISKS.md) |

Added with this update:

- A security notice opens the exact incident, and so does the line in the Activity Timeline that began it, for as long as it is open.
- The card of a scan's finding shows the scanner's own explanation, advice and link.
- **Stage all** in Review. Guardian asks each time and names every file.
- An agent's chip shows the autonomy level of its open assignment.
- The two ways to ask that give no access to the repository, the isolated Python task and the cloud review of an excerpt, are offered where a message is written and in the menus.
- The longer explanations on Notifications, Timeline, Assignments and handoffs, and Connections are folded.

### Not verified for the redesign

- **Windows and macOS on screen.** CI builds, tests and starts the app there; nobody has looked at it.
- **A real graphics card.** All frame rates are from software rendering.
- **Signed-in Claude Code and Codex, a real quarantine, and real scanners run through Spectra.** Pictures of those states use test data and say so.
- **Screen readers in use, touch, and how the colours look to people with colour blindness.** States also differ by shape and word, and axe passes.
- **The third brief's 24 screenshots and recordings.** Some exist, from Linux or a browser. `agent-core-desktop.png` shows the lights before their last redesign.
- **An independent review by Codex.** It did not run on PRs #80 to #84, because the account's limit was reached. They were reviewed with Claude Code.
- **A test with people** who have not seen Spectra before.

### Left out on purpose

| Item | Why |
|---|---|
| A light theme | The map's light needs a dark ground. Dark and high contrast exist. Your decision |
| Removing the classic layout | Planned for one release after the new one. Your decision |
| People on the map, teams, billing, analytics | They need a service that does not exist |

---

# Report of 2026-12-22

Written on `feature/assurance` (PR #68), and in `main` since 2026-12-23. "Not run" and "not available" below are as they were that day.

## How evidence is labelled

| Label | Meaning |
|---|---|
| **Unit / integration** | Rust and Vitest tests, run locally and in CI ([ASSURANCE_COVERAGE.md](ASSURANCE_COVERAGE.md) maps them) |
| **Browser** | The web build in Chromium with the real Rust indexer: the smoke test and the accessibility gate |
| **Linux desktop** | The real app under Xvfb in a Linux cloud container, driven by hand, with disposable repositories and stand-in `claude` and `codex` scripts that print each CLI's stream format |
| **CI desktop** | GitHub-hosted Windows, macOS and Linux runners: tests, packaging, install/upgrade/uninstall and a window appearing |
| **Real provider** | A signed-in Claude Code or Codex driven by Spectra. **This has not been done** (see "Actions you need to take") |

## Local environment readiness

The work ran in a **Linux cloud container**, not on your Windows PC.

| Item | State |
|---|---|
| OS, CPU, memory | Linux, 4 CPUs, 15 GB; desktop runs under Xvfb with software rendering |
| Node, Rust | Node 22; Rust 1.97 with clippy also for `x86_64-pc-windows-msvc` |
| Containment tools | Bubblewrap and Docker available here; CI's `sandbox` job also runs them |
| Claude Code | Installed, but it is the binary running this work session; Spectra was never pointed at its sign-in |
| Codex | Pinned binaries only, inside CI containers, against recorded replies |
| Windows, macOS | Not available here. Covered only by CI runners |

## Completed features

"Verified" means built and checked as the evidence column says, not checked everywhere.

| Feature | Evidence | Main limits |
|---|---|---|
| Spatial view: stars, silk, semantic zoom, incremental layout | Unit, browser smoke, Linux desktop | Frame-time is measured, not gated |
| Observatory branding (palette, emblem, typography, packaged app icon) | Linux desktop screenshots; the icon is in `main` and packaged by CI on all three systems | At 16 px the icon reduces to the tile, the star and a faint orbit |
| UI/UX redesign: sidebar, workspaces, palette, layouts, menus, shortcuts, detached panels, tray | Unit, Linux desktop; accessibility gate in CI | Windows and macOS shells not driven by hand |
| Claude Code and Codex integration (official CLIs, stream parsing, console, comets) | Unit with recorded streams; CI runs the pinned binaries against offline replies | No Spectra-driven run with a signed-in account |
| Relay, pair and group conversations, ongoing collaboration | Unit, integration, Linux desktop with stand-in CLIs | Not tried with two signed-in CLIs |
| Six-question summaries | Unit tests against the native record | Deterministic, not model-written; they say so |
| Persistent history (console transcripts, Relay decisions, activity timeline, notifications, Editor Genesis) | Unit; Linux desktop: back after restart, saved before quit, owner-only files | Editor Genesis history is also saved now (Linux desktop: restored after restart, confirmed clear); the save on a clean exit is unit-tested only |
| Mission Control (assignments, autonomy levels, resource usage, Guardian controls) | Unit, Linux desktop | Scope is observed, not enforced, for monitored CLIs; macOS resource usage not measured |
| Live Explorer | Unit, browser smoke, Linux desktop | — |
| Editor Genesis (creations, edits, renames, deletions, history, compare, attribution) | Unit and watcher-thread integration tests, Linux desktop | Walks when the OS watcher reports a change (from #16); 1.5 s walks for repositories it does not watch |
| Replay (activity timeline and recorded conversations) | Unit, Linux desktop | Past file contents and positions are not reconstructed |
| Notifications (center, Guardian notices, OS notifications, history kept on this device) | Unit, Linux desktop (restored after a restart; confirmed Clear) | OS notifications not seen: Xvfb has no notification service |
| Diagnostics, CI failures and scanner results linked to source | Unit; real Spectra CI and `npm audit` on Linux | Semgrep, Trivy and Gitleaks themselves not run through Spectra |
| Debuggers: Python, C/C++/Rust (GDB, LLDB), Go, JavaScript | Integration tests with real adapters on Linux, macOS and Windows CI | LLDB on Windows skipped (the runner's LLVM cannot load a DLL) |
| Observing sessions started outside Spectra | Linux desktop with a real `claude -p` from a terminal | Observation only; Codex with schema-shaped payloads only |
| Accessibility | axe gate in CI (27 views, both themes); keyboard and focus audit | Screen readers not tested |
| CI/CD and automated assurance | [ASSURANCE_COVERAGE.md](ASSURANCE_COVERAGE.md) | Packaged-app windows are not driven in CI |

## Partially completed features

| Feature | What exists | What is missing, and why |
|---|---|---|
| Guardian safeguards (below) | All fourteen have native enforcement or checks | Containment only on Linux, and only offline; see the table |
| Source Control | Stage, commit, branch, worktree; push, fetch, pull against a controlled remote | Push and create-PR run on GitHub against your disposable repository and checked; a reviewer request reached GitHub but was refused (you authored the PR); a successful one needs a second account. Hunk staging and worktree removal were added in #70 and are in `main` |
| Desktop distribution | MSI, NSIS and .deb install/upgrade/uninstall in CI; macOS app built and launched in CI; draft-release workflow | Unsigned; auto-update built and checked against a local signed server, waiting for your release key; no release published (each needs your decision) |
| Website | Static page in `website/` | Not deployed (hosting and domain need approval) |
| Subscription architecture | No tiers in code; every safety control works the same for everyone | Entitlements and billing deliberately not built: they need your decisions and must not go live without approval |
| Teams and Enterprise | Local organization policy that can only tighten Guardian, and locks when unusable | Shared workspaces, roles, organization audit and seats need a service and your approval |

## The fourteen Guardian safeguards

Full detail and residual risk: [GUARDIAN.md](GUARDIAN.md), "Enforcement and residual risk".

| Control | Enforced today | Residual risk |
|---|---|---|
| C1 Authorization | Native allowlist; compiled approval owns the exact arguments; unknown operations fail closed | Human-started tools can run arbitrary code |
| C2 Containment | Linux offline profile (Bubblewrap): no host reads, writes or network; Docker cells for controlled tasks | **Monitored CLI runs are not sandboxed**; no containment on Windows or macOS. The app says so |
| C3 Untrusted content | Input cannot create permits; quoted messages need receipts | Not every encoding or social-engineering attempt is detected |
| C4 Protected configuration | Binary policy, protected paths, link checks on saves | Local account compromise, hooks, filesystem races |
| C5 Handoffs | Native one-hop Relay checks (digest, provider, worktree, revision, fresh slot) | Copied text in a human prompt needs its own consent |
| C6 Network and secrets | Offline denies all network; credential-shaped text quarantines a run | Monitored runs have full network; pattern checks can miss secrets |
| C7 Emergency stop | Pause epochs, worktree holds, process-group or job-object termination; checked by hand on Linux | Detached descendants are not proven dead |
| H1 Incidents and quarantine | Sensitive prompts, rejected handoffs, malformed streams and limits quarantine a slot; holds persist | Review needed before release |
| H2 Resource limits | Run time, output and line caps; Linux isolated rlimits; optional memory ceiling | No disk, network or spending limit; time and output caps not exercised by hand |
| H3 Recovery | Version-checked saves and editor checkpoints | No automatic Git reset |
| H4 Audit | SHA-256-linked journal, owner-only, no prompt bodies; tampering detected (checked by hand); checkpoint in the OS key store detects a rewrite or rollback (unit tests; Linux desktop against a stand-in Secret Service) | Not anchored outside this computer; the Windows and macOS key-store code is compiled (Windows locally, macOS in CI) but not run; detection, not prevention |
| H5 Identity and provenance | Native launch IDs and child pipes | Provider account identity stays with the CLI |
| H6 Testing | Native adversarial fixtures, sandbox CI job | No live-account tests |
| H7 Dependencies and retries | No automatic retries; quarantine blocks the slot | No general workflow graph |

Guardian's enforcement does not depend on a model's judgment; screening is fixed-rule and every
operation still needs native approval.

## Test results

On `feature/assurance` at the time of writing:
- **Locally:** all gates pass: lint, typecheck, Vitest (239), knip, build, rustfmt, clippy (Linux and the Windows target), `cargo test` (270), whitespace and assurance tests. The accessibility gate passes on 27 views.
- **CI, first run of #68:**
  - baseline, frontend (including the accessibility gate), security and sandbox passed;
  - desktop on Linux and macOS passed, including the new macOS launch check;
  - Windows failed in the GDB test (cause and fix below). After the fix, Windows native and desktop passed on #59 and #68.
- **CI fixes made during §40, both now on every stack branch:**
  1. On macOS, the LLDB test's temporary folder is reached through a symlink, and LLDB matches breakpoints by the recorded path. Fixed in the test, which now uses the real path as the app does.
  2. On Windows, the canonical (verbatim, `\\?\`) repository root made a debugger's reported source paths fail to map, so the editor lost the frame's file. This was a real product bug, and the debugger now compares paths as Windows resolves them.

## Remaining blockers

- Independent review (§42): see "Not verified for the redesign" above. Merging is done.
- Signing, releases, website hosting: each needs your decision or purchase. Auto-update needs only your release key (DISTRIBUTION.md, Updates).
- Entitlements and billing: need your decisions; must not go live without approval.
- Containment on Windows and macOS: no enforceable mechanism found for monitored CLIs.

## Actions you need to take

1. **Decide on a light theme and on the classic layout** (above).
2. **Choose code signing:** a Windows certificate and an Apple Developer ID (both paid).
3. **Create the updater key pair:** store the private key as the secret `TAURI_SIGNING_PRIVATE_KEY` and the public key as the variable `SPECTRA_UPDATER_PUBKEY` (DISTRIBUTION.md, Updates). Updates are built; this switches them on.
4. **Choose website hosting and a domain**, or decide not to publish yet.
5. **Decide the subscription model**: where entitlements come from and the default tier.
6. **Run Spectra on your Windows PC**, in a disposable repository and a separate account or virtual machine:
   - one Spectra-managed run with your signed-in Claude Code, and one with Codex;
   - OS notifications;
   - two monitors at different scales;
   - the installers.

   These use your sign-in and may cost provider usage, so they need you.
7. **Optionally, a successful reviewer request:** give a second GitHub account access to `spectra-pr-test` (push and create-PR are now verified there). Delete the repository when you no longer need it.
