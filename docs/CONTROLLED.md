# Guardian Phase II · supervised cloud review

Baseline f42c49d3f1327fa6b1b783aac116a359cfd6b462 contains Relay #10 and Guardian #11. At inspection there were no newer PRs. This is a narrow Controlled Execution profile. Only the **Observer** action is implemented with human supervision. Controlled, Collaborative and Delegated autonomy remain unavailable. Do not use Monitored as a fallback. It runs with your account privileges.

## Trial procedure

Keep this disabled on production systems. For an isolated desktop trial use a clean OS account, a disposable worktree and a patched system curl with standard trusted TLS roots. Create an empty regular file named `controlled.enabled` beside guardian-v1.log under the app local data directory for dev.spectra.desktop (LocalAppData on Windows, Library/Application Support on macOS, XDG data home on Linux). Remove the marker to disable new requests. Stop existing transfers separately.

Open Mission Control → Agent Guardian → Cloud excerpt review with Monitored turned off. Paste at most 768 ASCII bytes of approved material. The native dialog shows the actual JSON excerpt and destination. Reject unexpected, incomplete or sensitive requests. The app adds a fixed correctness review instruction. Select only a dedicated low-limit API key file outside all repositories using the native picker. Restrict access to your account (0600 on Unix, private ACL on Windows). Never use subscription/session tokens. A successful request costs money. Check account limits first. No live verification or spending guarantee is implied.

The model sees no automatic file context. It cannot name tools, launch local code, obtain credentials, change policy, modify files, delegate or publish. All origins including pasted repository, web, GitHub and agent text share the lowest trust level. Detection is heuristic. Even undetected instructions only produce inert text. Never run suggested commands blindly. No data goes into the editor automatically. Inspect and apply changes manually via the version-checked editor. Use its checkpoint preview before saving recovery changes. There is no agent filesystem rollback or remote undo.

Check active IDs and latest local receipts in Guardian. Stop one run, the worktree or all agents. Verify process exit and provider activity separately. Stop cannot recall transmitted bytes or cancel remote billing. After a hold inspect logs, worktree and account, verify processes independently, then choose Review and release holds and confirm natively. No automatic restart. A persisted hold displays as paused even after detailed in-memory incident information expires.

## Decision and evidence

Reviewed [MXC at 6ed7dd9](https://github.com/microsoft/mxc/tree/6ed7dd96129b1acce9abcf612a353e5ef93cf20c), including src/mxc-sdk/src/policy/network.rs and docs/backends. The Rust SDK is a plausible future launcher. Windows process and isolation sessions require specific patched Windows 11 builds (see process-container/os-version-support.md). Verify filesystem mappings, network and descendant teardown on matching dedicated hosts before distribution. Seatbelt's cooperative proxy approach cannot establish equivalent destination control on macOS. Linux Bubblewrap provides namespace isolation but opening the network for CLI authentication defeats the offline policy. LXC and VM options add runtime, image, privilege, credential provisioning and startup costs. No comparative benchmarks or runtime MXC verification. Job objects or process groups alone do not restrict files or outbound destinations.

Instead use one trusted OS curl process and no local untrusted runtime. Only /usr/bin/curl or C:\Windows\System32\curl.exe, fixed working directory, cleared environment, no curlrc, redirects, proxy or retries. TLS trust relies on the OS and curl distribution. A native picker supplies the key via a private pipe to the HTTP client. No key in arguments, renderer, receipts or request body. This assumes trusted system paths, key directory, local OS account and TLS roots. Other same-user processes including unmanaged tools can read private files or replace local state. Do not use alongside untrusted software. A compromised provider sees submitted content. Destination controls do not prevent retention or disclosure by the provider.

| Control | #11 | Current enforcement and remaining gaps |
|---|---|---|
| C1 | Launch permits | Partial. Single-use exact payload and session admission. Only share and report, no CLI tool mediation. |
| C2 | Linux Offline | Partial. Cloud has zero local model tools. Windows and macOS CLI isolation unsupported. |
| C3 | Relay envelope | Partial. Structured untrusted excerpt, obfuscation filters, inert output. Encoding detection incomplete. |
| C4 | Compiled policy | Partial. Broker has no policy mutation path. Marker is local opt-in only. Same-user changes possible. |
| C5 | One hop | Partial. No cloud Relay receipts, resume or delegation. Multi-hop disabled. |
| C6 | Offline deny | Partial. Fixed TLS origins and native sharing consent. No arbitrary CLI egress control. |
| C7 | Stop scopes | Partial. Registered HTTP process uses same stop gate. Detached CLI descendants unverified. |
| H1 | Volatile incidents | Partial. High severity worktree hold replayed by canonical root ID. Renaming a root or losing both files can evade it. |
| H2 | Stream and Linux caps | Partial. Four cloud admissions/minute per app, 90s transfer, 128 KiB response, 1024 output tokens, shared capacity, no retry. No host-wide accounting, queue or dollar cap. |
| H3 | Editor checkpoints | Unchanged partial. No cloud writes. CLI modifications lack checkpoints. |
| H4 | Linked log | Partial. Atomic adjacent head detects valid-prefix rollback across restarts. Sealed segments replay holds. No independent signing key or external anchor. |
| H5 | Pipe provenance | Partial. Per-request pipes, HTTPS and separate API identities. No remote account attestation. |
| H6 | Core and OS fixtures | Partial. Added controlled.rs and restart tests. Live keys and platform runtime trials outstanding. |
| H7 | Independent runs | Partial. Stop all runs sharing a quarantined worktree, reject new admissions, preserve other active roots. No arbitrary task graph. |

The head migrates existing history on first open. Use one app instance. At 1 MiB the journal seals a numbered guardian-v2-N.log segment before the next append. Eight archives are retained without automatic deletion. The active log, segments and head cannot be committed atomically together. On mismatch, storage failure or exhaustion stop work, preserve the full directory and verify against a trusted backup. Restore only a verified consistent set offline. Deleting all files loses holds. Local logs are evidence within this threat model only. Separate signing hardware or externally anchored receipts would need provisioning, explicit consent and an independent latest checkpoint.

## Provider and verification boundaries

| Target | Interface and limits |
|---|---|
| Codex | Existing codex exec CLI retains provider permissions and login. Separate [Responses](https://platform.openai.com/docs/api-reference/responses/create) trial uses api.openai.com, gpt-5.2-codex, API bearer key, store false. |
| Claude Code | Existing claude -p retains provider permissions and login. Separate [Messages](https://docs.anthropic.com/en/api/messages) trial uses api.anthropic.com, claude-sonnet-4-6, x-api-key. |

No CLI account is reused. For each API test only synthetic envelopes in CI. Verify current model availability, retention policy, pricing and key scope separately. All tiers share the same restrictions and existing local capacity choices.

Run `cargo test --locked --workspace` in src-tauri on all three OSes via existing assurance. Core tests controlled.rs and guardian.rs cover request construction, option injection, role and tool rejection, replay, capacity, quarantine and rollback of audit history. Run `cargo test --locked -p spectra-core --test offline_probe -- --ignored` on Linux with Bubblewrap and user namespaces. On dedicated hosts verify native cancel, missing marker, bad credentials, pause during picker, OS client absence and no fallback. Only after separate approval test a paid public excerpt with a restricted test project, inspect provider usage, stop during transfer and verify process exit. Packaging success alone cannot verify network or sandbox behavior.

## Supervised coding tasks

See [isolated coding and Windows verification](EXECUTION.md) for opt-in Claude Code and Codex Python tasks. This path returns an unsaved editor diff. It is separate from cloud excerpt review and uncontained Monitored CLI sessions.
