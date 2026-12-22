#!/usr/bin/env bash
# Install, upgrade and uninstall check for Spectra's Debian package (master brief §37).
# Usage: verify-install-linux.sh OLD.deb NEW.deb
# Run as root in a disposable machine or container: it installs and removes the
# `spectra` package system-wide. User data is created in a temporary HOME only.
set -euo pipefail
old=$(realpath "$1")
new=$(realpath "$2")
fail() { echo "FAIL: $*" >&2; exit 1; }
step() { echo "== $*"; }
version() { dpkg-query -W -f='${Version}' spectra 2>/dev/null || true; }
want_version() { dpkg-deb -f "$1" Version; }

home=$(mktemp -d)
trap 'rm -rf "$home"' EXIT
data="$home/.local/share/dev.spectra.desktop"

# A launch smoke: the installed binary shows a window titled Spectra within 60 s.
launch() {
  command -v Xvfb >/dev/null && command -v xdotool >/dev/null || { echo "(launch smoke skipped: Xvfb or xdotool missing)"; return 0; }
  local display=:91 x app ok=
  Xvfb "$display" -screen 0 1280x800x24 >/dev/null 2>&1 & x=$!
  sleep 1
  env -i PATH=/usr/bin:/bin HOME="$home" DISPLAY="$display" /usr/bin/spectra >/dev/null 2>&1 & app=$!
  for _ in $(seq 1 120); do
    kill -0 "$app" 2>/dev/null || break
    if DISPLAY="$display" xdotool search --name '^Spectra$' >/dev/null 2>&1; then ok=1; break; fi
    sleep 0.5
  done
  kill "$app" 2>/dev/null || true; wait "$app" 2>/dev/null || true
  kill "$x" 2>/dev/null || true; wait "$x" 2>/dev/null || true
  [ -n "$ok" ] || fail "the installed Spectra did not show its window"
  echo "window shown"
}

check_installed() {
  [ "$(version)" = "$1" ] || fail "installed version is '$(version)', expected $1"
  [ -x /usr/bin/spectra ] || fail "/usr/bin/spectra missing"
  [ -f /usr/share/applications/Spectra.desktop ] || fail "desktop entry missing"
  ! ldd /usr/bin/spectra | grep -q 'not found' || fail "unresolved libraries: $(ldd /usr/bin/spectra | grep 'not found')"
  dpkg --verify spectra || fail "installed files differ from the package"
}

[ -z "$(version)" ] || fail "spectra is already installed; use a clean machine"

step "install $(want_version "$old")"
apt-get install -y --no-install-recommends "$old" >/dev/null
check_installed "$(want_version "$old")"
launch
mkdir -p "$data" && echo keep > "$data/user-file"
before=$(sha256sum /usr/bin/spectra | cut -d' ' -f1)

step "upgrade to $(want_version "$new")"
apt-get install -y --no-install-recommends "$new" >/dev/null
check_installed "$(want_version "$new")"
[ "$(sha256sum /usr/bin/spectra | cut -d' ' -f1)" != "$before" ] || fail "the binary did not change on upgrade"
[ "$(cat "$data/user-file")" = keep ] || fail "user data changed on upgrade"
launch

step "uninstall"
apt-get remove -y spectra >/dev/null
[ -z "$(dpkg-query -W -f='${Status}' spectra 2>/dev/null | grep ' installed')" ] || fail "still installed"
for p in /usr/bin/spectra /usr/lib/Spectra /usr/share/applications/Spectra.desktop /usr/share/icons/hicolor/512x512/apps/spectra.png; do
  [ ! -e "$p" ] || fail "$p left behind"
done
[ "$(cat "$data/user-file")" = keep ] || fail "uninstall touched user data"
echo "user data kept (Spectra's data folder is per user and is not removed by the package)"
echo "LINUX_PACKAGE_OK"
