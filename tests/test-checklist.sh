#!/usr/bin/env bash
# Tests for the checklist skill's renderer, skills/checklist/render-list.mjs.
# Run with: bash tests/test-checklist.sh
# Each test renders a fixture .list.json in a temporary folder. Needs node;
# without it the tests are skipped.

set -u

ROOT=$(cd "$(dirname "$0")/.." && pwd)
RENDER="$ROOT/skills/checklist/render-list.mjs"

if ! command -v node >/dev/null; then
  echo "skipped: node isn't installed"
  exit 0
fi

TMP_ROOT=$(mktemp -d "${TMPDIR:-/tmp}/session-kit-checklist.XXXXXX") || exit 1
trap 'rm -rf "$TMP_ROOT"' EXIT

passed=0
failed=0
D=""       # project folder for the current test
STATUS=0   # exit status of the last render
pass() { passed=$((passed + 1)); printf 'ok   %s\n' "$1"; }
fail() { failed=$((failed + 1)); printf 'FAIL %s\n' "$1"; [ -n "${2:-}" ] && printf '%s\n' "$2"; return 0; }

new_dir() { D="$TMP_ROOT/$1"; rm -rf "$D"; mkdir -p "$D"; }
render() { TZ=America/Los_Angeles node "$RENDER" "$D" 2>"$TMP_ROOT/stderr"; STATUS=$?; }
expect_md() { # <name> <expected file>
  local d
  if d=$(diff "$2" "$D/.list.md" 2>&1); then pass "$1"; else fail "$1" "$d"; fi
}
expect_status() { if [ "$STATUS" -eq "$2" ]; then pass "$1"; else fail "$1" "exit status $STATUS"; fi; }
expect_stderr() { if grep -q -F -e "$2" "$TMP_ROOT/stderr"; then pass "$1"; else fail "$1" "stderr: $(cat "$TMP_ROOT/stderr")"; fi; }

echo "== render: a full list"
new_dir full
cat > "$D/.list.json" <<'JSON'
{
  "version": 1,
  "project": "Trailmap",
  "owner": "sam",
  "updated": "2026-11-30T17:20:00-08:00",
  "summary": [
    { "label": "main", "value": "31844a1" },
    { "label": "Last full check", "value": "812/812 green" },
    { "label": "Next wake", "value": "12:01 AM Tue Dec 1" }
  ],
  "items": [
    { "status": "done", "id": "1", "title": "Offline map tiles", "detail": "9c1e2f0", "progress": 100 },
    { "status": "waiting", "id": "5", "title": "Pricing page", "detail": "your go", "progress": null },
    { "status": "queued", "id": "4", "title": "GPX export", "detail": "after 3", "progress": null },
    { "status": "in_progress", "id": "3", "title": "GPX import", "detail": "agent on feat/gpx-import", "progress": 64 },
    { "status": "queued", "id": "", "title": "Café menu", "detail": "when a slot frees", "progress": null },
    { "status": "waiting", "id": "7b", "title": "Onboarding\nredesign", "detail": "you here for question rounds" }
  ]
}
JSON
cat > "$TMP_ROOT/expected-full.md" <<'MD'
# Trailmap progress

**Updated 5:20 PM PST, Mon Nov 30 2026** · main `31844a1` · Last full check **812/812 green** · Next wake **12:01 AM Tue Dec 1**

```diff
   STATUS          #   TASK                 WHERE / WAITS FOR             PROGRESS
   --------------  --  -------------------  ----------------------------  --------------
!  IN PROGRESS     3   GPX import           agent on feat/gpx-import      ██████░░░░ 64%
@@ QUEUED          4   GPX export           after 3                                      @@
@@ QUEUED              Café menu            when a slot frees                            @@
-  WAITING ON SAM  5   Pricing page         your go
-  WAITING ON SAM  7b  Onboarding redesign  you here for question rounds
+  DONE            1   Offline map tiles    9c1e2f0                       100%
```

Key: `!` in progress · `@@` queued (starts on its own) · `-` waiting on sam · `+` done
MD
render
expect_status "a full list exits 0" 0
expect_md "rows are grouped, padded and marked; queued rows close at full width" "$TMP_ROOT/expected-full.md"

echo "== render: defaults"
new_dir empty
echo '{"version":1,"project":"Empty","updated":"2026-07-04T09:05:00Z","items":[]}' > "$D/.list.json"
cat > "$TMP_ROOT/expected-empty.md" <<'MD'
# Empty progress

