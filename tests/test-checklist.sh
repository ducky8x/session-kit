#!/usr/bin/env bash
# Tests for the checklist skill's renderer, skills/checklist/render-list.mjs.
# Run with: bash tests/test-checklist.sh
# Each test renders a fixture .list.json in a temporary folder. Needs node;
# without it the tests are skipped.

set -u

ROOT=$(cd "$(dirname "$0")/.." && pwd)
PLUGIN_DIR="$ROOT/plugins/session-kit"
RENDER="$PLUGIN_DIR/skills/checklist/render-list.mjs"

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

echo "== render: the ETA column"
new_dir eta
cat > "$D/.list.json" <<'JSON'
{"version":1,"project":"P","owner":"sam","updated":"2026-11-30T17:20:00-08:00","items":[
 {"status":"in_progress","id":"1","title":"Import","detail":"me","progress":64,"eta":"2026-11-30T18:00:00-08:00"},
 {"status":"in_progress","id":"2","title":"Search","detail":"me","progress":5,"eta":"2026-11-30T16:10:00-08:00"},
 {"status":"queued","id":"3","title":"Export","detail":"after 1","progress":null,"eta":"2026-12-01T22:00:00Z"},
 {"status":"queued","id":"4","title":"Tiles","detail":"after 3","progress":null,"eta":"2026-12-02T14:30:00-08:00"},
 {"status":"queued","id":"5","title":"Themes","detail":"after 4","progress":null,"eta":"2026-12-19T09:00:00-08:00"},
 {"status":"queued","id":"6","title":"Icons","detail":"after 5","progress":null,"eta":null},
 {"status":"waiting","id":"7","title":"Pricing","detail":"needs your OK to publish","progress":null,"eta":"2 h after your OK"},
 {"status":"done","id":"8","title":"Login","detail":"9c1e2f0","progress":100,"doneAt":"2026-11-30T10:00:00-08:00","eta":"2026-11-30T11:00:00-08:00"}]}
JSON
cp "$D/.list.json" "$TMP_ROOT/eta-before.json"
cat > "$TMP_ROOT/expected-eta.md" <<'MD'
# P progress

**Updated 5:20 PM PST, Mon Nov 30 2026**

```diff
   STATUS          #  TASK     WHERE / WAITS FOR         PROGRESS        ETA
   --------------  -  -------  ------------------------  --------------  ------------------
!  IN PROGRESS     1  Import   me                        ██████░░░░ 64%  6:00 PM
!  IN PROGRESS     2  Search   me                        ░░░░░░░░░░ 5%   late (was 4:10 PM)
@@ QUEUED          3  Export   after 1                                   Tue 2 PM           @@
@@ QUEUED          4  Tiles    after 3                                   Wed 2:30 PM        @@
@@ QUEUED          5  Themes   after 4                                   Dec 19             @@
@@ QUEUED          6  Icons    after 5                                                      @@
-  WAITING ON SAM  7  Pricing  needs your OK to publish                  2 h after your OK
+  DONE            8  Login    9c1e2f0                   100%
```

Key: `!` in progress · `@@` queued (starts on its own) · `-` waiting on sam · `+` done
MD
SK_LIST_NOW=2026-11-30T17:20:00-08:00 render
expect_status "a list with ETAs exits 0" 0
expect_md "ETAs show as a clock time, a day, a date, late or text, and queued rows still line up" "$TMP_ROOT/expected-eta.md"
if cmp -s "$D/.list.json" "$TMP_ROOT/eta-before.json"; then pass "the ETAs in .list.json are untouched"; else fail "the ETAs in .list.json are untouched"; fi

