# Supervised coding in a disposable workspace

Baseline a65fcc26a481b37e6fbea6d8cc309b46d58855b2 contains Relay #10, Guardian #11 and cloud excerpt review #12. These are distinct interfaces. The coding path is experimental and disabled by default. Only Claude Code and Codex are in scope. The provisioned CLIs are Linux binaries inside a Linux container. Windows host CLI installations remain available separately for explicitly uncontained Monitored sessions.

## Windows preflight and verification

Use a trusted, disposable Windows development account. Review and run `./scripts/guardian-windows.ps1` in PowerShell to report OS build, tools and sign-in command exit codes. The script prints no account response and initiates no prompts to a provider. Check missing tools and provider sign-in separately. Host session credentials do not transfer into the container.

The target is x64 Docker Desktop in Linux container mode with the standard Program Files installation, dockerDesktopLinuxEngine named pipe and cgroup v2. On Linux require a trusted local daemon at /var/run/docker.sock. macOS needs the standard socket and /usr/local/bin/docker with a compatible image. Windows containers, remote daemons, rootless engines without resource controllers and alternative contexts are unsupported. Do not change enterprise settings or grant daemon access to agents. The trusted shell itself requires daemon access. Use a dedicated VM if that privilege is unacceptable. No installation, service or firewall settings change automatically.

From a clean trusted checkout, with Docker already authorized, run:

```powershell
docker build --network=none -t spectra-cell-test assurance/cell-fixture
$env:SPECTRA_TEST_IMAGE = docker image inspect spectra-cell-test --format '{{.Id}}'
cargo test --locked --manifest-path src-tauri/Cargo.toml -p spectra-core --test cells -- --ignored
cargo test --locked --manifest-path src-tauri/Cargo.toml --workspace
docker build -t spectra-guardian-local scripts/guardian-image
docker image inspect spectra-guardian-local --format '{{.Id}}'
```

Stop at any error. The fixture verifies two-way CLI frames with synthetic peers and a separate Python test process. The second build verifies versions with networking disabled after fetching pinned artifacts. On Linux with Bubblewrap, `bash scripts/guardian-probe.sh /absolute/path/to/claude /absolute/path/to/codex` drives standalone Linux CLIs through synthetic Read, Edit and command responses in disposable namespaces. No live account or model. The required sandbox job exercises both layers. This does not verify a paid provider transaction.

Do not enable real access until isolated tests, Docker cleanup, vendor compatibility, data classification and spending are independently approved. For a controlled trial only, place the exact reviewed local image ID including sha256 prefix as ASCII in guardian.image alongside guardian-v1.log in Spectra app-local data. Do not select the synthetic peer image. Remove the marker to disable new tasks. The external key file procedure in [cloud review](CONTROLLED.md) applies. No cloud excerpt marker required. An independent low-limit API credential and explicit permission to incur charges are required. Never copy consumer session tokens. Provider retention and billing still apply.

## Operator workflow

Select a slot in Mission Control. With Monitored off, open a clean, saved, cleared Python file of at most 16 KiB with self-contained unittest tests. Choose **Controlled task**, enter the objective and inspect the native destination, root, version, path and budget. Reject unexpected requests. The entire file becomes task.py on private temporary storage. Only this copy can be edited. Container commands can operate within the image and temporary storage. There is no mount of the repository, Docker socket, key, user profile or Git metadata. The model endpoint receives CLI context including the file, objective and tool results. The CLI can transmit arbitrary material from this isolated workspace to the approved provider within the request budget. Detection cannot establish that every byte is safe.

Claude Code edits the copy via Read and Edit. Codex runs read-only with no forwarded tools and returns a structured replacement. The worker applies only the replacement field to task.py. The separate namespace probe tests CLI command execution independently.

