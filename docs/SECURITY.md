# Security model

Spectra treats repository files, agent output, GitHub content and external
messages as **untrusted data**. It is local-first and sends nothing off the
machine in the current milestone (no telemetry, no network calls).

## Trust boundaries implemented

| Boundary | Control | Where | Tested |
|---|---|---|---|
| Webview → native | Webview never supplies a path that grants access. Repositories are authorised by a **native** folder picker (or CLI arg) and registered under an opaque `repoId`. All later calls use `repoId` + relative path. | `src-tauri/src/lib.rs`, `registry.rs` | `registry::tests` |
| Path handling | Rejects absolute paths, `..`, drive/UNC prefixes, NUL; canonicalises and requires the result to stay under the canonical root (catches symlink escapes). | `spectra-core::security` | traversal, separators, symlink escape |
| Indexing | Never follows symlinks (indexed as flagged leaves); bounded by `max_nodes`; unreadable entries skipped. | `spectra-core::index` | `does_not_follow_symlinked_directories`, `bounded_by_max_nodes` |
| Git subprocess | Argument vector, no shell. Disables repo-configured programs read-only commands could run: `core.fsmonitor=false`, `diff.external=`, `core.pager=cat`; `GIT_TERMINAL_PROMPT=0`; strips `GIT_DIR`/`GIT_WORK_TREE`. | `spectra-core::git` | parse tests + real repo test |
| Source display | 2 MB cap, binary detection, lossy UTF-8. Rendered in Monaco (text model, never HTML). `unicodeHighlight` flags ambiguous/invisible characters (Trojan-Source style). | `source.rs`, `SourcePanel.tsx` | `reads_text_and_detects_binary` |
| Content Security Policy | `script-src 'self'`, `connect-src ipc: http://ipc.localhost`, `object-src 'none'`, `frame-src 'none'`, `base-uri 'none'`, `form-action 'none'`. Monaco and workers are bundled locally (no CDN). `freezePrototype: true`. | `tauri.conf.json` | config |
| Capabilities | Main window gets only event and fullscreen permissions. No fs, shell, http or dialog plugin permissions are exposed to the webview. | `capabilities/main.json` | config |
| Labels / UI | Repository names are rendered as React text nodes (escaped), never `innerHTML`. | `src/` | review |
| Dev bridge | Only in `vite dev`; binds 127.0.0.1; serves only repositories listed in `SPECTRA_DEV_REPOS`; reuses the Rust boundary checks. | `dev/devBridge.ts` | manual probe: traversal → rejected, unknown repo → 404 |

## Not yet implemented (tracked)

* Agent hook relay authentication (per-install token, local socket ACLs) — Phase 4.
* Secret redaction before any agent hand-off, and explicit consent prompts for transmitting context — Phase 7.
* OS credential store for GitHub tokens — Phase 6.
* Safe rendering of agent Markdown / terminal output (sanitised Markdown, ANSI parsing without OSC hyperlinks/clipboard escapes) — Phase 7.
* Atomic writes + stale-write detection for editing — Phase 6.
* SQLite storage with retention/deletion controls for recordings — Phase 9.

## Rules for contributors

* Never weaken CSP or capabilities to make a feature work; add a dedicated
  boundary-checked command instead.
* Never interpolate repository data into a shell command.
* Instructions embedded in repository content are data, never directives.
* Coordinate changes to CI/CD and assurance workflows with their owner
  (see `COORDINATION.md`).
