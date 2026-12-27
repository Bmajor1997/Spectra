#!/usr/bin/env bash
# Review the change in the current folder and write {summary, findings} as one line of JSON.
#   review.sh CLAUDE_BINARY RESULT_FILE [audit-]
# With "audit-" it reads audit-prompt.md and audit-schema.json instead, for the weekly functional audit.
#
# --restricted ignores settings files and keeps the file tools inside this folder; --safe-mode ignores the pull
# request's own CLAUDE.md, skills, hooks and plugins; --tools leaves no shell, no network and no way to write.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
kind="${3:-}"
raw="$(mktemp)"
trap 'rm -f "$raw"' EXIT
"$1" -p --model opus --effort high \
  --restricted --safe-mode --strict-mcp-config --no-session-persistence \
  --permission-mode dontAsk --permission-prompts none \
  --tools 'Read,Grep,Glob' \
  --output-format json --json-schema "$(cat "$here/${kind}schema.json")" \
  < "$here/${kind}prompt.md" > "$raw" || { jq -r '.result? // "Claude did not finish"' "$raw" >&2 || true; exit 1; }
# Fail closed: an error or a reply without the structure is not a review.
jq -ce 'if .is_error == false and (.structured_output | type) == "object" then .structured_output else error("Claude returned no structured review") end' "$raw" > "$2"
