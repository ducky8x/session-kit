#!/usr/bin/env bash
# Tests for the checklist pane plugin, plugins/checklist-pane.
# Run with: bash tests/test-pane.sh
# Runs the plugin's own tests with `claude plugin test`, then validates the
# plugin. Needs Claude Code 2.1.334 or later; older versions don't know some
# of the events the pane uses. Set CLAUDE_BIN to pick which claude runs them.
# Without a claude, or with an older one, the tests are skipped. They run with
# a throwaway HOME, so the real ~/.claude is never read or written.

set -u

ROOT=$(cd "$(dirname "$0")/.." && pwd)
PANE="$ROOT/plugins/checklist-pane"
CLAUDE=${CLAUDE_BIN:-claude}
MIN_VERSION=2.1.334

if ! command -v "$CLAUDE" >/dev/null; then
  echo "skipped: Claude Code isn't installed (set CLAUDE_BIN to its path)"
  exit 0
fi

version=$("$CLAUDE" --version 2>/dev/null | awk '{ print $1; exit }')

# 0 when version $1 is at least $2; both are dotted numbers.
at_least() {
  local IFS=.
  # shellcheck disable=SC2206
  local a=($1) b=($2) i
  for i in 0 1 2; do
    if [ "${a[i]:-0}" -gt "${b[i]:-0}" ]; then return 0; fi
    if [ "${a[i]:-0}" -lt "${b[i]:-0}" ]; then return 1; fi
  done
  return 0
}

if ! printf '%s' "$version" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$'; then
  echo "skipped: can't read the version of $CLAUDE"
  exit 0
fi

if ! at_least "$version" "$MIN_VERSION"; then
  echo "skipped: Claude Code $version is older than $MIN_VERSION (set CLAUDE_BIN to a newer claude)"
  exit 0
fi

TMP_HOME=$(mktemp -d "${TMPDIR:-/tmp}/session-kit-pane.XXXXXX") || exit 1
trap 'rm -rf "$TMP_HOME"' EXIT

run() { HOME="$TMP_HOME" CLAUDE_CONFIG_DIR="$TMP_HOME/.claude" "$CLAUDE" "$@"; }

echo "== claude plugin test (Claude Code $version)"
run plugin test "$PANE"
tested=$?

echo "== claude plugin validate --strict"
run plugin validate --strict "$PANE"
validated=$?

if [ "$tested" -ne 0 ] || [ "$validated" -ne 0 ]; then
  echo "FAILED: plugin test exited $tested, plugin validate exited $validated"
  exit 1
fi

echo "all pane checks passed"
