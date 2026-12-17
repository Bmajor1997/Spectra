# Development

## Prerequisites

* Rust (stable, ≥ 1.80) and Node 22 with pnpm.
* Windows: WebView2 (preinstalled on Windows 11) and the MSVC build tools.
* Linux: `libwebkit2gtk-4.1-dev libgtk-3-dev libsoup-3.0-dev librsvg2-dev libayatana-appindicator3-dev`.

## Commands

```sh
pnpm install
pnpm tauri dev                 # desktop app (Vite on 127.0.0.1:1420)
pnpm tauri dev -- -- <repo>    # open a repository on launch

cargo test --workspace         # Rust unit + integration tests
cargo clippy --workspace --all-targets -- -D warnings
cargo fmt --all -- --check
pnpm typecheck && pnpm test    # TypeScript + Vitest (includes Rust contract test)
pnpm build                     # production frontend bundle
```

## Browser development against real repositories

```sh
cargo build --release -p spectra-core --bin spectra-index
SPECTRA_DEV_REPOS="/path/a:/path/b" pnpm dev   # ';' separator on Windows
# open http://127.0.0.1:1420/?repo=<name>
pnpm e2e                                         # in another shell
```

The e2e smoke test (`e2e/smoke.mjs`) runs Chromium with SwiftShader WebGL
and writes screenshots + `results.json` to `test-results/e2e`.

## Headless indexer

```sh
target/release/spectra-index stats <repo>   # summary + timings
target/release/spectra-index scene <repo>   # scene JSON
```

## Branching

`main` is the protected integration branch. Work happens on dedicated
branches in separate worktrees (e.g. `git worktree add -b feature/x ../Spectra-wt-x`).
Never merge unreviewed or failing changes; never bypass CI gates.
