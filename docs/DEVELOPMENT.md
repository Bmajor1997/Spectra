# Development

## Prerequisites

* Rust (stable, ≥ 1.80) and Node 22 with npm.
  On Windows PowerShell, if `npm` is blocked by the execution policy, use `npm.cmd`
  or run `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` once.
* Windows: WebView2 (preinstalled on Windows 11) and the MSVC build tools.
* Linux: `libwebkit2gtk-4.1-dev libgtk-3-dev libsoup-3.0-dev librsvg2-dev libayatana-appindicator3-dev`.

## Commands

```sh
npm ci
npm run tauri dev              # desktop app (Vite on 127.0.0.1:1420)
npm run app -- <repo>          # desktop app, opening a repository on launch

# The Cargo workspace root is src-tauri/ (shell + crates/spectra-core + crates/spectra-agents).
# default-members covers every crate, so these match CI exactly:
cd src-tauri
cargo fmt --all -- --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked
cargo audit
cd ..

npm audit --audit-level=high
npm run check
```

## Browser development against real repositories

```sh
cargo build --release --manifest-path src-tauri/Cargo.toml -p spectra-core --bin spectra-index
SPECTRA_DEV_REPOS="/path/a:/path/b" npm run dev   # ';' separator on Windows
# open http://127.0.0.1:1420/?repo=<name>
npm run e2e                                      # in another shell
```

The e2e smoke test (`e2e/smoke.mjs`) runs Chromium with SwiftShader WebGL
and writes screenshots + `results.json` to `test-results/e2e`.

`e2e/desktop.mjs` drives the built app itself on Linux and Windows, with stand-in agents. On Linux it needs
`webkit2gtk-driver` and `xvfb`. On Windows it sets a policy of the machine, so it only runs in CI. A last argument runs only the journeys whose name contains it.

```sh
npm run tauri -- build --debug --bundles deb
dbus-run-session -- xvfb-run -a -s '-screen 0 1400x900x24' node e2e/desktop.mjs src-tauri/target/debug/spectra
```

## Headless indexer

```sh
src-tauri/target/release/spectra-index stats <repo>   # summary + timings
src-tauri/target/release/spectra-index scene <repo>   # scene JSON
```

## Branching

`main` is the protected integration branch. Work happens on dedicated
branches in separate worktrees (e.g. `git worktree add -b feature/x ../Spectra-wt-x`).
Never merge unreviewed or failing changes; never bypass CI gates.

## App icon

`src-tauri/icons/emblem.svg` is the source of the app icon: the orbital emblem on an Obsidian tile. After changing it, render a 1024 px PNG (any SVG renderer; a headless browser screenshot works), then:

```sh
convert icon1024.png -resize 512x512 src-tauri/icons/icon.png
convert icon1024.png -define icon:auto-resize=256,128,64,48,32,24,16 src-tauri/icons/icon.ico
```

`icon.ico` holds every Windows size, so the taskbar and Explorer do not scale one bitmap.
