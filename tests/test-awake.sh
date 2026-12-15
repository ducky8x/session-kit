#!/usr/bin/env bash
# Tests for the keep-awake helper, plugins/session-kit/bin/sk-awake, and its
# hook, plugins/session-kit/hooks/awake.sh. Run with: bash tests/test-awake.sh
#
# Every system command the helper runs (osascript, pmset, sudo, ioreg,
# caffeinate) is replaced by a fake that records its calls and keeps its state
# in a temporary folder, and the clock is a variable. Nothing here starts
# Amphetamine, changes a power setting, runs sudo or touches the real
# ~/.claude. Most tests run the helper inline with SK_AWAKE_NO_SPAWN and drive
# its watcher pass by hand with `tick`; a few start the real background watcher
# (with fast passes) to check that it starts, wakes, stops and cleans up.

set -u

ROOT=$(cd "$(dirname "$0")/.." && pwd)
PLUGIN_DIR="$ROOT/plugins/session-kit"
AWAKE="$PLUGIN_DIR/bin/sk-awake"
HOOK="$PLUGIN_DIR/hooks/awake.sh"
HOOKS_JSON="$PLUGIN_DIR/hooks/hooks.json"

TMP_ROOT=$(mktemp -d "${TMPDIR:-/tmp}/session-kit-awake.XXXXXX") || exit 1
FAKES="$TMP_ROOT/fakes"
mkdir -p "$FAKES"

