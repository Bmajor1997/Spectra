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

## Updates

Spectra can update itself through Tauri's updater, from this repository's
GitHub Releases, once you create the release signing key. Until then every
build says, under Settings › Updates, that it has no release key and cannot
update itself, and it never contacts an update server.

**How it works**
- **Only when asked.** Settings › Updates › **Check for updates** asks the
  server for a newer version; nothing is downloaded.
- **Source.** `https://github.com/<repo>/releases/latest/download/latest.json`,
  which GitHub serves from the newest *published, non-pre-release* release.
  Drafts and pre-releases are never offered.
- **Install.**
  - **Install and restart** asks for a native confirmation first.
  - It is refused while agent runs or checks are active, because installing
    closes Spectra and ends them.
  - It is also refused while files have unsaved editor edits ("N files have
    unsaved changes in the editor…"), which would be lost; save or discard
    them first. The offer stays.
  - Both are checked again after the dialog and the download, in case a run,
    check or edit started meanwhile; the download is then kept for later.
  - Before installing, Spectra waits for the webview's pending saves
    (conversation history, notifications), then exits through its normal
    shutdown and restarts.
- **Verified before it is installed.**
  - The download must be signed by your release key; the public half is
    compiled into the build.
  - The version recorded inside the signature must match the version the
    server announced (`requireSignedVersion`). A tampered `latest.json` cannot
    pair a new version number with an older signed release.
  - Updates are fetched over HTTPS only, with the operating system's own TLS
    and certificate store (SChannel, Security.framework, OpenSSL).
- **Release notes.** They come from the server and are shown as plain text,
  shortened, with control characters removed.
- **No webview access.** The webview has no updater permission; only
  Spectra's three native commands use it.

**What you do (once)**
1. Create the key pair on your own computer: `npx tauri signer generate -w ~/.tauri/spectra-updater.key`.
   Keep the private key and its password safe. Without them no update can be
   signed, and builds already installed can only trust that key.
2. In the GitHub repository settings:
   - Under **Environments**, create `release`. Limit it to the `main` branch
     and add yourself as a required reviewer.
   - In that environment, add the **secret** `TAURI_SIGNING_PRIVATE_KEY` (the
     private key file's contents) and, if you set one,
     `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. Do not add them as repository
     secrets: a workflow changed on any branch could read those.
   - Add the **variable** `SPECTRA_UPDATER_PUBKEY` (the `.pub` file's
     contents).
3. Run the release workflow, check the draft, then publish it as a normal
   (not pre-) release when you choose.

The release workflow:
- runs only on `main`, for a commit whose Required assurance passed;
- builds without the private key. The key is given only to a separate job,
  on a fresh runner that never checks out or builds the project (no Vite
  plugins or Cargo build scripts ran there) and installs only the Tauri CLI,
  from the lockfile in `.github/signer` that pins every package by hash. That job signs each update package, bound to the release version;
- packs the macOS update package without extended attributes or AppleDouble
  entries, and checks that every entry is inside the app bundle;
- with the key, signs the update packages (Windows NSIS and MSI installers,
  macOS `.app.tar.gz`, Linux AppImage and `.deb`) and adds `latest.json` to
  the draft. Each package is listed under its installer kind
  (`windows-x86_64-msi`, `linux-x86_64-deb`, …), so an install is only ever
  offered its own kind of package;
- without the variable, builds as before and signs nothing;
- with the variable but no key, fails in the signing job and makes no draft.

**Verified**
- **Unit:** release notes are plain and short; the default source is this
  repository's published releases. The `latest.json` step was run on sample
  files.
- **Linux desktop under Xvfb** (repeated after switching to the OS's TLS; the
  results were the same):
  - a dev build with a throwaway key, against a local HTTPS server (its
    self-signed certificate allowed for that run only), found 0.1.1, with
    escape characters stripped from the notes;
  - **Cancel** in the confirmation kept the offer;
  - a `latest.json` announcing 0.1.2 with 0.1.1's signature was refused: "The
    update was signed for version 0.1.1 but the update endpoint announced
    version 0.1.2";
  - the genuine 0.1.1 package passed its signature check and was then refused
    as "invalid updater binary format", because the test file was random bytes
    and not an AppImage; nothing was replaced.
  - after a refused download, the offer is withdrawn: check again.
- **Not verified:** a real install and restart, on any platform. That needs a
  published release signed with your key.
- **Not tested:** the refusal while agent runs or checks are active, the
  refusal with unsaved edits on a real update (its message is unit-tested), the
  save flush before installing, and the signing job on GitHub's runners.

## Not done, and why

| Item | Status |
|---|---|
| **Code signing** | Not done: it needs a code-signing certificate (Windows; Authenticode, ideally EV) and an Apple Developer ID (macOS), both paid. Unsigned builds warn in SmartScreen and Gatekeeper. Signing will plug into `bundle.windows.certificateThumbprint` / `signCommand` and the macOS signing identity once you approve the purchase |
| **Automatic updates** | Built, waiting for your release key: see [Updates](#updates). Until the key is set, builds say they cannot update themselves |
| **Publishing releases** | Not done: needs your authorization for each release. GitHub Releases is the intended channel for development and beta builds |
| **Website** | Static files in `website/`, not deployed. Hosting and a domain need your approval |
| **macOS and Linux beyond the above** | Not done: the configuration keeps their bundle targets; they are not signed, notarised, or exercised beyond the Linux checks |