**Updated 2:05 AM PDT, Sat Jul 4 2026**

```diff
   STATUS  #  TASK  WHERE / WAITS FOR  PROGRESS
   ------  -  ----  -----------------  --------
```

Key: `!` in progress · `@@` queued (starts on its own) · `-` waiting on you · `+` done
MD
render
expect_status "an empty list exits 0" 0
expect_md "no owner means you, and the time is local 12-hour" "$TMP_ROOT/expected-empty.md"

new_dir bars
cat > "$D/.list.json" <<'JSON'
{"version":1,"project":"P","owner":"","updated":"2026-11-30T08:00:00-08:00","items":[
 {"status":"in_progress","id":"1","title":"a","detail":"","progress":0},
 {"status":"in_progress","id":"2","title":"b","detail":"","progress":99},
 {"status":"in_progress","id":"3","title":"c","detail":"","progress":140},
 {"status":"in_progress","id":"4","title":"d","detail":""},
 {"status":"waiting","id":"5","title":"e","detail":"x"}]}
JSON
render
for want in "░░░░░░░░░░ 0%" "█████████░ 99%" "██████████ 100%" "WAITING ON YOU" "waiting on you"; do
  if grep -q -F -e "$want" "$D/.list.md"; then pass "renders $want"; else fail "renders $want" "$(cat "$D/.list.md")"; fi
done
if [ "$(grep -c -F '░░░░░░░░░░ 0%' "$D/.list.md")" -eq 2 ]; then pass "no progress counts as 0%"; else fail "no progress counts as 0%"; fi

echo "== render: long text is cut to fit one line"
new_dir long
cat > "$D/.list.json" <<'JSON'
{"version":1,"project":"P","owner":"","updated":"2026-11-30T08:00:00-08:00","items":[
 {"status":"waiting","id":"1","title":"Rework the whole onboarding flow for new teams","detail":"needs your answer: which plan tier gets the trial and for how long?"},
 {"status":"queued","id":"2","title":"Exactly thirty-two characters ok","detail":"exactly forty characters fit in one cell"}]}
JSON
render
expect_status "long text exits 0" 0
for want in "Rework the whole onboarding flo…" "needs your answer: which plan tier gets…" "Exactly thirty-two characters ok" "exactly forty characters fit in one cell"; do
  if grep -q -F -e "$want" "$D/.list.md"; then pass "renders $want"; else fail "renders $want" "$(cat "$D/.list.md")"; fi
done

echo "== render: bad input leaves .list.md alone"
new_dir bad
printf 'old\n' > "$D/.list.md"
echo '{"version":1,"items":[{"status":"doing","title":"x"}]}' > "$D/.list.json"
render
expect_status "an unknown status exits 1" 1
expect_stderr "an unknown status is named" 'item 1 has an unknown status "doing"'
if [ "$(cat "$D/.list.md")" = old ]; then pass "an unknown status keeps the old .list.md"; else fail "an unknown status keeps the old .list.md"; fi

echo '{"version":2,"items":[]}' > "$D/.list.json"
render
expect_status "another version exits 1" 1
expect_stderr "another version is named" "unsupported version 2"

echo '{"version":1,' > "$D/.list.json"
render
expect_status "broken JSON exits 1" 1
expect_stderr "broken JSON says it can't read the file" "can't read"

rm -f "$D/.list.json"
render
expect_status "a missing .list.json exits 1" 1
expect_stderr "a missing .list.json is named" "no .list.json in"
if [ "$(cat "$D/.list.md")" = old ]; then pass "bad input never touched .list.md"; else fail "bad input never touched .list.md"; fi
if [ -z "$(find "$D" -name '*.tmp')" ]; then pass "no temporary file is left behind"; else fail "no temporary file is left behind"; fi

echo "== render: the current folder by default"
new_dir cwd
echo '{"version":1,"project":"Here","items":[]}' > "$D/.list.json"
(cd "$D" && node "$RENDER" 2>/dev/null)
if grep -q -x -F '# Here progress' "$D/.list.md"; then pass "no argument renders the current folder"; else fail "no argument renders the current folder"; fi

echo
printf '%d passed, %d failed\n' "$passed" "$failed"
[ "$failed" -eq 0 ]
