# Desktop distribution (master brief §37)

Spectra is a desktop app built with Tauri. End users install a package. They do **not**
need Rust, Node.js or any build tool to run it.

## What a user needs to run Spectra

| Platform | Package | Runtime requirements |
|---|---|---|
| Windows 10/11 (x64) | `Spectra_<version>_x64_en-US.msi` (per machine) or `Spectra_<version>_x64-setup.exe` (NSIS, per user, no administrator rights) | Microsoft Edge WebView2 Runtime. It ships with Windows 11 and current Windows 10. If it is missing, the installers download Microsoft's WebView2 bootstrapper (Tauri's default); that path has not been exercised here, because CI runners already have WebView2 |
| Linux (x86-64, Debian/Ubuntu) | `Spectra_<version>_amd64.deb`; an AppImage from the release workflow | `libwebkit2gtk-4.1-0`, `libgtk-3-0`, `libayatana-appindicator3-1`. The package declares these, and `apt` installs them |
| macOS | `.app` / `.dmg` from the release workflow | Built in CI only; not run or verified, and not notarised |

**Optional tools Spectra uses when present.** Spectra installs none of them:

- **`git`:** source control, worktrees.
- **Agent CLIs:** Claude Code (`claude`) and Codex (`codex`), signed in with your own accounts.
- **Bubblewrap and `prlimit`:** Guardian's offline profile, Linux only.
- **Language servers:** Pyright, rust-analyzer, gopls, clangd.
- **Debuggers:** debugpy, GDB, LLDB, Delve, js-debug with Node.js.
- **`gh`:** GitHub status.

Each feature says when its tool is missing.

## What a developer needs to build Spectra

Rust (stable, MSVC on Windows), Node.js 22 and npm, and on Linux the WebKitGTK development
packages listed in [DEVELOPMENT.md](DEVELOPMENT.md). These are **development
prerequisites only**.

## Installation, upgrade and uninstallation verification

Assurance CI checks every pull request:

| Platform | Script | What it checks |
|---|---|---|
| Linux (`ubuntu-24.04`) | `scripts/verify-install-linux.sh OLD.deb NEW.deb` | Install, upgrade and uninstall (details below) |
| Windows (`windows-latest`) | `scripts/verify-install-windows.ps1` | The same three steps, for the MSI and for the NSIS setup (details below) |

The Linux script checks:

- **Install of the current version:**
  - the package version is right;
  - `/usr/bin/spectra` and the desktop entry exist;
  - no unresolved libraries;
  - `dpkg --verify` passes;
  - the installed app shows its window under Xvfb.
- **Upgrade to the next patch version (a second build):**
  - the version and binary change;
  - a file in the user's data folder survives;
  - the window shows again.
- **Uninstall:**
  - every packaged file is removed;
  - the user's data is left in place.

The Windows script checks, for the MSI (per machine, `msiexec /qn`) and then the NSIS setup
(per user, `/S`):

- **Install:**
  - exactly one uninstall entry, with the right version;
  - the right file version on `spectra.exe`;
  - the installed app shows its main window.
- **Upgrade:**
  - one entry, at the new version;
  - the binary changed;
  - user data kept;
  - the window shows again.
- **Uninstall:**
  - no entry or executable left;
  - user data kept.

Both checks build in debug mode (CI time). The release workflow builds release mode, which
these scripts have not checked.

**Verified locally (Linux container, December 2026).** `verify-install-linux.sh` passed
with Spectra 0.1.0 → 0.1.1 debug packages. The Windows script runs only in CI; see the
pull request's Assurance run for its result.

**User data is never removed by uninstalling.** Spectra's data folder is
`dev.spectra.desktop` under:

- `%LOCALAPPDATA%` on Windows;
- `~/.local/share` on Linux;
- `~/Library/Application Support` on macOS.

It holds Guardian's journal, the activity timeline and window state. Delete it by hand to
remove everything.

## Release integrity

`.github/workflows/release.yml` (**Release (draft)**) runs only when someone with write
access starts it with a tag that matches the app version. It:

1. builds release installers on Windows (MSI, NSIS), macOS (app, dmg) and Linux (deb,
   AppImage);
2. writes `SHA256SUMS` for every file;
3. creates GitHub build provenance attestations (Sigstore) for each file;
4. creates a **draft pre-release** with the files and checksums.

The workflow never publishes. A person reviews the draft and publishes it on GitHub. It has
not been run.

To check a download:

```sh
sha256sum -c SHA256SUMS --ignore-missing      # Windows: Get-FileHash <file>
gh attestation verify <file> --repo <owner>/Spectra
```

## Not done, and why

| Item | Status |
|---|---|
| **Code signing** | Not done: it needs a code-signing certificate (Windows; Authenticode, ideally EV) and an Apple Developer ID (macOS), both paid. Unsigned builds warn in SmartScreen and Gatekeeper. Signing will plug into `bundle.windows.certificateThumbprint` / `signCommand` and the macOS signing identity once you approve the purchase |
| **Automatic updates** | Not done: Tauri's updater verifies updates with a minisign key pair. The private key must be generated and kept by you (as a repository secret), and the update endpoint would be GitHub Releases. Until then, users upgrade by installing a newer package, which the checks above verify |
| **Publishing releases** | Not done: needs your authorization for each release. GitHub Releases is the intended channel for development and beta builds |
| **Website** | Static files in `website/`, not deployed. Hosting and a domain need your approval |
| **macOS and Linux beyond the above** | Not done: the configuration keeps their bundle targets; they are not signed, notarised, or exercised beyond the Linux checks |
