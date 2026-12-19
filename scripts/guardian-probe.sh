#!/usr/bin/env bash
# Both arguments must be standalone Linux binaries. No home or host repository.
set -euo pipefail
test "$#" -eq 2
exec /usr/bin/bwrap --unshare-all --die-with-parent --clearenv \
  --ro-bind /usr /usr --symlink usr/bin /bin --symlink usr/lib /lib \
  --symlink usr/lib64 /lib64 --dev /dev --proc /proc --tmpfs /tmp --tmpfs /work \
  --ro-bind "$(realpath "$1")" /claude --ro-bind "$(realpath "$2")" /codex \
  --ro-bind "$(realpath "$(dirname "$0")/guardian-probe.py")" /probe.py \
  --setenv HOME /tmp --setenv PATH /usr/bin --chdir /tmp /usr/bin/python3 -I /probe.py