SK_LIST_NOW=2026-12-01T09:00:00-08:00 render
got=$(node -e '
const l = JSON.parse(require("fs").readFileSync(process.argv[1] + "/.list.json", "utf8"));
console.log(l.items.map((i) => i.eta ?? "-").join(","), "|", l.archive[0].items[0].eta);
' "$D")
want="2026-11-30T18:00:00-08:00,2026-11-30T16:10:00-08:00,2026-12-01T22:00:00Z,2026-12-02T14:30:00-08:00,2026-12-19T09:00:00-08:00,-,2 h after your OK | 2026-11-30T11:00:00-08:00"
if [ "$got" = "$want" ]; then pass "a rewrite for the archive keeps every ETA"; else fail "a rewrite for the archive keeps every ETA" "$got"; fi
for want in "2:00 PM   " "late (was Mon 6 PM)"; do
  if grep -q -F -e "$want" "$D/.list.md"; then pass "the next day it renders $want"; else fail "the next day it renders $want" "$(cat "$D/.list.md")"; fi
done

new_dir eta-odd
cat > "$D/.list.json" <<'JSON'
{"version":1,"project":"P","items":[
 {"status":"waiting","id":"1","title":"a","detail":"","eta":"about three hours after you answer"},
 {"status":"waiting","id":"2","title":"b","detail":"","eta":"2026-13-40T99:00:00Z"},
 {"status":"waiting","id":"3","title":"c","detail":"","eta":5}]}
JSON
render
expect_status "odd ETAs exit 0" 0
for want in "about three hours after…" "2026-13-40T99:00:00Z"; do
  if grep -q -F -e "$want" "$D/.list.md"; then pass "renders $want"; else fail "renders $want" "$(cat "$D/.list.md")"; fi
done

new_dir eta-none
cat > "$D/.list.json" <<'JSON'
{"version":1,"project":"P","items":[
 {"status":"queued","id":"1","title":"a","detail":"next","eta":null},
 {"status":"queued","id":"2","title":"b","detail":"after 1","eta":""},
 {"status":"done","id":"3","title":"c","detail":"9c1e2f0","doneAt":"2026-11-30T10:00:00-08:00","eta":"2026-11-30T11:00:00-08:00"}]}
JSON
SK_LIST_NOW=2026-11-30T17:20:00-08:00 render
if grep -q 'ETA' "$D/.list.md"; then fail "no open item with an ETA, no ETA column" "$(cat "$D/.list.md")"; else pass "no open item with an ETA, no ETA column"; fi

echo "== render: done items from earlier days move to the archive"
new_dir archive
cat > "$D/.list.json" <<'JSON'
{"version":1,"project":"P","owner":"sam","updated":"2026-12-01T09:00:00-08:00","items":[
 {"status":"in_progress","id":"4","title":"Export","detail":"me, on feat/export","progress":30},
 {"status":"done","id":"3","title":"Import","detail":"a1b2c3d","progress":100,"doneAt":"2026-12-01T08:10:00-08:00"},
 {"status":"done","id":"2","title":"Tiles","detail":"9c1e2f0","progress":100,"doneAt":"2026-11-30T23:50:00-08:00"},
 {"status":"done","id":"1","title":"Setup","detail":"77aa001","progress":100,"doneAt":"2026-11-29T10:00:00-08:00"}],
 "archive":[{"date":"2026-11-30","items":[{"status":"done","id":"0","title":"Repo","detail":"0f0f0f0","progress":100,"doneAt":"2026-11-30T09:00:00-08:00"}]}]}
JSON
cat > "$TMP_ROOT/expected-archive.md" <<'MD'
# P progress

**Updated 9:00 AM PST, Tue Dec 1 2026**

```diff
   STATUS       #  TASK    WHERE / WAITS FOR   PROGRESS
   -----------  -  ------  ------------------  --------------
!  IN PROGRESS  4  Export  me, on feat/export  ███░░░░░░░ 30%
+  DONE         3  Import  a1b2c3d             100%
```

Key: `!` in progress · `@@` queued (starts on its own) · `-` waiting on sam · `+` done

## Archive

**Mon Nov 30 2026**

```diff
+  0  Repo   0f0f0f0
+  2  Tiles  9c1e2f0
```

**Sun Nov 29 2026**

```diff
+  1  Setup  77aa001
```
MD
SK_LIST_NOW=2026-12-01T09:00:00-08:00 render
expect_status "archiving exits 0" 0
expect_md "today's done items stay in the table; earlier ones are listed by day under Archive" "$TMP_ROOT/expected-archive.md"
got=$(node -e '
const l = JSON.parse(require("fs").readFileSync(process.argv[1] + "/.list.json", "utf8"));
console.log(l.items.map((i) => i.id).join(","), "|", l.archive.map((d) => d.date + ":" + d.items.map((i) => i.id).join(",")).join(" "));
' "$D")
if [ "$got" = "4,3 | 2026-11-30:0,2 2026-11-29:1" ]; then pass "the move is saved in .list.json, newest day first"; else fail "the move is saved in .list.json, newest day first" "$got"; fi

echo "== render: a done item without a finish time gets one"
new_dir stamp
echo '{"version":1,"project":"P","updated":"2026-12-01T09:00:00-08:00","items":[{"status":"done","id":"1","title":"Old","detail":"abc1234","progress":100}]}' > "$D/.list.json"
SK_LIST_NOW=2026-12-01T09:00:00-08:00 render
expect_status "stamping exits 0" 0
if grep -q '"doneAt": "2026-12-01T09:00:00' "$D/.list.json"; then pass "it is stamped with now"; else fail "it is stamped with now" "$(cat "$D/.list.json")"; fi
if grep -q -F '+  DONE    1  Old' "$D/.list.md"; then pass "it stays in today's table"; else fail "it stays in today's table" "$(cat "$D/.list.md")"; fi
SK_LIST_NOW=2026-12-02T00:01:00-08:00 render
if grep -q -x -F '## Archive' "$D/.list.md" && ! grep -q -F 'DONE' "$D/.list.md"; then pass "the next day it is archived"; else fail "the next day it is archived" "$(cat "$D/.list.md")"; fi

echo "== render: nothing to archive leaves .list.json untouched"
new_dir same
echo '{"version":1,"project":"P","items":[{"status":"done","id":"1","title":"x","detail":"y","doneAt":"2026-12-01T08:00:00-08:00"}]}' > "$D/.list.json"
before=$(cat "$D/.list.json")
SK_LIST_NOW=2026-12-01T09:00:00-08:00 render
if [ "$(cat "$D/.list.json")" = "$before" ]; then pass ".list.json is byte-for-byte the same"; else fail ".list.json is byte-for-byte the same"; fi

echo "== render: the weekly usage calendar"
new_dir usage
cat > "$D/.list.json" <<'JSON'
{
  "version": 1,
  "project": "Trailmap",
  "updated": "2026-12-02T21:00:00-08:00",
  "items": [],
  "usage": {
    "title": "Weekly usage",
    "resets": "2026-12-05T22:00:00-08:00",
    "now": { "date": "2026-12-02", "weekly": 68 },
    "days": [
      { "date": "2026-11-29", "start": 0, "end": 26 },
      { "date": "2026-11-28", "start": 0, "end": 0, "note": "week starts 10 PM" },
      { "date": "2026-11-30", "start": 26, "end": 40 },
      { "date": "2026-12-01", "start": 40, "end": 56 },
      { "date": "2026-12-02", "start": 56, "end": 68, "cap": 60, "note": "cap 60, then Thursday's share" },
      { "date": "2026-12-03", "cap": 80, "planned": true },
      { "date": "2026-12-04", "cap": 89, "planned": true },
      { "date": "2026-12-05", "cap": 98, "planned": true, "note": "resets 10 PM" }
    ]
  }
}
JSON
cat > "$TMP_ROOT/expected-usage.md" <<'MD'
## Weekly usage

| Sun | Mon | Tue | Wed | Thu | Fri | Sat |
| :-- | :-- | :-- | :-- | :-- | :-- | :-- |
|  |  |  |  |  |  | Nov 28 · +0 → 0% |
| 29 · +26 → 26% | 30 · +14 → 40% | Dec 1 · +16 → 56% | **2 · today · +12 → 68% · over cap 60%** | _3 · budget +12, stop at 80%_ | _4 · budget +9, stop at 89%_ | _5 · budget +9, stop at 98%_ |

- Sat Nov 28: week starts 10 PM
- Wed Dec 2: cap 60, then Thursday's share
- Sat Dec 5: resets 10 PM

Now **68%** · resets Sat 10 PM
MD
render
expect_status "a list with usage exits 0" 0
sed -n '/^## Weekly usage$/,$p' "$D/.list.md" > "$TMP_ROOT/usage-part.md"
if d=$(diff "$TMP_ROOT/expected-usage.md" "$TMP_ROOT/usage-part.md" 2>&1); then pass "usage renders as a Sun-Sat calendar with past, today and planned days, notes and the reset"; else fail "usage renders as a Sun-Sat calendar with past, today and planned days, notes and the reset" "$d"; fi
if [ "$(tail -n 1 "$D/.list.md")" = "Now **68%** · resets Sat 10 PM" ]; then pass "the usage block is the last thing in .list.md"; else fail "the usage block is the last thing in .list.md"; fi

new_dir no-usage
echo '{"version":1,"project":"Plain","items":[]}' > "$D/.list.json"
render
if grep -q 'Weekly usage' "$D/.list.md"; then fail "no usage key, no usage block"; else pass "no usage key, no usage block"; fi

new_dir bad-usage
echo '{"version":1,"items":[],"usage":{"days":{}}}' > "$D/.list.json"
render
expect_status "usage days that aren't a list exit 1" 1
expect_stderr "the usage days are named" '"usage.days" isn'"'"'t a list'

echo "== render: bad input leaves .list.md alone"
new_dir bad
printf 'old\n' > "$D/.list.md"
echo '{"version":1,"items":[{"status":"doing","title":"x"}]}' > "$D/.list.json"
render
expect_status "an unknown status exits 1" 1
expect_stderr "an unknown status is named" 'item 1 has an unknown status "doing"'
if [ "$(cat "$D/.list.md")" = old ]; then pass "an unknown status keeps the old .list.md"; else fail "an unknown status keeps the old .list.md"; fi

echo '{"version":1,"items":[],"archive":{}}' > "$D/.list.json"
render
expect_status "an archive that isn't a list exits 1" 1
expect_stderr "the archive is named" '"archive" isn'"'"'t a list'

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
