# Individual Relay implementation gap matrix

## Native enforcement update

See [Guardian](GUARDIAN.md) before enabling live providers. A handoff references a completed native run. The child reader retains digests of up to 64 responses per eligible run across 64 recent successful direct runs. The native cap is eight deliveries per process. The UI may restrict it further. Reloading the renderer does not clear native controls.

Baseline 5a367fe45fc708e3ffc1c8128c447686132eac92 includes #5, #6 and #7. At inspection #8 was open. Keep its workflow, indexer, scene tests and startup probes separate.

| Requirement | Existing implementation | Evidence | Gap | Change needed | Concurrent overlap |
|---|---|---|---|---|---|
| Independent agents | CLI streams, slots and provider registry | Parser and conversation tests | No consented cross-session delivery | Route selected output through registry | None identified |
| Oversight | Transcript, stop per run | CLI argument tests | No global dispatch lock or decision record | Native interlock and local assignment history | Desktop smoke in #8 |
| Summaries | Raw messages and activity | Conversation tests | No concise provenance | Derive from assignments and run IDs | None |
| Live panels | Monaco, drafts, polling | Store and save tests | Fourth file displaces first | Responsive grid and expansion | None |
| Provider breadth | Two CLIs and ACP transport | Parser fixtures and SDK peer | No authenticated additional peer | Verify before enabling | None |
| Git and editor | Whole files, worktrees, remote guards, launcher | Temporary Git fixtures | Single changes (hunks) stage and unstage through Guardian (#22); no authenticated external buffer channel | Isolate future native changes | #8 tests interop |
| Visualization | Spatial activity and diagnostics | Scene tests | Startup evidence pending | Reuse existing effects | #8 owns regression gates |

## Local operation

1. Open a trusted worktree and a managed session. Check CLI settings and billing first. Every Send requires a native confirmation. Cancel if any part of the prompt is obscured or unexpected.
2. On the newest completed response retained by Guardian choose Relay, a fresh slot of the other provider, a request type and a local objective. Preview the exact outgoing prompt. Deny and create a new request to change the recipient. The console can close without cancelling runs.
   After a stop, release or policy change, earlier answers can remain readable without Relay. Ask the source agent again for a fresh answer. Spectra checks the source again before submitting a handoff. Guardian still enforces the native hold if the evidence expires during dispatch.
3. Inspect the six questions, quoted content, session IDs and worktree. Approve once, then confirm in the native dialog. Only the chosen response and developer request are forwarded. The recipient independently has access to whatever its own CLI permits. Never forward confidential text.
4. Open the recipient or expand Mission Control history. Compare source and destination turns, event IDs, times, reported commands and file references. Locate indexed paths in space. Check actual diffs and run verification separately. No summary service or background forwarding runs.
5. Stop a session or use Stop all agents across worktrees. Inspect interruption reports and check the processes. Resume dispatch requires native confirmation. No restart, rollback or external session control. Use a fresh assignment for recovery.

## Confidence and boundaries

| Acceptance | Evidence and residual work |
|---|---|
| 1–2, 19, 21–23 | Existing scene, editor and Git paths retained. Layout unit coverage includes 1/2/3/4/6/8/12. Four Monaco editors tested with expand and restore in Chromium. Larger grids scroll at a 420 by 280 minimum per tile. Each mounted editor still polls and consumes memory. No many-editor performance guarantee. |
| 3–6, 12, 15–16 | Provider tests and Relay store test with a controlled bridge. Same repository and revision, original completed message, one unused destination, fresh context, one concurrent Relay, no forwarding the recipient run. Normalized repeats and attempts bounded across slots. Explicit human sends remain separate. No authenticated live pair. |
| 7–11 | Deterministic questions use the request, reason, workspace and reported run state. Technical approaches remain unverified. Inspect the referenced transcript for content. Retention is in memory, at most 600 entries per conversation and 100 Relay requests per renderer. Older evidence can expire. No durable audit trail or semantic consensus inference. |
| 13–14, 17–18 | Native dispatch interlock and revision check. Two separate two-minute windows for preview and native confirmation. Repeated pause invalidates older resume and start tickets. Interrupt signals are best effort. Test multi-process cancellation on each OS before relying on it. No subscription gate. |
| 20, 24 | See INTEGRATIONS and INTEROP for providers. Desktop builds do not verify real authentication, Windows agent behavior, external editor launches or billing. |
| 25 | Individual local supervision only. No changes to the README roadmap. |

Relay allows 0/1/2/4/8/16 attempts per renderer, default 8. Changing the limit revokes pending previews. An approved attempt can consume budget even if cancelled or blocked later. A blocked request cannot be replayed. Review the reason, refresh stale workspaces and start a new request. Reloading clears renderer controls and the full in-memory records; the desktop app keeps a read-only record of each decision (no quoted response or prompt) under Mission Control, see FEATURE_STATUS.md. The native stop lock lasts until explicitly resumed or the desktop process exits. Prompting an agent for a report does not constrain tool execution. No provider is advertised as enforcing Observer, Controlled or Delegated autonomy. Tool approval, protected files, per-directory controls, deployment, spend and external-process boundaries still require provider or OS enforcement.

## Remaining work

Keep PR #8's startup probes separate. Before enabling further autonomy require a tested provider permission channel, read-only containment and negative write tests. Verify two authenticated CLIs, multi-slot resume, failed authentication and stop in disposable worktrees with approved accounts. Test dirty files, uncommitted changes and branch switches. The revision check cannot detect all concurrent edits. No hunk staging, worktree removal, remote write test, authenticated external editor events, watcher, persisted replay, debugger adapter, local model or general chat integration added. Existing Git operations, saved-file polling, ACP transport and diagnostic paths remain in place.

## Local verification

Build the release indexer before npm run test:ci as in INTEROP. Run npm run lint, npm run typecheck, npm run deadcode and npm run build. Run cargo fmt --all -- --check and cargo test --locked -p spectra-core -p spectra-agents in src-tauri. The gate unit test also runs standalone with rustc --edition 2021 --test src/interlock.rs. Run the full desktop suite on a provisioned host. Synthetic Linux benchmark with SPECTRA_BENCH_SIZES=100,1000,10000 and npm run bench measured indexer wall times of 9, 34 and 317 ms in one run. These are observations only.

## Guardian Phase II

See [Controlled Execution](CONTROLLED.md) for the disabled-by-default cloud excerpt review, persistent worktree holds and audit recovery. API reports cannot enter Relay or execute tools. Monitored CLI sessions remain uncontained.

## Supervised coding tasks

See [isolated coding and Windows verification](EXECUTION.md) for opt-in Claude Code and Codex Python tasks. This path returns an unsaved editor diff. It is separate from cloud excerpt review and uncontained Monitored CLI sessions.