After editing, Spectra runs Python unittest discovery in a new container without a model channel. Success records only an exit result. The candidate controls Python execution and may modify or subvert its own tests. Independently verify the diff and run trusted tests before integration. A changed editor or stale file prevents automatic adoption. The agent never saves to the host. A human must inspect and approve Save. The native confirmation identifies an exact match among the last 32 proposals by workspace, path, original version and candidate digest. Matching is evidence of identical content, not proof of authorship. The last eight saves have in-memory preimages. Compare previous local save loads a version-matched draft for review. No reset, remote rollback or durable source archive.

Use Guardian's run, worktree or global Stop. Cancellation interrupts attached processes. The native supervisor removes by full container ID and queries the daemon to verify absence. Normal exit waits for cleanup and requests a retry on incomplete verification. If indicated, inspect Docker Desktop and verify the specified ID before retrying. A stalled create can leave an unstarted container. Forced host termination, daemon failure, unrelated processes and already sent model requests are outside this guarantee. A failed task holds its worktree. Verify Docker state, local edits and usage before human release. No implicit restart.

## Decision and control matrix

The earlier [MXC assessment](CONTROLLED.md) remains relevant. No developer Windows build was visible. Linux containers give the two CLI adapters a common ephemeral filesystem and externally controlled networking without Windows build-specific MXC prerequisites. Job objects alone cannot constrain file or destination access. The Docker daemon, Linux kernel, approved image, host OS account and native binary are trusted. A compromised privileged host can change policy or audit files. Docker Desktop adds installation, virtualization and memory overhead. Neither native Windows process sandboxing nor on-host restricted CLI mode is claimed.

| Control | Before | Current evidence and limit |
|---|---|---|
| C1 | Launch and excerpt permits | Partial. Single-use native task binds slot, root, revision, source, goal and image. No host commands, Git, deployment or writes from the worker. No fine-grained control over in-container commands. |
| C2 | Offline Linux | Partial. Read-only root, temporary work and home, unprivileged UID, no host mounts, capabilities or external interface. Separate test container. Requires verified daemon and kernel. |
| C3 | Heuristics | Partial. All file and CLI content untrusted. Typed frames, bounded sizes and no path supplied by the model. Human diff review still essential. |
| C4 | Compiled policy | Partial. Worker cannot access marker or journal. Alias checks on source. Same-account tampering and host filesystem races remain possible. |
| C5 | One-hop Relay | Partial. No delegation or cross-slot reuse from controlled tasks. CLI Relay remains a separate reviewed one-hop path. |
| C6 | Excerpt broker | Partial. CLI loopback requests cross private pipes. Native client supplies credentials only to fixed HTTPS endpoints and strips unsupported fields. No general encrypted traffic inspection. |
| C7 | Registered processes | Partial. Cancellable client, bounded create and cleanup, full ID removal and verification on normal shutdown. Forced termination unresolved. |
| H1 | Persistent hold | Partial. Failed controlled runs use existing persistent high-severity holds. Root changes and same-user state replacement remain risks. |
| H2 | Per-run caps | Partial. 768 MiB, one CPU, 48 processes, 32 MiB each work and tmp, 200s watchdog, six requests, 2048 output tokens per call. No dollar cap or fleet-wide scheduler. |
| H3 | Editor history | Partial. Separate tested draft, exact match to agent run and version-checked human recovery. No persistent autonomous rollback. |
| H4 | Segmented local log | Partial. Assignment, transfer, draft and checkpoint intent receipts. No independent signing or remote anchor. |
| H5 | Pipe identity | Partial. Dedicated pipes per fresh assignment, native key picker. Provider account identity remains unverified. |
| H6 | Synthetic suites | Partial. New concurrent admission, path, real CLI synthetic replies, Docker limits, test failures and cancellation checks. No personal desktop evidence. |
| H7 | Worktree holds | Partial. Exclusive controlled worktree, other roots stay available. No multi-hop graph or autonomous retries. |

Observer excerpt review and Supervised coding are separate actions. Controlled, Collaborative and Delegated autonomy are disabled. The renderer has no autonomy grant field. Capacity stays 1, 2, 3 or 6 instances including repeated providers on distinct worktrees. Teams and Enterprise retain the same safeguards. No entitlement checks or additional billing functionality.