cleanup() {
  local f pid
  for f in "$TMP_ROOT"/*/awake/watcher.lock/pid; do
    [ -f "$f" ] || continue
    pid=$(head -n 1 "$f")
    kill "$pid" 2>/dev/null
  done
  # The fake caffeinate and any stray watcher run from this folder.
  pkill -f "$TMP_ROOT/" 2>/dev/null
  rm -rf "$TMP_ROOT"
}
trap cleanup EXIT

passed=0
failed=0
OUT=""      # output of the last run
STATUS=0    # exit status of the last run
pass() { passed=$((passed + 1)); printf 'ok   %s\n' "$1"; }
fail() { failed=$((failed + 1)); printf 'FAIL %s\n' "$1"; [ -n "${2:-}" ] && printf '     %s\n' "$2"; return 0; }

# ------------------------------------------------------------------ fakes ---
# Each fake keeps its state in the folder $FAKE_STATE names.

cat > "$FAKES/osascript" <<'EOF'
#!/usr/bin/env bash
# Records every call. Answers "is running" and "session is active".
S=$FAKE_STATE
printf '%s\n' "$*" >> "$S/osascript.log"
case "$*" in
  *"is running"*)
    if [ -f "$S/amph-closed" ]; then echo false; else echo true; fi
    exit 0
    ;;
  *"session is active"*)
    if [ -f "$S/amph-active" ]; then echo true; else echo false; fi
    exit 0
    ;;
esac
[ ! -f "$S/osascript-fail" ] || exit 1
case "$*" in
  *"start new session"*) : > "$S/amph-active" ;;
  *"end session"*) rm -f "$S/amph-active" ;;
esac
exit 0
EOF

cat > "$FAKES/pmset" <<'EOF'
#!/usr/bin/env bash
# pmset -g, pmset -g batt, and pmset -a <key> <value> (recorded in pmset.log).
S=$FAKE_STATE
case "${1:-}" in
  -g)
    if [ "${2:-}" = batt ]; then cat "$S/batt"; exit 0; fi
    echo "System-wide power settings:"
    echo " sleep                1"
    echo " lowpowermode         $(cat "$S/lpm")"
    [ ! -f "$S/sleepdisabled" ] || echo " SleepDisabled        $(cat "$S/sleepdisabled")"
    exit 0
    ;;
  -a)
    echo "$2 $3" >> "$S/pmset.log"
    case "$2" in
      lowpowermode) echo "$3" > "$S/lpm" ;;
      disablesleep) echo "$3" > "$S/sleepdisabled" ;;
    esac
    exit 0
    ;;
esac
exit 1
EOF

cat > "$FAKES/sudo" <<'EOF'
#!/usr/bin/env bash
# Like sudo -n: fails when the sudoers rule is "missing" (a sudo-fail file).
S=$FAKE_STATE
echo "sudo $*" >> "$S/sudo.log"
[ "${1:-}" = -n ] || exit 1
shift
if [ -f "$S/sudo-fail" ]; then echo "sudo: a password is required" >&2; exit 1; fi
[ "${1:-}" != -l ] || exit 0
exec "$@"
EOF

cat > "$FAKES/ioreg" <<'EOF'
#!/usr/bin/env bash
echo '    | "AppleClamshellState" = '"$(cat "$FAKE_STATE/lid")"
EOF

cat > "$FAKES/caffeinate" <<'EOF'
#!/usr/bin/env bash
# Records its arguments, then idles with "caffeinate" in its process name.
echo "$*" >> "$FAKE_STATE/caffeinate.log"
exec -a "$0" sleep 600
EOF
chmod +x "$FAKES"/*

# ---------------------------------------------------------------- helpers ---

T0=1800000000
NOW=$T0
E=""        # folder of the current test
DIRX=""     # the helper's state folder for the current test

# new_env <name>: a fresh fake system, with Amphetamine installed, the lid
# open, on AC power, and the helper running inline.
new_env() {
  E="$TMP_ROOT/$1"
  rm -rf "$E"
  mkdir -p "$E/state" "$E/awake" "$E/home" "$E/Amphetamine.app"
  DIRX="$E/awake"
  export FAKE_STATE="$E/state"
  echo 0 > "$FAKE_STATE/lpm"
  echo No > "$FAKE_STATE/lid"
  set_batt ac 100
  export HOME="$E/home"
  export SK_AWAKE_DIR="$DIRX"
  export SK_AWAKE_OSASCRIPT="$FAKES/osascript"
  export SK_AWAKE_PMSET="$FAKES/pmset"
  export SK_AWAKE_IOREG="$FAKES/ioreg"
  export SK_AWAKE_SUDO="$FAKES/sudo"
  export SK_AWAKE_CAFFEINATE="$FAKES/caffeinate"
  export SK_AWAKE_AMPHETAMINE_APP="$E/Amphetamine.app"
  export SK_AWAKE_UNAME=Darwin
  export SK_AWAKE_BOOT=0
  export SK_AWAKE_TICK_SECS=0.2
  export SK_AWAKE_NO_SPAWN=1
  NOW=$T0
}

# real_watcher: use the background watcher, with the real clock.
real_watcher() { unset SK_AWAKE_NO_SPAWN; }

# aw <args>: run the helper at the fake time.
aw() {
  OUT=$(SK_AWAKE_NOW=$NOW bash "$AWAKE" "$@" 2>&1)
  STATUS=$?
}

# awr <args>: run the helper with the real clock.
awr() {
  OUT=$(bash "$AWAKE" "$@" 2>&1)
  STATUS=$?
}

# at_min <minutes>: set the fake time to this many minutes after T0.
at_min() { NOW=$((T0 + $1 * 60)); }

# set_batt battery|ac <percent>
set_batt() {
  local src="AC Power"
  [ "$1" != battery ] || src="Battery Power"
  printf "Now drawing from '%s'\n -InternalBattery-0 (id=1)\t%s%%; discharging; 1:00 remaining present: true\n" \
    "$src" "$2" > "$FAKE_STATE/batt"
}

count() { # <file> <text>: how many lines of the file contain the text
  [ -f "$1" ] || { echo 0; return 0; }
  grep -c -F -- "$2" "$1" || true
}

val() { # <file>: the file's first line, or "-" when it's missing
  if [ -f "$1" ]; then head -n 1 "$1"; else echo "-"; fi
}

eq() { # <name> <actual> <expected>
  if [ "$2" = "$3" ]; then pass "$1"; else fail "$1" "expected '$3', got '$2'"; fi
}
has() { # <name> <text> <expected substring>
  case $2 in *"$3"*) pass "$1" ;; *) fail "$1" "expected '$3' in: $2" ;; esac
}
lacks() { # <name> <text> <substring that must not be there>
  case $2 in *"$3"*) fail "$1" "unexpected '$3' in: $2" ;; *) pass "$1" ;; esac
}

START_CALL='start new session with options {duration:32, interval:minutes, displaySleepAllowed:true}'
OSA="osascript.log"
amph_starts() { count "$FAKE_STATE/$OSA" "$START_CALL"; }
amph_ends() { count "$FAKE_STATE/$OSA" 'tell application "Amphetamine" to end session'; }
awake_log() { cat "$DIRX/awake.log" 2>/dev/null; }
sess_line() { sed -n "s/^$1=//p" "$DIRX/session" 2>/dev/null | head -n 1; }
status_text() { aw status; printf '%s' "$OUT"; }

# wait_for <seconds> <command...>: poll until the command succeeds.
wait_for() {
  local secs=$1 i=0 max
  shift
  max=$((secs * 10))
  while [ "$i" -lt "$max" ]; do
    "$@" 2>/dev/null && return 0
    sleep 0.1
    i=$((i + 1))
  done
  return 1
}
caff_calls_ge() { [ "$(count "$FAKE_STATE/caffeinate.log" "-ims")" -ge "$1" ]; }
file_is() { [ "$(val "$1")" = "$2" ]; }
dead() { ! kill -0 "$1" 2>/dev/null; }

# ------------------------------------------------------------------ tests ---

echo "== start, renew and end"
new_env basic
aw start agent-1
eq "start exits 0" "$STATUS" 0
eq "start asks Amphetamine for one session of 32 minutes with the display allowed to sleep" "$(amph_starts)" 1
has "start says what it did" "$OUT" "agent-1"
has "status shows the session" "$(status_text)" "session: active (amphetamine)"
eq "the session file records the start time" "$(sess_line started)" "$NOW"
aw start agent-2
eq "a second task doesn't start a second session" "$(amph_starts)" 1
has "status lists both tasks" "$(status_text)" "tasks: 2 (agent-1, agent-2)"
at_min 29
aw tick
eq "no renewal at 29 minutes" "$(amph_starts)" 1
at_min 30
aw tick
eq "renewed at 30 minutes, with a new 32-minute session" "$(amph_starts)" 2
eq "the renewal resets the clock" "$(sess_line started)" "$NOW"
at_min 31
aw tick
eq "no second renewal a minute later" "$(amph_starts)" 2
aw end agent-1
eq "ending one task of two leaves the session running" "$(amph_ends)" 0
has "status still shows the session" "$(status_text)" "session: active"
aw end agent-2
eq "ending the last task ends the session" "$(amph_ends)" 1
has "status shows no session" "$(status_text)" "session: none"
has "status shows no tasks" "$(status_text)" "tasks: 0"
eq "the session file is gone" "$([ -f "$DIRX/session" ] && echo yes || echo no)" no
aw start agent-1
eq "a later task starts a new session" "$(amph_starts)" 3
aw end agent-1
aw end agent-1
eq "ending a task twice is harmless" "$STATUS" 0
aw end never-registered
eq "ending an unknown task is harmless" "$STATUS" 0

echo "== registering the same task again renews the task, not the session"
new_env again
aw start a
at_min 300
aw start a
aw tick
eq "one task after two starts of the same id" "$(ls "$DIRX/tasks" | wc -l | tr -d ' ')" 1
eq "the task keeps its newest time" "$(val "$DIRX/tasks/a")" "$NOW"

echo "== usage pauses"
# A 5-hour pause keeps the task registered, so the Mac stays awake and the
# wake-up fires. The pause renews the task as it begins, because the heartbeat
# that normally does that is gone. The wake-up's own start only renews it.
new_env pause-5h
aw start main
at_min 10
aw start main
for m in 40 70 100 130 160 190 220 250 280 310; do
  at_min "$m"
  aw tick
done
eq "5-hour pause: the session is never ended" "$(amph_ends)" 0
eq "5-hour pause: the task is still registered" "$(ls "$DIRX/tasks")" main
eq "5-hour pause: disablesleep stays on" "$(val "$FAKE_STATE/sleepdisabled")" 1
starts=$(amph_starts)
at_min 311
aw start main
eq "5-hour wake-up: starting again registers no second task" "$(ls "$DIRX/tasks" | wc -l | tr -d ' ')" 1
eq "5-hour wake-up: and starts no second session" "$(amph_starts)" "$starts"
eq "5-hour wake-up: the task has its newest time" "$(val "$DIRX/tasks/main")" "$NOW"

# A pause without the renewal still stays under the 6-hour limit.
new_env pause-5h-late
aw start main
at_min 29
for m in 59 89 119 149 179 209 239 269 299 329; do
  at_min "$m"
  aw tick
done
eq "a task renewed 29 minutes before a 5-hour pause survives it" "$(ls "$DIRX/tasks")" main

# A daily-share pause ends keep-awake and the wake-up starts it again.
new_env pause-daily
aw start main
at_min 20
aw end main
eq "daily-share pause: ending the task ends the session" "$(amph_ends)" 1
eq "daily-share pause: disablesleep is off" "$(val "$FAKE_STATE/sleepdisabled")" 0
at_min 600
aw tick
eq "daily-share pause: nothing starts while the Mac waits" "$(amph_starts)" 1
at_min 1441
aw start main
eq "daily-share wake-up: starting again begins a new session" "$(amph_starts)" 2
eq "daily-share wake-up: and turns disablesleep on again" "$(val "$FAKE_STATE/sleepdisabled")" 1

echo "== task ids are made safe as file names"
new_env ids
aw start '../evil/one two'
eq "a path in the id stays inside the tasks folder" "$(ls "$DIRX/tasks")" "_._evil_one_two"
aw start ''
eq "an empty id is refused" "$STATUS" 2
aw end ''
eq "ending with an empty id is refused" "$STATUS" 2

echo "== closed-lid keep-awake (pmset disablesleep)"
new_env sleep
aw start a
eq "disablesleep turns on while the session runs" "$(val "$FAKE_STATE/sleepdisabled")" 1
eq "it is set with sudo -n and the narrow pmset command" "$(count "$FAKE_STATE/sudo.log" "sudo -n $SK_AWAKE_PMSET -a disablesleep 1")" 1
aw tick
at_min 30
aw tick
eq "renewing the session doesn't touch it again" "$(count "$FAKE_STATE/pmset.log" "disablesleep 1")" 1
has "status shows it as on, set by sk-awake" "$(status_text)" "(disablesleep): on (turned on by sk-awake: yes)"
aw end a
eq "disablesleep turns off when the last task ends" "$(val "$FAKE_STATE/sleepdisabled")" 0
eq "it is turned off once" "$(count "$FAKE_STATE/pmset.log" "disablesleep 0")" 1
eq "the marker is gone" "$([ -f "$DIRX/disablesleep" ] && echo yes || echo no)" no

new_env sleep-own
echo 1 > "$FAKE_STATE/sleepdisabled"
aw start a
aw end a
eq "a disablesleep that was already on is left alone" "$(count "$FAKE_STATE/pmset.log" "disablesleep")" 0
eq "and stays on" "$(val "$FAKE_STATE/sleepdisabled")" 1

new_env sleep-leftover
echo 1 > "$FAKE_STATE/sleepdisabled"
printf 'previous=0\n' > "$DIRX/disablesleep"
aw start a
first=$(grep -n -F "disablesleep" "$FAKE_STATE/pmset.log" | head -n 1)
second=$(grep -n -F "disablesleep" "$FAKE_STATE/pmset.log" | sed -n 2p)
has "a leftover disablesleep from a crashed run is turned off first" "$first" "disablesleep 0"
has "and then the new session turns it on" "$second" "disablesleep 1"
eq "it ends up on for the new session" "$(val "$FAKE_STATE/sleepdisabled")" 1
aw end a
eq "and off at the end" "$(val "$FAKE_STATE/sleepdisabled")" 0

new_env sleep-sweep
echo 1 > "$FAKE_STATE/sleepdisabled"
printf 'previous=0\n' > "$DIRX/disablesleep"
aw sweep
eq "sweep turns off a leftover disablesleep when no task is registered" "$(val "$FAKE_STATE/sleepdisabled")" 0
eq "sweep clears the marker" "$([ -f "$DIRX/disablesleep" ] && echo yes || echo no)" no
aw sweep
eq "a second sweep has nothing to do" "$(count "$FAKE_STATE/pmset.log" "disablesleep")" 1

new_env sleep-retry
echo 1 > "$FAKE_STATE/sleepdisabled"
printf 'previous=0\n' > "$DIRX/disablesleep"
: > "$FAKE_STATE/sudo-fail"
aw sweep
eq "a restore that fails keeps its marker" "$([ -f "$DIRX/disablesleep" ] && echo yes || echo no)" yes
has "and says how to fix it by hand" "$(awake_log)" "sudo pmset -a disablesleep 0"
rm -f "$FAKE_STATE/sudo-fail"
aw sweep
eq "the next sweep tries again and succeeds" "$(val "$FAKE_STATE/sleepdisabled")" 0

echo "== Low Power Mode with the lid closed"
new_env lid
aw start a
eq "lid open: Low Power Mode is left alone" "$(val "$FAKE_STATE/lpm")" 0
echo Yes > "$FAKE_STATE/lid"
aw tick
eq "lid closed with a session running: Low Power Mode on" "$(val "$FAKE_STATE/lpm")" 1
aw tick
aw tick
eq "it is turned on once" "$(count "$FAKE_STATE/pmset.log" "lowpowermode 1")" 1
has "status shows it was turned on by sk-awake" "$(status_text)" "low power mode: on (turned on by sk-awake: yes)"
echo No > "$FAKE_STATE/lid"
aw tick
eq "lid open again: Low Power Mode restored" "$(val "$FAKE_STATE/lpm")" 0
eq "restored once" "$(count "$FAKE_STATE/pmset.log" "lowpowermode 0")" 1
echo Yes > "$FAKE_STATE/lid"
aw tick
eq "a second closing turns it on again" "$(val "$FAKE_STATE/lpm")" 1
aw end a
eq "the session ending with the lid closed restores it" "$(val "$FAKE_STATE/lpm")" 0
eq "disablesleep is restored too" "$(val "$FAKE_STATE/sleepdisabled")" 0

new_env lid-own
echo 1 > "$FAKE_STATE/lpm"
aw start a
echo Yes > "$FAKE_STATE/lid"
aw tick
echo No > "$FAKE_STATE/lid"
aw tick
aw end a
eq "Low Power Mode that was already on is never touched" "$(count "$FAKE_STATE/pmset.log" "lowpowermode")" 0
eq "and stays on" "$(val "$FAKE_STATE/lpm")" 1

new_env lid-nosession
echo Yes > "$FAKE_STATE/lid"
aw tick
eq "no session, no Low Power Mode change" "$(count "$FAKE_STATE/pmset.log" "lowpowermode")" 0

new_env lid-newer
# Newer macOS reports the mode as powermode (1 means low power).
cat > "$FAKES/pmset-powermode" <<'EOF'
#!/usr/bin/env bash
S=$FAKE_STATE
case "${1:-}" in
  -g)
    if [ "${2:-}" = batt ]; then cat "$S/batt"; exit 0; fi
    echo " powermode            $(cat "$S/lpm")"
    exit 0 ;;
  -a) echo "$2 $3" >> "$S/pmset.log"; [ "$2" != lowpowermode ] || echo "$3" > "$S/lpm"; exit 0 ;;
esac
EOF
chmod +x "$FAKES/pmset-powermode"
export SK_AWAKE_PMSET="$FAKES/pmset-powermode"
aw start a
echo Yes > "$FAKE_STATE/lid"
aw tick
eq "powermode 0 reads as off, so the lid turns Low Power Mode on" "$(val "$FAKE_STATE/lpm")" 1
echo No > "$FAKE_STATE/lid"
aw tick
eq "and back off" "$(val "$FAKE_STATE/lpm")" 0

echo "== battery below 35%"
new_env battery
aw start a
at_min 1
set_batt battery 34
aw tick
eq "34% on battery ends the session" "$(amph_ends)" 1
has "status says why" "$(status_text)" "session: none (ended: battery below 35%)"
eq "disablesleep is turned off" "$(val "$FAKE_STATE/sleepdisabled")" 0
at_min 2
aw tick
at_min 3
aw tick
eq "it isn't restarted while the battery stays low" "$(amph_starts)" 1
eq "and the log says it once" "$(count "$DIRX/awake.log" "battery at 34%")" 1
at_min 4
set_batt battery 35
aw tick
eq "35% on battery starts it again" "$(amph_starts)" 2
eq "disablesleep is back on for the new session" "$(val "$FAKE_STATE/sleepdisabled")" 1
has "the log says it resumed" "$(awake_log)" "battery is back"
at_min 5
set_batt battery 20
aw tick
eq "dropping below 35% again ends it again" "$(amph_ends)" 2
at_min 6
set_batt ac 20
aw tick
eq "plugging in at 20% resumes it" "$(amph_starts)" 3
eq "20% on AC power doesn't end it" "$(amph_ends)" 2
printf 'Now drawing from '"'"'AC Power'"'"'\n' > "$FAKE_STATE/batt"
aw tick
eq "a Mac with no battery is never cut" "$(amph_ends)" 2
aw end a

new_env battery-lid
aw start a
echo Yes > "$FAKE_STATE/lid"
aw tick
eq "Low Power Mode is on with the lid closed" "$(val "$FAKE_STATE/lpm")" 1
at_min 1
set_batt battery 30
aw tick
eq "the battery cut restores Low Power Mode" "$(val "$FAKE_STATE/lpm")" 0
eq "and disablesleep" "$(val "$FAKE_STATE/sleepdisabled")" 0
aw end a

new_env battery-limit
export SK_AWAKE_MIN_BATTERY=50
aw start a
set_batt battery 49
aw tick
eq "the battery limit can be changed" "$(amph_ends)" 1
unset SK_AWAKE_MIN_BATTERY

echo "== no Amphetamine: caffeinate for each 32-minute window"
new_env caff
export SK_AWAKE_AMPHETAMINE_APP="$E/not-installed.app"
aw start a
# The fake logs from its own process, a moment after the helper returns.
wait_for 5 grep -q -F -e "-ims -t 1920" "$FAKE_STATE/caffeinate.log"
eq "caffeinate -ims -t 1920 runs" "$(count "$FAKE_STATE/caffeinate.log" "-ims -t 1920")" 1
eq "Amphetamine isn't asked for anything" "$(amph_starts)" 0
has "status says it's missing" "$(status_text)" "amphetamine: missing"
has "status shows the caffeinate session" "$(status_text)" "session: active (caffeinate)"
has "the log says why" "$(awake_log)" "Amphetamine isn't installed"
pid1=$(sess_line pid)
kill -0 "$pid1" 2>/dev/null && pass "the caffeinate process is running" || fail "the caffeinate process is running"
aw start b
eq "a second task doesn't start a second caffeinate" "$(count "$FAKE_STATE/caffeinate.log" "-ims")" 1
at_min 30
aw tick
wait_for 5 caff_calls_ge 2
eq "30 minutes later a new caffeinate starts" "$(count "$FAKE_STATE/caffeinate.log" "-ims -t 1920")" 2
pid2=$(sess_line pid)
[ "$pid1" != "$pid2" ] && pass "the renewal is a new process" || fail "the renewal is a new process"
wait_for 5 dead "$pid1" && pass "the old caffeinate is stopped" || fail "the old caffeinate is stopped"
aw end a
aw end b
wait_for 5 dead "$pid2" && pass "ending the last task stops caffeinate" || fail "ending the last task stops caffeinate"
eq "disablesleep goes back off" "$(val "$FAKE_STATE/sleepdisabled")" 0

new_env caff-failed
export SK_AWAKE_AMPHETAMINE_APP="$E/Amphetamine.app"
: > "$FAKE_STATE/osascript-fail"
aw start a
wait_for 5 grep -q -F -e "-ims -t 1920" "$FAKE_STATE/caffeinate.log"
eq "when Amphetamine won't start a session, caffeinate takes over" "$(count "$FAKE_STATE/caffeinate.log" "-ims -t 1920")" 1
has "and the log says why" "$(awake_log)" "Amphetamine didn't start a session"
rm -f "$FAKE_STATE/osascript-fail"
at_min 30
aw tick
eq "the next window uses Amphetamine again" "$(amph_starts)" 2
eq "and the session file says Amphetamine again" "$(sess_line mode)" amphetamine
aw end a

new_env nokeep
export SK_AWAKE_AMPHETAMINE_APP="$E/not-installed.app"
export SK_AWAKE_CAFFEINATE="$E/no-such-caffeinate"
aw start a
eq "with neither Amphetamine nor caffeinate, start still exits 0" "$STATUS" 0
has "and the log says nothing could be started" "$(awake_log)" "no keep-awake could be started"
has "and the session shows as none" "$(status_text)" "session: none"
eq "disablesleep isn't turned on without a session" "$(count "$FAKE_STATE/pmset.log" "disablesleep")" 0

echo "== sudo without the sudoers rule"
new_env nosudo
: > "$FAKE_STATE/sudo-fail"
aw start a
eq "start still exits 0" "$STATUS" 0
echo Yes > "$FAKE_STATE/lid"
aw tick
aw tick
echo No > "$FAKE_STATE/lid"
aw tick
echo Yes > "$FAKE_STATE/lid"
aw tick
at_min 30
aw tick
eq "the missing sudoers rule is logged once" "$(count "$DIRX/awake.log" "sudoers rule")" 1
has "the session keeps running" "$(status_text)" "session: active"
has "status says the rule is missing" "$(status_text)" "sudoers rule: missing"
eq "nothing was changed" "$([ -f "$FAKE_STATE/pmset.log" ] && echo yes || echo no)" no
aw end a
eq "ending exits 0" "$STATUS" 0
rm -f "$FAKE_STATE/sudo-fail"
has "status says the rule is installed once sudo allows it" "$(status_text)" "sudoers rule: installed"

echo "== stale tasks"
new_env stale
aw start old
NOW=$((T0 + 5 * 3600))
aw start newer
NOW=$((T0 + 6 * 3600))
aw tick
eq "a task of exactly 6 hours is kept" "$(ls "$DIRX/tasks" | tr '\n' ' ')" "newer old "
NOW=$((T0 + 6 * 3600 + 1))
aw tick
eq "a task over 6 hours old is dropped" "$(ls "$DIRX/tasks")" newer
has "the log says so" "$(awake_log)" "task old dropped: older than 6 hours"
eq "the session goes on for the task that's left" "$(amph_ends)" 0
NOW=$((T0 + 11 * 3600 + 1))
aw tick
eq "with no task left, the stale cleanup ends the session" "$(amph_ends)" 1
eq "and turns disablesleep off" "$(val "$FAKE_STATE/sleepdisabled")" 0
has "status shows nothing running" "$(status_text)" "session: none"

new_env stale-lid
aw start a
echo Yes > "$FAKE_STATE/lid"
aw tick
NOW=$((T0 + 7 * 3600))
aw tick
eq "the stale cleanup also restores Low Power Mode" "$(val "$FAKE_STATE/lpm")" 0
eq "and disablesleep" "$(val "$FAKE_STATE/sleepdisabled")" 0

new_env stale-corrupt
mkdir -p "$DIRX/tasks"
echo garbage > "$DIRX/tasks/broken"
aw tick
eq "a task file with no time is dropped" "$(ls "$DIRX/tasks" | wc -l | tr -d ' ')" 0

new_env boot
export SK_AWAKE_BOOT=$((T0 + 1000))
aw start before-boot
aw tick
eq "a task from before the last boot is dropped" "$(ls "$DIRX/tasks" | wc -l | tr -d ' ')" 0
eq "and no session starts for it" "$(amph_starts)" 0

echo "== not macOS"
new_env linux
export SK_AWAKE_UNAME=Linux
aw start a
eq "start exits 0" "$STATUS" 0
has "it says it's macOS only" "$OUT" "macOS only"
eq "it creates nothing" "$(ls "$DIRX" | wc -l | tr -d ' ')" 0
aw status
eq "status exits 0 too" "$STATUS" 0
aw end a
eq "end exits 0 too" "$STATUS" 0
eq "nothing was run" "$([ -f "$FAKE_STATE/osascript.log" ] && echo yes || echo no)" no

echo "== the background watcher"
new_env watcher
real_watcher
awr start x
eq "start exits 0" "$STATUS" 0
wait_for 10 file_is "$FAKE_STATE/sleepdisabled" 1 && pass "start leads to a running session without waiting for it" || fail "start leads to a running session"
wpid=$(head -n 1 "$DIRX/watcher.lock/pid" 2>/dev/null)
kill -0 "$wpid" 2>/dev/null && pass "a watcher process is running" || fail "a watcher process is running"
has "status shows the watcher" "$(status_text)" "watcher: running (pid $wpid)"
eq "one Amphetamine session so far" "$(amph_starts)" 1
awr start y
awr start z
sleep 0.5
eq "more tasks wake the watcher without a new session or a new watcher" "$(amph_starts)" 1
eq "the same watcher is still the only one" "$(head -n 1 "$DIRX/watcher.lock/pid")" "$wpid"
awr end x
awr end y
sleep 0.5
kill -0 "$wpid" 2>/dev/null && pass "the watcher stays while a task is left" || fail "the watcher stays while a task is left"
awr end z
wait_for 10 file_is "$FAKE_STATE/sleepdisabled" 0 && pass "ending the last task turns disablesleep off" || fail "ending the last task turns disablesleep off"
wait_for 10 dead "$wpid" && pass "and the watcher exits" || fail "and the watcher exits"
eq "the session was ended" "$(amph_ends)" 1
eq "the watcher's lock is gone" "$([ -d "$DIRX/watcher.lock" ] && echo yes || echo no)" no

new_env watcher-race
real_watcher
for i in 1 2 3 4 5 6; do awr start "t$i" & done
wait
wait_for 10 file_is "$FAKE_STATE/sleepdisabled" 1 && pass "six tasks started at once get a session" || fail "six tasks started at once get a session"
sleep 0.5
eq "and exactly one Amphetamine session" "$(amph_starts)" 1
eq "all six tasks are registered" "$(ls "$DIRX/tasks" | wc -l | tr -d ' ')" 6
awr end --all
wait_for 10 file_is "$FAKE_STATE/sleepdisabled" 0 && pass "end --all stops everything" || fail "end --all stops everything"

new_env watcher-idle
real_watcher
awr end nothing-here
sleep 0.5
eq "ending a task when nothing is running starts no watcher" "$([ -d "$DIRX/watcher.lock" ] && echo yes || echo no)" no
eq "and runs nothing" "$([ -f "$FAKE_STATE/osascript.log" ] && echo yes || echo no)" no

# A watcher that gets a signal, or is killed, must leave nothing on.
for sig in TERM INT HUP; do
  new_env "watcher-$sig"
  real_watcher
  echo Yes > "$FAKE_STATE/lid"
  awr start x
  wait_for 10 file_is "$FAKE_STATE/lpm" 1
  wpid=$(head -n 1 "$DIRX/watcher.lock/pid" 2>/dev/null)
  eq "$sig: disablesleep is on while the watcher runs" "$(val "$FAKE_STATE/sleepdisabled")" 1
  eq "$sig: so is Low Power Mode with the lid closed" "$(val "$FAKE_STATE/lpm")" 1
  kill -"$sig" "$wpid" 2>/dev/null
  wait_for 10 dead "$wpid" && pass "$sig: the watcher exits" || fail "$sig: the watcher exits"
  eq "$sig: disablesleep is turned off" "$(val "$FAKE_STATE/sleepdisabled")" 0
  eq "$sig: Low Power Mode is restored" "$(val "$FAKE_STATE/lpm")" 0
  eq "$sig: the Amphetamine session is ended" "$(amph_ends)" 1
  eq "$sig: the lock is gone" "$([ -d "$DIRX/watcher.lock" ] && echo yes || echo no)" no
  eq "$sig: the task stays registered for a later watcher" "$(ls "$DIRX/tasks")" x
done

new_env watcher-caffeinate-signal
real_watcher
export SK_AWAKE_AMPHETAMINE_APP="$E/not-installed.app"
awr start x
wait_for 10 file_is "$FAKE_STATE/sleepdisabled" 1
wpid=$(head -n 1 "$DIRX/watcher.lock/pid" 2>/dev/null)
cpid=$(sess_line pid)
kill -TERM "$wpid"
wait_for 10 dead "$wpid"
wait_for 5 dead "$cpid" && pass "TERM also stops the caffeinate it started" || fail "TERM also stops the caffeinate it started"

# A killed watcher (kill -9) can't clean up; the next end, start or sweep does.
new_env watcher-kill
real_watcher
awr start x
wait_for 10 file_is "$FAKE_STATE/sleepdisabled" 1
wpid=$(head -n 1 "$DIRX/watcher.lock/pid" 2>/dev/null)
kill -KILL "$wpid"
wait_for 5 dead "$wpid"
eq "kill -9 leaves disablesleep on" "$(val "$FAKE_STATE/sleepdisabled")" 1
awr end x
wait_for 10 file_is "$FAKE_STATE/sleepdisabled" 0 && pass "the next end turns it off" || fail "the next end turns it off"

new_env watcher-kill-sweep
real_watcher
awr start x
wait_for 10 file_is "$FAKE_STATE/sleepdisabled" 1
wpid=$(head -n 1 "$DIRX/watcher.lock/pid" 2>/dev/null)
kill -KILL "$wpid"
wait_for 5 dead "$wpid"
rm -f "$DIRX/tasks/x"
awr sweep
wait_for 10 file_is "$FAKE_STATE/sleepdisabled" 0 && pass "a sweep turns it off when no task is left" || fail "a sweep turns it off when no task is left"

echo "== the hook"
new_env hook
JSON_START='{"session_id":"s1","hook_event_name":"SubagentStart","agent_id":"ab12cd","agent_type":"worker"}'
JSON_STOP='{"session_id":"s1","hook_event_name":"SubagentStop","agent_id":"ab12cd","agent_type":"worker","stop_hook_active":false}'
printf '%s' "$JSON_START" | bash "$HOOK" start
eq "start exits 0" "$?" 0
eq "start registers the agent as sub-<agent_id>" "$(ls "$DIRX/tasks")" "sub-ab12cd"
eq "and starts the session" "$(amph_starts)" 1
printf '%s' "$JSON_STOP" | bash "$HOOK" end
eq "end exits 0" "$?" 0
eq "end unregisters it" "$(ls "$DIRX/tasks" | wc -l | tr -d ' ')" 0
eq "and ends the session" "$(amph_ends)" 1
printf '%s' '{"agent_id" :  "x y"}' | bash "$HOOK" start
eq "an odd agent id still gives a safe task name" "$(ls "$DIRX/tasks")" "sub-x_y"
bash "$HOOK" end < /dev/null
eq "end with no input exits 0" "$?" 0
rm -f "$DIRX"/tasks/*

printf 'not json at all' | bash "$HOOK" start
eq "garbage input exits 0" "$?" 0
eq "and registers nothing" "$(ls "$DIRX/tasks" | wc -l | tr -d ' ')" 0
has "and the log says it skipped" "$(awake_log)" "no agent_id"
printf '%s' "$JSON_START" | bash "$HOOK" bogus
eq "an unknown action exits 0" "$?" 0
printf '%s' '' | bash "$HOOK" start
eq "empty input exits 0" "$?" 0

printf '%s' "$JSON_START" | SK_AWAKE_BIN="$E/missing" bash "$HOOK" start
eq "a missing sk-awake exits 0" "$?" 0
has "and the log says so" "$(awake_log)" "is missing"
printf '#!/usr/bin/env bash\nexit 1\n' > "$E/failing"
printf '%s' "$JSON_START" | SK_AWAKE_BIN="$E/failing" bash "$HOOK" start
eq "an sk-awake that fails exits 0" "$?" 0
has "and the log says it failed" "$(awake_log)" "start sub-ab12cd failed"
printf '#!/usr/bin/env bash\nkill -KILL $$\n' > "$E/crashing"
printf '%s' "$JSON_START" | SK_AWAKE_BIN="$E/crashing" bash "$HOOK" end
eq "an sk-awake that crashes exits 0" "$?" 0
printf 'x' > "$E/not-a-folder"
printf '%s' "$JSON_START" | SK_AWAKE_DIR="$E/not-a-folder/sub" bash "$HOOK" start
eq "an unwritable state folder exits 0" "$?" 0
printf '%s' "$JSON_START" | env -u HOME -u SK_AWAKE_DIR bash "$HOOK" start
eq "no HOME exits 0" "$?" 0
bash "$HOOK" sweep < /dev/null
eq "sweep exits 0" "$?" 0

new_env hook-fast
real_watcher
start_s=$(date +%s)
printf '%s' "$JSON_START" | bash "$HOOK" start
end_s=$(date +%s)
[ $((end_s - start_s)) -lt 3 ] && pass "the hook returns at once, with the watcher in the background" || fail "the hook returns at once"
wait_for 10 file_is "$FAKE_STATE/sleepdisabled" 1 && pass "the watcher it started goes on after the hook exits" || fail "the watcher it started goes on after the hook exits"
printf '%s' "$JSON_STOP" | bash "$HOOK" end
wait_for 10 file_is "$FAKE_STATE/sleepdisabled" 0 && pass "the stop hook ends it" || fail "the stop hook ends it"

echo "== hooks.json"
if command -v python3 > /dev/null; then
  py=$(python3 - "$HOOKS_JSON" <<'EOF'
import json, sys
d = json.load(open(sys.argv[1]))["hooks"]
def cmds(ev):
    return [h["command"] for g in d.get(ev, []) for h in g["hooks"]]
print("start" if any(c.endswith('awake.sh" start') for c in cmds("SubagentStart")) else "no-start")
print("end" if any(c.endswith('awake.sh" end') for c in cmds("SubagentStop")) else "no-end")
print("sweep" if any(c.endswith('awake.sh" sweep') for c in cmds("SessionStart")) else "no-sweep")
print("kept" if any("subagent-start.sh" in c for c in cmds("SubagentStart")) else "lost-subagent-start")
EOF
  )
  eq "SubagentStart runs the keep-awake start" "$(printf '%s\n' "$py" | sed -n 1p)" start
  eq "SubagentStop runs the keep-awake end" "$(printf '%s\n' "$py" | sed -n 2p)" end
  eq "SessionStart runs the sweep" "$(printf '%s\n' "$py" | sed -n 3p)" sweep
  eq "the subagent rules hook is still there" "$(printf '%s\n' "$py" | sed -n 4p)" kept
else
  echo "skipped: python3 isn't installed"
fi
eq "the helper is executable" "$([ -x "$AWAKE" ] && echo yes || echo no)" yes
eq "the hook is executable" "$([ -x "$HOOK" ] && echo yes || echo no)" yes
home_pat="/Use""rs/"
eq "the helper and the hook have no home-folder paths in them" "$(grep -l -F -e "$home_pat" "$AWAKE" "$HOOK" | wc -l | tr -d ' ')" 0
eq "the helper parses under bash" "$(bash -n "$AWAKE" 2>&1 && echo ok)" ok

echo
printf '%d passed, %d failed\n' "$passed" "$failed"
[ "$failed" -eq 0 ]
