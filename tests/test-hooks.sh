#!/usr/bin/env bash
# Tests for the session-kit hooks. Run with: bash tests/test-hooks.sh
# Each test runs a hook with a throwaway HOME and fake stdin JSON, so the
# real ~/.claude is never read or written. Git runs with that HOME and
# without the system config, so the real git config and global ignore file
# are never read or written either. Needs python3 to check JSON, and git.

set -u

ROOT=$(cd "$(dirname "$0")/.." && pwd)
PLUGIN_DIR="$ROOT/plugins/session-kit"
SESSION_START="$PLUGIN_DIR/hooks/session-start.sh"
SUBAGENT_START="$PLUGIN_DIR/hooks/subagent-start.sh"
DISCORD="$PLUGIN_DIR/hooks/discord.sh"
GUARD="$PLUGIN_DIR/hooks/autonomous-guard.sh"
WORKFLOW_IGNORE="$PLUGIN_DIR/hooks/workflow-ignore.sh"
HOOKS_JSON="$PLUGIN_DIR/hooks/hooks.json"

TMP_ROOT=$(mktemp -d "${TMPDIR:-/tmp}/session-kit-test.XXXXXX") || exit 1
trap 'rm -rf "$TMP_ROOT"' EXIT

passed=0
failed=0
H=""        # HOME for the current test
OUT=""      # stdout of the last hook run
STATUS=0    # exit status of the last hook run
TEST_LOCALE=C
# The system name the Discord hook sees (its SK_DISCORD_UNAME override).
# Linux by default, so the tests print the same on every system; an empty
# value lets the hook ask uname.
TEST_UNAME=Linux
TEST_PLUGIN_ROOT=""  # CLAUDE_PLUGIN_ROOT for the hooks; empty means unset
TEST_ENTRYPOINT=""   # CLAUDE_CODE_ENTRYPOINT for the hooks
TEST_XDG=""          # XDG_CONFIG_HOME for the hooks; empty means unset

# A UTF-8 locale, to check the hooks under the locale a user usually has.
UTF8_LOCALE=$(locale -a 2>/dev/null | grep -i -x -m 1 -e 'C.UTF-8' -e 'C.utf8' -e 'en_US.UTF-8' -e 'en_US.utf8')

pass() { passed=$((passed + 1)); printf 'ok   %s\n' "$1"; }
fail() { failed=$((failed + 1)); printf 'FAIL %s\n' "$1"; [ -n "${2:-}" ] && printf '     %s\n' "$2"; return 0; }

new_home() {
  H="$TMP_ROOT/home-$1"
  rm -rf "$H"
  mkdir -p "$H"
}

state_dir() { printf '%s' "$H/.claude/session-kit/state"; }
rules_file() { printf '%s' "$H/.claude/session-kit/rules.md"; }

# run_hook <script> <stdin text> [hook arguments...]
# Git sees only the test HOME's config (no system config, no XDG_CONFIG_HOME
# unless TEST_XDG sets one) and finds no repo above $TMP_ROOT. The hook's
# stderr goes to $TMP_ROOT/stderr.
run_hook() {
  local script=$1 input=$2
  shift 2
  OUT=$(printf '%s' "$input" | env -i HOME="$H" PATH="$PATH" LC_ALL="$TEST_LOCALE" \
    SK_DISCORD_UNAME="$TEST_UNAME" CLAUDE_PLUGIN_ROOT="$TEST_PLUGIN_ROOT" \
    CLAUDE_CODE_ENTRYPOINT="$TEST_ENTRYPOINT" XDG_CONFIG_HOME="$TEST_XDG" \
    GIT_CONFIG_NOSYSTEM=1 GIT_CEILING_DIRECTORIES="$TMP_ROOT" \
    "$script" "$@" 2>"$TMP_ROOT/stderr")
  STATUS=$?
}

start_input() { printf '{"session_id":"%s","transcript_path":"/tmp/t.jsonl","cwd":"/tmp","hook_event_name":"SessionStart","source":"%s"}' "$1" "$2"; }
subagent_input() { printf '{"session_id":"%s","cwd":"/tmp","hook_event_name":"SubagentStart","agent_id":"agent-1","agent_type":"Explore"}' "$1"; }

has() { case $OUT in *"$1"*) return 0 ;; *) return 1 ;; esac; }
expect_has() { if has "$2"; then pass "$1"; else fail "$1" "missing: $2"; fi; }
expect_lacks() { if has "$2"; then fail "$1" "unexpected: $2"; else pass "$1"; fi; }
# expect_line <name> <text>: one line of the output is exactly <text>
expect_line() { if printf '%s\n' "$OUT" | grep -q -x -F -e "$2"; then pass "$1"; else fail "$1" "no line: $2"; fi; }
expect_status0() { if [ "$STATUS" -eq 0 ]; then pass "$1"; else fail "$1" "exit status $STATUS"; fi; }
expect_under() { # <name> <limit>
  local n
  n=$(printf '%s' "$OUT" | wc -c | tr -d ' ')
  if [ "$n" -lt "$2" ]; then pass "$1 ($n bytes)"; else fail "$1" "$n bytes, limit $2"; fi
}

# make_file <path> <bytes>: write exactly <bytes> bytes of text lines
make_file() {
  mkdir -p "$(dirname "$1")"
  awk -v n="$2" 'BEGIN { for (i = 0; i < n - 1; i++) printf "%s", (i % 80 == 79 ? "\n" : "x"); printf "\n" }' > "$1"
}

json_valid() { printf '%s' "$OUT" | python3 -c 'import json,sys;json.load(sys.stdin)' 2>/dev/null; }

START_LINE="invoke the session-kit:start skill"
HINT="no rules file yet"
NO_ASK="don't ask the startup questions again"
OFFER_LINE="Discord: not offered yet."
SETUP_LINE="Discord: turned on, but the helper isn't installed."
UPDATE_LINE="Updating the Discord helper to"

echo "== files"
for f in "$SESSION_START" "$SUBAGENT_START" "$DISCORD" "$GUARD" "$WORKFLOW_IGNORE"; do
  if [ -x "$f" ]; then pass "$(basename "$f") is executable"; else fail "$(basename "$f") is executable"; fi
done
if python3 - "$HOOKS_JSON" <<'PY' 2>/dev/null
import json, sys
hooks = json.load(open(sys.argv[1]))["hooks"]
ss = hooks["SessionStart"][0]
assert set(ss["matcher"].split("|")) >= {"startup", "clear", "compact", "resume"}
assert "${CLAUDE_PLUGIN_ROOT}/hooks/session-start.sh" in ss["hooks"][0]["command"]
assert "${CLAUDE_PLUGIN_ROOT}/hooks/subagent-start.sh" in hooks["SubagentStart"][0]["hooks"][0]["command"]
PY
then pass "hooks.json wires both hooks through CLAUDE_PLUGIN_ROOT"; else fail "hooks.json wires both hooks through CLAUDE_PLUGIN_ROOT"; fi
if python3 - "$HOOKS_JSON" <<'PY' 2>/dev/null
import json, sys
hooks = json.load(open(sys.argv[1]))["hooks"]
want = {
    "SessionEnd": (None, "session-end"),
    "Notification": ("permission_prompt|elicitation_dialog", "notification"),
    "PreToolUse": ("AskUserQuestion", "pre-ask"),
    "PostToolUse": ("AskUserQuestion", "post-ask"),
    "UserPromptSubmit": (None, "prompt"),
    "Stop": (None, "stop"),
}
for event, (matcher, arg) in want.items():
    groups = [g for g in hooks[event] if any("/hooks/discord.sh" in h["command"] for h in g["hooks"])]
    assert len(groups) == 1, event
    assert groups[0].get("matcher") == matcher, event
    handler = groups[0]["hooks"][0]
    assert handler["type"] == "command", event
    assert handler["command"] == '"${CLAUDE_PLUGIN_ROOT}/hooks/discord.sh" ' + arg, event
    assert handler["timeout"] == 10, event
PY
then pass "hooks.json wires the Discord events to discord.sh"; else fail "hooks.json wires the Discord events to discord.sh"; fi
if python3 - "$HOOKS_JSON" "$DISCORD" <<'PY' 2>/dev/null
import json, re, sys
hooks = json.load(open(sys.argv[1]))["hooks"]
accepted = re.search(r"\n\s*((?:[a-z-]+ \| )+[a-z-]+)\) ;;", open(sys.argv[2]).read()).group(1).split(" | ")
wired = [m.group(1) for groups in hooks.values() for g in groups for h in g["hooks"]
         for m in [re.search(r'/hooks/discord\.sh" ([a-z-]+)$', h["command"])] if m]
assert wired and all(arg in accepted for arg in wired), (wired, accepted)
PY
then pass "every event hooks.json sends to discord.sh is one it runs"; else fail "every event hooks.json sends to discord.sh is one it runs"; fi
if python3 - "$HOOKS_JSON" <<'PY' 2>/dev/null
import json, re, sys
hooks = json.load(open(sys.argv[1]))["hooks"]
pre = hooks["PreToolUse"]
assert [g.get("matcher") for g in pre].count("AskUserQuestion") == 1
groups = [g for g in pre if any("/hooks/autonomous-guard.sh" in h["command"] for h in g["hooks"])]
assert len(groups) == 1, groups
matcher = groups[0]["matcher"]
assert set(matcher.split("|")) == {"mcp__ccd_turn__wrap_up", "mcp__ccd_session__start_session"}, matcher
for name in ("mcp__ccd_turn__wrap_up", "mcp__ccd_session__start_session"):
    assert re.fullmatch(matcher, name), name
for name in ("AskUserQuestion", "mcp__ccd_turn__update_plan", "Bash"):
    assert not re.fullmatch(matcher, name), name
handler = groups[0]["hooks"][0]
assert handler["type"] == "command"
assert handler["command"] == '"${CLAUDE_PLUGIN_ROOT}/hooks/autonomous-guard.sh"'
assert handler["timeout"] == 10
PY
then pass "hooks.json runs autonomous-guard.sh before wrap_up and start_session"; else fail "hooks.json runs autonomous-guard.sh before wrap_up and start_session"; fi
if python3 - "$PLUGIN_DIR" <<'PY' 2>/dev/null
import json, os, sys
root = sys.argv[1]
modules = json.load(open(os.path.join(root, "hooks/hooks.json")))["modules"]
assert modules == ["./pane/register.tsx"], modules
assert os.path.isfile(os.path.join(root, "hooks/pane/register.tsx"))
types = json.load(open(os.path.join(root, ".claude-plugin/plugin.json")))["types"]
assert os.path.isfile(os.path.join(root, types)), types
PY
then pass "the checklist pane's module and types are part of session-kit"; else fail "the checklist pane's module and types are part of session-kit"; fi
if python3 - "$ROOT" <<'PY' 2>/dev/null
import json, os, sys
root = sys.argv[1]
plugins = json.load(open(os.path.join(root, ".claude-plugin/marketplace.json")))["plugins"]
names = [p["name"] for p in plugins]
assert "checklist-pane" not in names, names
assert len(names) == len(set(names)), names
kit = [p for p in plugins if p["name"] == "session-kit"]
assert len(kit) == 1 and kit[0]["source"] == "./plugins/session-kit", kit
assert "checklist pane" in kit[0]["description"].lower(), kit[0]["description"]
for p in plugins:
    if isinstance(p["source"], str) and p["source"].startswith("./"):
        assert os.path.isfile(os.path.join(root, p["source"], ".claude-plugin/plugin.json")), p["source"]
PY
then pass "the marketplace lists session-kit with its checklist pane and no separate checklist-pane"; else fail "the marketplace lists session-kit with its checklist pane and no separate checklist-pane"; fi

echo "== session-start: startup and clear"
new_home startup
run_hook "$SESSION_START" "$(start_input s-one startup)"
expect_status0 "startup exits 0"
expect_has "startup prints the session id" "Session id: s-one"
expect_has "startup prints the state file path" "State file: $(state_dir)/s-one.json"
expect_has "startup asks for the start skill" "$START_LINE"
expect_has "first run with no rules file gives the hint" "$HINT"
expect_lacks "startup restates no setup" "Session setup (restored)"

run_hook "$SESSION_START" "$(start_input s-two clear)"
expect_has "clear asks for the start skill" "$START_LINE"
expect_has "clear prints the session id" "Session id: s-two"

echo "== session-start: rules hint only on first run"
new_home hint
mkdir -p "$(state_dir)"
echo '{"workflow":"single"}' > "$(state_dir)/s-own.json"
run_hook "$SESSION_START" "$(start_input s-own startup)"
expect_has "this session's own state file still counts as first run" "$HINT"
echo '{"workflow":"single"}' > "$(state_dir)/other-session.json"
run_hook "$SESSION_START" "$(start_input s-own startup)"
expect_lacks "another session's state file stops the hint" "$HINT"

echo "== session-start: compact, resume and fork"
new_home restore
mkdir -p "$(state_dir)"
cat > "$(state_dir)/s-multi.json" <<'JSON'
{
  "workflow": "multi",
  "autonomous": {
    "on": true,
    "scope": "session",
    "keepAwakeTaskId": "b1",
    "heartbeatCronId": "c1",
    "resetWakeCronId": "w1",
    "resetWakeAt": "2026-11-04T14:41Z"
  },
  "updatedAt": "2026-11-04T10:00:00Z"
}
JSON
run_hook "$SESSION_START" "$(start_input s-multi compact)"
expect_status0 "compact exits 0"
expect_has "compact restates the saved setup" "Session setup (restored): Workflow: multi-agent · Agent model: same as session · Autonomous: ON (this session)"
expect_has "compact says not to ask again" "$NO_ASK"
expect_has "compact says not to toggle autonomous mode" "don't toggle autonomous mode"
expect_lacks "compact doesn't ask for the start skill" "$START_LINE"
expect_has "compact prints the session id" "Session id: s-multi"
expect_lacks "compact has no resume-only restart note" "have stopped"
expect_lacks "compact doesn't restart the usage-limit wake-up" "usage-limit wake-up"

echo '{"workflow":"single","autonomous":{"on":true,"scope":"task","task":"fix the \"build\""},"updatedAt":"x"}' > "$(state_dir)/s-task.json"
run_hook "$SESSION_START" "$(start_input s-task resume)"
expect_has "resume restates a task-scoped setup" 'Workflow: single-agent · Autonomous: ON (until fix the "build" is done)'
expect_lacks "resume doesn't ask for the start skill" "$START_LINE"
expect_has "resume with autonomous on notes stopped background work" "have stopped"
expect_has "resume with autonomous on says the usage-limit wake-up stopped too" "usage-limit wake-up"
expect_has "resume with autonomous on says to schedule the wake-up again" "keep-awake, the heartbeat and the usage-limit wake-up again"

echo '{"workflow":"multi","autonomous":{"on":false},"updatedAt":"x"}' > "$(state_dir)/s-off.json"
run_hook "$SESSION_START" "$(start_input s-off resume)"
expect_has "resume restates autonomous off" "Workflow: multi-agent · Agent model: same as session · Autonomous: OFF"
expect_lacks "resume with autonomous off has no restart note" "have stopped"
expect_lacks "resume with autonomous off doesn't mention the usage-limit wake-up" "usage-limit wake-up"

run_hook "$SESSION_START" "$(start_input s-none compact)"
expect_lacks "compact without a state file restates nothing" "Session setup (restored)"
expect_lacks "compact without a state file doesn't ask for the start skill" "$START_LINE"
expect_has "compact without a state file says not to ask again" "$NO_ASK"

run_hook "$SESSION_START" "$(start_input s-fork fork)"
expect_lacks "fork doesn't ask for the start skill" "$START_LINE"
expect_has "fork says not to ask again" "$NO_ASK"

echo "== session-start: .list.json task file"
new_home tasklist
list_input() { printf '{"session_id":"s-l","cwd":"%s","hook_event_name":"SessionStart","source":"%s"}' "$1" "${2:-startup}"; }
LIST_LINE="holds this project's task queue and status checklist. Read it before starting work, and keep it current as the session-kit:checklist skill describes. Waiting items never start on their own."
mkdir -p "$H/proj" "$H/mdonly" "$H/empty" "$H/my proj" "$H/dirlist/.list.json"
echo '{"version":1}' > "$H/proj/.list.json"
printf '# Proj progress\n' > "$H/proj/.list.md"
printf '# Proj progress\n' > "$H/mdonly/.list.md"
echo '{"version":1}' > "$H/my proj/.list.json"
for src in startup clear compact resume fork; do
  run_hook "$SESSION_START" "$(list_input "$H/proj" "$src")"
  expect_status0 "$src with a .list.json exits 0"
  expect_line "$src names the .list.json" "Task list: $H/proj/.list.json $LIST_LINE"
done
run_hook "$SESSION_START" "$(list_input "$H/mdonly")"
expect_line "a lone .list.md is named" "Task list: $H/mdonly/.list.md $LIST_LINE"
run_hook "$SESSION_START" "$(list_input "$H/proj/")"
expect_has "a cwd with a trailing slash gives one slash" "Task list: $H/proj/.list.json $LIST_LINE"
run_hook "$SESSION_START" "$(list_input "$(printf '%s' "$H/my proj" | sed 's#/#\\/#g')")"
expect_has "an escaped cwd with a space is found" "Task list: $H/my proj/.list.json $LIST_LINE"
run_hook "$SESSION_START" "$(list_input "$H/empty")"
expect_lacks "no list file, no line" "Task list:"
run_hook "$SESSION_START" "$(list_input "$H/dirlist")"
expect_lacks "a .list.json folder isn't named" "Task list:"
run_hook "$SESSION_START" "$(list_input "$H/missing")"
expect_status0 "a missing cwd exits 0"
expect_lacks "a missing cwd names nothing" "Task list:"
run_hook "$SESSION_START" '{"session_id":"s-l","hook_event_name":"SessionStart","source":"startup"}'
expect_status0 "no cwd exits 0"
expect_lacks "no cwd names nothing" "Task list:"
run_hook "$SESSION_START" "$(list_input "$H/proj")"
nth() { printf '%s\n' "$OUT" | grep -n -F -e "$1" | head -n 1 | cut -d: -f1; }
if [ "$(nth "Task list:")" -gt "$(nth "State file:")" ]; then pass "the task list line comes after the session lines"; else fail "the task list line comes after the session lines"; fi

echo "== session-start: cloud agents"
new_home cloud
mkdir -p "$(state_dir)"
RESTORED="Session setup (restored):"
CLOUD_RULES="Cloud agent rules: the session-kit plugin folder/skills/start/cloud.md (read it before dispatching)."
# line_of <text>: the number of the first output line that contains <text>
line_of() { printf '%s\n' "$OUT" | grep -n -F -e "$1" | head -n 1 | cut -d: -f1; }

cat > "$(state_dir)/s-c-unknown.json" <<'JSON'
{
  "workflow": "multi",
  "autonomous": { "on": false },
  "cloud": { "on": true, "remote": "unknown" },
  "updatedAt": "2026-11-06T10:00:00Z"
}
JSON
run_hook "$SESSION_START" "$(start_input s-c-unknown compact)"
expect_status0 "cloud on, remote unknown exits 0"
expect_line "cloud on, remote unknown restates Cloud agents: ON" "$RESTORED Workflow: multi-agent · Agent model: same as session · Autonomous: OFF · Cloud agents: ON"
expect_line "cloud on, remote unknown prints the Cloud agent rules line" "$CLOUD_RULES"
setup_at=$(line_of "$RESTORED"); rules_at=$(line_of "Cloud agent rules:")
if [ -n "$setup_at" ] && [ -n "$rules_at" ] && [ "$rules_at" -gt "$setup_at" ]; then pass "the Cloud agent rules line follows the restated setup"; else fail "the Cloud agent rules line follows the restated setup" "setup line $setup_at, rules line $rules_at"; fi

echo '{"workflow":"multi","autonomous":{"on":false},"cloud":{"on":true,"remote":"available"},"updatedAt":"x"}' > "$(state_dir)/s-c-avail.json"
run_hook "$SESSION_START" "$(start_input s-c-avail compact)"
expect_line "cloud on, remote available restates Cloud agents: ON" "$RESTORED Workflow: multi-agent · Agent model: same as session · Autonomous: OFF · Cloud agents: ON"
expect_line "cloud on, remote available prints the Cloud agent rules line" "$CLOUD_RULES"

echo '{"workflow":"multi","cloud":{"on":true},"updatedAt":"x"}' > "$(state_dir)/s-c-noremote.json"
run_hook "$SESSION_START" "$(start_input s-c-noremote compact)"
expect_line "cloud on with no remote key restates Cloud agents: ON" "$RESTORED Workflow: multi-agent · Agent model: same as session · Autonomous: OFF · Cloud agents: ON"

echo '{"workflow":"multi","autonomous":{"on":false},"cloud":{"on":true,"remote":"unavailable"},"updatedAt":"x"}' > "$(state_dir)/s-c-unavail.json"
run_hook "$SESSION_START" "$(start_input s-c-unavail compact)"
expect_line "cloud on, remote unavailable restates running locally" "$RESTORED Workflow: multi-agent · Agent model: same as session · Autonomous: OFF · Cloud agents: ON (running locally: not available)"
expect_line "cloud on, remote unavailable still prints the Cloud agent rules line" "$CLOUD_RULES"

echo '{"workflow":"multi","autonomous":{"on":false},"cloud":{"on":false},"updatedAt":"x"}' > "$(state_dir)/s-c-off.json"
run_hook "$SESSION_START" "$(start_input s-c-off compact)"
expect_line "cloud off restates Cloud agents: OFF" "$RESTORED Workflow: multi-agent · Agent model: same as session · Autonomous: OFF · Cloud agents: OFF"
expect_lacks "cloud off doesn't print the Cloud agent rules line" "Cloud agent rules:"

echo '{"workflow":"multi","autonomous":{"on":true,"scope":"session"},"updatedAt":"x"}' > "$(state_dir)/s-c-none.json"
run_hook "$SESSION_START" "$(start_input s-c-none compact)"
expect_line "no cloud object restates the setup as before" "$RESTORED Workflow: multi-agent · Agent model: same as session · Autonomous: ON (this session)"
expect_lacks "no cloud object restates no Cloud agents text" "Cloud agents"
expect_lacks "no cloud object prints no Cloud agent rules line" "Cloud agent rules:"

echo '{"workflow":"single","autonomous":{"on":true,"scope":"session"},"cloud":{"on":false},"updatedAt":"x"}' > "$(state_dir)/s-c-auto-first.json"
run_hook "$SESSION_START" "$(start_input s-c-auto-first compact)"
expect_line "autonomous on + cloud off restates Autonomous: ON (this session)" "$RESTORED Workflow: single-agent · Autonomous: ON (this session) · Cloud agents: OFF"
echo '{"workflow":"single","cloud":{"on":false},"autonomous":{"on":true,"scope":"session"},"updatedAt":"x"}' > "$(state_dir)/s-c-cloud-first.json"
run_hook "$SESSION_START" "$(start_input s-c-cloud-first compact)"
expect_line "cloud off + autonomous on (keys swapped) restates Autonomous: ON (this session)" "$RESTORED Workflow: single-agent · Autonomous: ON (this session) · Cloud agents: OFF"

echo '{"workflow":"multi","autonomous":{"on":true,"scope":"session"},"cloud":{"on":false},"updatedAt":"x"}' > "$(state_dir)/s-c-resume-on.json"
run_hook "$SESSION_START" "$(start_input s-c-resume-on resume)"
expect_has "resume with autonomous on, cloud off still prints the keep-awake note" "have stopped"
echo '{"workflow":"multi","autonomous":{"on":false},"cloud":{"on":true,"remote":"unknown"},"updatedAt":"x"}' > "$(state_dir)/s-c-resume-off.json"
run_hook "$SESSION_START" "$(start_input s-c-resume-off resume)"
expect_lacks "resume with autonomous off, cloud on doesn't print the keep-awake note" "have stopped"

echo '{"workflow":"single","autonomous":{"on":true,"scope":"task","task":"fix {x} in the parser"},"updatedAt":"x"}' > "$(state_dir)/s-c-braces.json"
run_hook "$SESSION_START" "$(start_input s-c-braces resume)"
expect_line "a task with braces in it restates as before" "$RESTORED Workflow: single-agent · Autonomous: ON (until fix {x} in the parser is done)"
expect_has "resume with a braced task and autonomous on prints the keep-awake note" "have stopped"

echo "== session-start: agent cap"
cat > "$(state_dir)/s-a-four.json" <<'JSON'
{
  "workflow": "multi",
  "agentCap": 4,
  "autonomous": { "on": false },
  "cloud": { "on": false },
  "updatedAt": "2026-11-30T10:00:00Z"
}
JSON
run_hook "$SESSION_START" "$(start_input s-a-four compact)"
expect_status0 "agent cap 4 exits 0"
expect_line "agent cap 4 restates Agents: 4 at once after the workflow" "$RESTORED Workflow: multi-agent · Agents: 4 at once · Agent model: same as session · Autonomous: OFF · Cloud agents: OFF"

echo '{"workflow":"multi","autonomous":{"on":true,"scope":"session"},"agentCap":null,"updatedAt":"x"}' > "$(state_dir)/s-a-null.json"
run_hook "$SESSION_START" "$(start_input s-a-null compact)"
expect_line "agent cap null restates Agents: no cap" "$RESTORED Workflow: multi-agent · Agents: no cap · Agent model: same as session · Autonomous: ON (this session)"

echo '{"workflow":"multi","autonomous":{"on":false},"cloud":{"on":true,"remote":"unknown"},"updatedAt":"x"}' > "$(state_dir)/s-a-missing.json"
run_hook "$SESSION_START" "$(start_input s-a-missing compact)"
expect_line "no agentCap field restates the setup as before" "$RESTORED Workflow: multi-agent · Agent model: same as session · Autonomous: OFF · Cloud agents: ON"
expect_lacks "no agentCap field restates no Agents text" "Agents:"

echo '{"workflow":"multi","agentCap":12,"autonomous":{"on":false},"updatedAt":"x"}' > "$(state_dir)/s-a-typed.json"
run_hook "$SESSION_START" "$(start_input s-a-typed resume)"
expect_line "a typed agent cap of 12 restates Agents: 12 at once" "$RESTORED Workflow: multi-agent · Agents: 12 at once · Agent model: same as session · Autonomous: OFF"

echo '{"workflow":"single","agentCap":4,"autonomous":{"on":false},"updatedAt":"x"}' > "$(state_dir)/s-a-single.json"
run_hook "$SESSION_START" "$(start_input s-a-single compact)"
expect_line "a single-agent session restates no agent cap" "$RESTORED Workflow: single-agent · Autonomous: OFF"

echo '{"workflow":"multi","agentCap":2,"autonomous":{"on":true,"scope":"task","task":"set \"agentCap\":9 in the config"},"updatedAt":"x"}' > "$(state_dir)/s-a-quoted.json"
run_hook "$SESSION_START" "$(start_input s-a-quoted compact)"
expect_line "agentCap quoted in the task text doesn't replace the real cap" "$RESTORED Workflow: multi-agent · Agents: 2 at once · Agent model: same as session · Autonomous: ON (until set \"agentCap\":9 in the config is done)"

for bad in '"lots"' 0 -3 '4.5' true; do
  echo '{"workflow":"multi","agentCap":'"$bad"',"autonomous":{"on":false},"updatedAt":"x"}' > "$(state_dir)/s-a-bad.json"
  run_hook "$SESSION_START" "$(start_input s-a-bad compact)"
  expect_line "an agentCap of $bad restates no Agents part" "$RESTORED Workflow: multi-agent · Agent model: same as session · Autonomous: OFF"
done

echo "== session-start: agent model"
echo '{"workflow":"multi","agentCap":4,"agentModels":"adaptive","autonomous":{"on":false},"cloud":{"on":false},"updatedAt":"x"}' > "$(state_dir)/s-m-adaptive.json"
run_hook "$SESSION_START" "$(start_input s-m-adaptive compact)"
expect_line "agentModels adaptive restates Agent model: adaptive after the agents" "$RESTORED Workflow: multi-agent · Agents: 4 at once · Agent model: adaptive · Autonomous: OFF · Cloud agents: OFF"

echo '{"workflow":"multi","agentCap":null,"agentModels":"adaptive","autonomous":{"on":false},"updatedAt":"x"}' > "$(state_dir)/s-m-nocap.json"
run_hook "$SESSION_START" "$(start_input s-m-nocap resume)"
expect_line "adaptive with no agent cap restates both parts" "$RESTORED Workflow: multi-agent · Agents: no cap · Agent model: adaptive · Autonomous: OFF"

echo '{"workflow":"multi","agentCap":4,"agentModels":"inherit","autonomous":{"on":false},"updatedAt":"x"}' > "$(state_dir)/s-m-inherit.json"
run_hook "$SESSION_START" "$(start_input s-m-inherit compact)"
expect_line "agentModels inherit restates Agent model: same as session" "$RESTORED Workflow: multi-agent · Agents: 4 at once · Agent model: same as session · Autonomous: OFF"

echo '{"workflow":"multi","agentCap":4,"autonomous":{"on":false},"updatedAt":"x"}' > "$(state_dir)/s-m-missing.json"
run_hook "$SESSION_START" "$(start_input s-m-missing compact)"
expect_line "no agentModels field in a multi-agent file restates same as session" "$RESTORED Workflow: multi-agent · Agents: 4 at once · Agent model: same as session · Autonomous: OFF"

echo '{"workflow":"multi","autonomous":{"on":false},"updatedAt":"x"}' > "$(state_dir)/s-m-old.json"
run_hook "$SESSION_START" "$(start_input s-m-old compact)"
expect_line "an old multi-agent file with no cap and no model restates same as session" "$RESTORED Workflow: multi-agent · Agent model: same as session · Autonomous: OFF"

for bad in '"turbo"' '""' 3 true null; do
  echo '{"workflow":"multi","agentCap":4,"agentModels":'"$bad"',"autonomous":{"on":false},"updatedAt":"x"}' > "$(state_dir)/s-m-bad.json"
  run_hook "$SESSION_START" "$(start_input s-m-bad compact)"
  expect_line "an agentModels of $bad restates same as session" "$RESTORED Workflow: multi-agent · Agents: 4 at once · Agent model: same as session · Autonomous: OFF"
done

echo '{"workflow":"single","agentCap":4,"agentModels":"adaptive","autonomous":{"on":false},"updatedAt":"x"}' > "$(state_dir)/s-m-single.json"
run_hook "$SESSION_START" "$(start_input s-m-single compact)"
expect_line "a single-agent session restates no agent model" "$RESTORED Workflow: single-agent · Autonomous: OFF"
expect_lacks "a single-agent session prints no Agent model text" "Agent model"

echo '{"workflow":"multi","agentCap":2,"agentModels":"inherit","autonomous":{"on":true,"scope":"task","task":"set \"agentModels\":\"adaptive\" in the config"},"updatedAt":"x"}' > "$(state_dir)/s-m-quoted.json"
run_hook "$SESSION_START" "$(start_input s-m-quoted compact)"
expect_line "agentModels quoted in the task text doesn't replace the real value" "$RESTORED Workflow: multi-agent · Agents: 2 at once · Agent model: same as session · Autonomous: ON (until set \"agentModels\":\"adaptive\" in the config is done)"

TEST_PLUGIN_ROOT="$TMP_ROOT/plugin-root"
run_hook "$SESSION_START" "$(start_input s-c-unknown compact)"
expect_line "the Cloud agent rules line uses CLAUDE_PLUGIN_ROOT" "Cloud agent rules: $TMP_ROOT/plugin-root/skills/start/cloud.md (read it before dispatching)."
TEST_PLUGIN_ROOT=""

echo "== session-start: rules file"
new_home rules
mkdir -p "$(dirname "$(rules_file)")"
printf '# My rules\n\n- Use "double quotes" and C:\\back\\slashes.\n- Caf\xc3\xa9 \xe2\x9c\x93\n' > "$(rules_file)"
rules_text=$(cat "$(rules_file)")
run_hook "$SESSION_START" "$(start_input s-r startup)"
expect_has "a small rules file is included whole" "$rules_text"
expect_lacks "an included rules file gives no hint" "$HINT"
expect_lacks "a small rules file gives no read note" "Read tool"

make_file "$(rules_file)" 8000
rules_text=$(cat "$(rules_file)")
run_hook "$SESSION_START" "$(start_input s-r startup)"
expect_has "a rules file of exactly 8000 bytes is included whole" "$rules_text"
expect_under "startup output with an 8000-byte rules file stays under 10,000" 10000

mkdir -p "$(state_dir)"
echo '{"workflow":"multi","autonomous":{"on":true,"scope":"task","task":"'"$(awk 'BEGIN{for(i=0;i<600;i++)printf "t"}')"'"}}' > "$(state_dir)/s-r.json"
run_hook "$SESSION_START" "$(start_input s-r resume)"
expect_has "resume restates a setup with a long task" "Session setup (restored): Workflow: multi-agent"
expect_has "a long task is cut short in the restated line" "ttt... is done)"
expect_has "resume output still includes the 8000-byte rules file" "$rules_text"
expect_under "resume output with a long task and an 8000-byte rules file stays under 10,000" 10000

make_file "$(rules_file)" 8001
run_hook "$SESSION_START" "$(start_input s-r startup)"
expect_has "a rules file over 8000 bytes gives the read note" "Read tool"
expect_has "the read note gives the file size" "8001 bytes"
expect_has "the read note gives the file path" "$(rules_file)"
expect_lacks "a rules file over 8000 bytes isn't included" "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
expect_under "output with a large rules file stays small" 3000

echo "== session-start: boss and workers"
MAIN_CHAT="Boss and workers: the user's Claude Duet main chat may hand you work"
new_home mainchat
for src in startup clear compact resume fork; do
  run_hook "$SESSION_START" "$(start_input s-mc "$src")"
  expect_has "$src gives the boss-and-workers note" "$MAIN_CHAT"
done
expect_has "the note names the rules file without a plugin root" "the session-kit plugin folder/skills/start/main-chat.md"
TEST_PLUGIN_ROOT="$TMP_ROOT/plugin-root"
run_hook "$SESSION_START" "$(start_input s-mc startup)"
TEST_PLUGIN_ROOT=""
expect_has "the note's path uses CLAUDE_PLUGIN_ROOT" "Read $TMP_ROOT/plugin-root/skills/start/main-chat.md first."
if [ -f "$PLUGIN_DIR/skills/start/main-chat.md" ]; then pass "skills/start/main-chat.md exists"; else fail "skills/start/main-chat.md exists"; fi
run_hook "$SESSION_START" "$(start_input '../../etc/x' startup)"
expect_lacks "a bad session id gives no note" "$MAIN_CHAT"

echo "== session-start: cloud session without a rules file"
new_home cloudrules
OUT=$(printf '%s' "$(start_input s-cr startup)" | env -i HOME="$H" PATH="$PATH" CLAUDE_CODE_REMOTE=true "$SESSION_START" 2>/dev/null); STATUS=$?
expect_status0 "a cloud session exits 0"
expect_has "a cloud session says the rules file isn't here" "This is a cloud session"
expect_lacks "a cloud session gives no first-run hint" "$HINT"
expect_has "a cloud session still gives the note" "$MAIN_CHAT"
mkdir -p "$(dirname "$(rules_file)")"
printf '# Cloud rules\n' > "$(rules_file)"
OUT=$(printf '%s' "$(start_input s-cr startup)" | env -i HOME="$H" PATH="$PATH" CLAUDE_CODE_REMOTE=true "$SESSION_START" 2>/dev/null); STATUS=$?
expect_has "a cloud session with a rules file loads it" "# Cloud rules"
expect_lacks "a cloud session with a rules file gives no cloud note" "This is a cloud session"

echo "== session-start: pruning"
new_home prune
mkdir -p "$(state_dir)"
echo '{}' > "$(state_dir)/old-session.json"
echo '{}' > "$(state_dir)/recent-session.json"
echo '{"workflow":"multi"}' > "$(state_dir)/s-old-self.json"
touch -t 202001010000 "$(state_dir)/old-session.json" "$(state_dir)/s-old-self.json"
run_hook "$SESSION_START" "$(start_input s-old-self resume)"
if [ ! -e "$(state_dir)/old-session.json" ]; then pass "state files older than 30 days are pruned"; else fail "state files older than 30 days are pruned"; fi
if [ -e "$(state_dir)/recent-session.json" ]; then pass "recent state files are kept"; else fail "recent state files are kept"; fi
if [ -e "$(state_dir)/s-old-self.json" ]; then pass "the current session's state file is kept"; else fail "the current session's state file is kept"; fi
expect_has "an old state file of the current session is still restated" "Workflow: multi-agent"

echo "== session-start: bad input"
new_home bad
run_hook "$SESSION_START" ""
expect_status0 "empty stdin exits 0"
if [ -z "$OUT" ]; then pass "empty stdin prints nothing"; else fail "empty stdin prints nothing" "$OUT"; fi
run_hook "$SESSION_START" "not json at all {"
expect_status0 "garbage stdin exits 0"
run_hook "$SESSION_START" "$(start_input '../../etc/x' startup)"
expect_status0 "a session id with path characters exits 0"
expect_lacks "a session id with path characters is not used in a path" "State file:"
OUT=$(env -i HOME="$H" PATH="$PATH" "$SESSION_START" </dev/null 2>/dev/null); STATUS=$?
expect_status0 "no stdin at all exits 0"
OUT=$(printf '%s' "$(start_input s-nohome startup)" | env -i PATH="$PATH" "$SESSION_START" 2>/dev/null); STATUS=$?
expect_status0 "unset HOME exits 0"

echo "== subagent-start"
new_home sub
run_hook "$SUBAGENT_START" "$(subagent_input s-sub)"
expect_status0 "subagent-start exits 0 without a rules file"
if json_valid; then pass "output without a rules file is valid JSON"; else fail "output without a rules file is valid JSON" "$OUT"; fi
expect_has "output says it is a subagent" "subagent"
expect_has "output says not to run the start skill" "session-kit:start"
expect_has "output names the event" '"hookEventName":"SubagentStart"'
expect_has "output says to report to the agent that started it" "report to the agent that started you"

mkdir -p "$(dirname "$(rules_file)")"
printf '# Rules "quoted"\n\nPath: C:\\Program Files\\dir\\\n\tTabbed line\nCarriage\rreturn\nControl:\001\002\037 end\nUnicode: caf\xc3\xa9 \xe2\x80\x94 na\xc3\xafve \xe2\x9c\x93 \xe6\x97\xa5\xe6\x9c\xac\xe8\xaa\x9e\n{"json": "inside"}\n' > "$(rules_file)"
run_hook "$SUBAGENT_START" "$(subagent_input s-sub)"
expect_status0 "subagent-start exits 0 with a tricky rules file"
if json_valid; then pass "output with quotes, backslashes, tabs, control characters and non-ASCII is valid JSON"; else fail "output with quotes, backslashes, tabs, control characters and non-ASCII is valid JSON" "$OUT"; fi
if printf '%s' "$OUT" | python3 -c '
import json, sys
out = json.load(sys.stdin)["hookSpecificOutput"]
rules = open(sys.argv[1], encoding="utf-8", newline="").read()
assert out["hookEventName"] == "SubagentStart"
assert rules in out["additionalContext"], "rules text not found intact"
' "$(rules_file)" 2>/dev/null
then pass "the rules file round-trips intact through the JSON"; else fail "the rules file round-trips intact through the JSON"; fi
expect_under "subagent output stays under 10,000" 10000
if [ -n "$UTF8_LOCALE" ]; then
  TEST_LOCALE=$UTF8_LOCALE
  run_hook "$SUBAGENT_START" "$(subagent_input s-sub)"
  TEST_LOCALE=C
  if printf '%s' "$OUT" | python3 -c '
import json, sys
ctx = json.load(sys.stdin)["hookSpecificOutput"]["additionalContext"]
assert open(sys.argv[1], encoding="utf-8", newline="").read() in ctx
' "$(rules_file)" 2>/dev/null
  then pass "the rules file round-trips intact under $UTF8_LOCALE"; else fail "the rules file round-trips intact under $UTF8_LOCALE"; fi
else
  pass "no UTF-8 locale installed; skipped the UTF-8 locale check"
fi

make_file "$(rules_file)" 8000
run_hook "$SUBAGENT_START" "$(subagent_input s-sub)"
if json_valid; then pass "output with an 8000-byte rules file is valid JSON"; else fail "output with an 8000-byte rules file is valid JSON"; fi
if printf '%s' "$OUT" | python3 -c '
import json, sys
ctx = json.load(sys.stdin)["hookSpecificOutput"]["additionalContext"]
assert open(sys.argv[1], encoding="utf-8", newline="").read() in ctx
assert len(ctx) < 10000, len(ctx)
' "$(rules_file)" 2>/dev/null
then pass "an 8000-byte rules file is included whole and the context stays under 10,000"; else fail "an 8000-byte rules file is included whole and the context stays under 10,000"; fi

make_file "$(rules_file)" 9000
run_hook "$SUBAGENT_START" "$(subagent_input s-sub)"
if json_valid; then pass "output with a large rules file is valid JSON"; else fail "output with a large rules file is valid JSON"; fi
expect_has "a large rules file gives the read note" "Read tool"
expect_has "the read note gives the file size" "9000 bytes"
expect_lacks "a large rules file isn't included" "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"

run_hook "$SUBAGENT_START" ""
expect_status0 "subagent-start with empty stdin exits 0"
if [ -z "$OUT" ] || json_valid; then pass "subagent-start with empty stdin prints nothing or valid JSON"; else fail "subagent-start with empty stdin prints nothing or valid JSON" "$OUT"; fi
run_hook "$SUBAGENT_START" "garbage {"
expect_status0 "subagent-start with garbage stdin exits 0"
OUT=$(printf '%s' "$(subagent_input s-sub)" | env -i PATH="$PATH" "$SUBAGENT_START" 2>/dev/null); STATUS=$?
expect_status0 "subagent-start with unset HOME exits 0"
if [ -z "$OUT" ] || json_valid; then pass "subagent-start with unset HOME prints nothing or valid JSON"; else fail "subagent-start with unset HOME prints nothing or valid JSON" "$OUT"; fi

discord_dir() { printf '%s' "$H/.claude/session-kit/discord"; }
fake_bin() { printf '%s' "$H/.claude/session-kit/bin/sk-discord"; }
write_config() { mkdir -p "$(discord_dir)"; printf '%s\n' "$1" > "$(discord_dir)/config.json"; }
event_input() { printf '{"session_id":"s-d","transcript_path":"/tmp/t.jsonl","cwd":"/tmp","hook_event_name":"%s"}' "$1"; }
count_of() { printf '%s' "$OUT" | grep -c -F -e "$1"; }
expect_empty() { if [ -z "$OUT" ]; then pass "$1"; else fail "$1" "printed: $OUT"; fi; }
expect_file_has() { # <name> <file> <text>
  if [ -f "$2" ] && grep -q -F -e "$3" "$2"; then pass "$1"; else fail "$1" "$2 lacks: $3"; fi
}
expect_no_file() { if [ -e "$2" ]; then fail "$1" "$2: $(cat "$2")"; else pass "$1"; fi; }
# wait_for <file>: up to 3 seconds for a file written in the background
wait_for() { local i=0; while [ ! -s "$1" ] && [ "$i" -lt 30 ]; do sleep 0.1; i=$((i + 1)); done; }

# A stand-in for sk-discord. It records each call in $HOME/fake/ and acts on
# files there: version (what --version prints; the plugin's own version at
# first), sleep (hang for 30 seconds), fail (exit 1), output-<event> (what a
# hook call prints) and update-sleep (an update that takes 10 seconds).
install_fake() {
  mkdir -p "$(dirname "$(fake_bin)")" "$H/fake"
  printf '%s\n' "$REPO_VERSION" > "$H/fake/version"
  cat > "$(fake_bin)" <<'SH'
#!/usr/bin/env bash
f="$HOME/fake"
printf '%s\n' "$*" >> "$f/calls"
case ${1:-} in
  --version)
    cat "$f/version"
    ;;
  hook)
    cat > "$f/stdin-$2"
    printf '%s\n' "${CLAUDE_CODE_ENTRYPOINT:-}" > "$f/entrypoint-$2"
    if [ -e "$f/sleep" ]; then printf 'partial output\n'; sleep 30; fi
    if [ -e "$f/fail" ]; then printf 'error output\n'; exit 1; fi
    if [ -f "$f/output-$2" ]; then cat "$f/output-$2"; else printf 'fake %s output\n' "$2"; fi
    ;;
  update)
    printf '%s\n' "$*" >> "$f/updates"
    printf 'updating to %s\n' "${3:-}"
    if [ -e "$f/update-sleep" ]; then sleep 10; fi
    ;;
esac
exit 0
SH
  chmod 755 "$(fake_bin)"
}

# A plugin folder whose plugin.json has version 0.2.0.
PLUGIN_020="$TMP_ROOT/plugin-0.2.0"
mkdir -p "$PLUGIN_020/.claude-plugin"
printf '{\n  "name": "session-kit",\n  "version": "0.2.0"\n}\n' > "$PLUGIN_020/.claude-plugin/plugin.json"
REPO_VERSION=$(sed -n -E 's/.*"version"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/p' "$PLUGIN_DIR/.claude-plugin/plugin.json" | head -n 1)

DISCORD_EVENTS="session-start session-end notification pre-ask post-ask prompt stop"

echo "== discord: no helper installed"
new_home dnone
for ev in $DISCORD_EVENTS; do
  run_hook "$DISCORD" "$(event_input "$ev")" "$ev"
  expect_status0 "$ev with no helper exits 0"
  expect_empty "$ev with no helper prints nothing (Linux)"
done
run_hook "$DISCORD" "$(start_input s-d startup)"
expect_status0 "no event name exits 0"
expect_empty "no event name prints nothing"
run_hook "$DISCORD" "$(start_input s-d startup)" bogus
expect_status0 "an unknown event exits 0"
expect_empty "an unknown event prints nothing"
OUT=$(printf '%s' "$(start_input s-d startup)" | env -i PATH="$PATH" SK_DISCORD_UNAME=Darwin "$DISCORD" session-start 2>/dev/null); STATUS=$?
expect_status0 "unset HOME exits 0"
expect_empty "unset HOME prints nothing"
run_hook "$SESSION_START" "$(start_input s-d startup)"
expect_lacks "session-start on Linux with no config doesn't offer Discord" "$OFFER_LINE"

echo "== discord: first-run offer"
TEST_UNAME=Darwin
new_home doffer
run_hook "$DISCORD" "$(start_input s-d startup)" session-start
expect_status0 "first run on macOS exits 0"
expect_has "first run on macOS with no config.json offers Discord" "$OFFER_LINE"
expect_has "the offer names the start question" "Set up Discord now?"
expect_lacks "the offer isn't the set-up line" "$SETUP_LINE"
for ev in session-end notification pre-ask post-ask prompt stop; do
  run_hook "$DISCORD" "$(event_input "$ev")" "$ev"
  expect_empty "$ev prints nothing on a first run on macOS"
done
for src in clear ""; do
  run_hook "$DISCORD" "$(start_input s-d "$src")" session-start
  expect_has "source '$src' offers Discord" "$OFFER_LINE"
done
for src in compact resume fork; do
  run_hook "$DISCORD" "$(start_input s-d "$src")" session-start
  expect_empty "source $src doesn't offer Discord"
done
run_hook "$SESSION_START" "$(start_input s-d startup)"
if [ "$(count_of "$OFFER_LINE")" -eq 1 ]; then pass "session-start prints the offer once"; else fail "session-start prints the offer once" "count: $(count_of "$OFFER_LINE")"; fi
expect_has "session-start still asks for the start skill" "$START_LINE"
make_file "$(rules_file)" 8000
run_hook "$SESSION_START" "$(start_input s-d startup)"
expect_has "the offer follows an 8000-byte rules file" "$OFFER_LINE"
expect_under "startup output with an 8000-byte rules file and the offer stays under 10,000" 10000
if [ -e "$(discord_dir)" ]; then fail "the offer writes nothing" "$(discord_dir) exists"; else pass "the offer writes nothing"; fi

write_config '{"offered":true,"enabled":false}'
for ev in $DISCORD_EVENTS; do
  run_hook "$DISCORD" "$(event_input "$ev")" "$ev"
  expect_empty "$ev prints nothing once offered and declined"
done
run_hook "$DISCORD" "$(start_input s-d startup)" session-start
expect_empty "offered: true, enabled: false prints nothing"
write_config '{
  "offered": true,
  "enabled": false
}'
run_hook "$SESSION_START" "$(start_input s-d startup)"
expect_lacks "a declined offer isn't repeated" "$OFFER_LINE"
expect_lacks "a declined offer gives no set-up line" "$SETUP_LINE"

TEST_UNAME=""
new_home dreal
run_hook "$DISCORD" "$(start_input s-d startup)" session-start
if [ "$(uname -s)" = Darwin ]; then
  expect_has "with no override, uname Darwin offers Discord" "$OFFER_LINE"
else
  expect_empty "with no override, uname $(uname -s) offers nothing"
fi
TEST_UNAME=Darwin

echo "== discord: turned on but not installed"
new_home dsetup
write_config '{
  "enabled": true,
  "offered": true,
  "guildId": "123"
}'
run_hook "$DISCORD" "$(start_input s-d startup)" session-start
expect_status0 "enabled without a helper exits 0"
expect_has "enabled without a helper gives the set-up line" "$SETUP_LINE"
expect_has "the set-up line names the discord skill" "session-kit:discord"
expect_lacks "enabled without a helper doesn't offer" "$OFFER_LINE"
for src in clear resume fork; do
  run_hook "$DISCORD" "$(start_input s-d "$src")" session-start
  expect_has "source $src gives the set-up line" "$SETUP_LINE"
done
run_hook "$DISCORD" "$(start_input s-d compact)" session-start
expect_empty "compact gives no set-up line"
for ev in session-end notification pre-ask post-ask prompt stop; do
  run_hook "$DISCORD" "$(event_input "$ev")" "$ev"
  expect_empty "$ev prints nothing when enabled without a helper"
done
run_hook "$SESSION_START" "$(start_input s-d startup)"
expect_has "session-start passes on the set-up line" "$SETUP_LINE"
mkdir -p "$(dirname "$(fake_bin)")"
printf '#!/bin/sh\necho should not run\n' > "$(fake_bin)"
chmod 644 "$(fake_bin)"
run_hook "$DISCORD" "$(start_input s-d startup)" session-start
expect_has "a helper file that isn't executable counts as not installed" "$SETUP_LINE"
expect_lacks "a helper file that isn't executable isn't run" "should not run"
rm -f "$(fake_bin)"; mkdir -p "$(fake_bin)"
run_hook "$DISCORD" "$(start_input s-d startup)" session-start
expect_has "a folder in the helper's place counts as not installed" "$SETUP_LINE"
TEST_UNAME=Linux
run_hook "$DISCORD" "$(start_input s-d startup)" session-start
expect_empty "enabled without a helper on Linux prints nothing"
TEST_UNAME=Darwin

echo "== discord: helper installed"
new_home dfake
install_fake
write_config '{"enabled":true,"offered":true}'
TEST_ENTRYPOINT=claude-desktop
for ev in $DISCORD_EVENTS; do
  input=$(printf '{\n  "session_id": "s-d",\n\t"hook_event_name": "%s",\n  "text": "quotes \\" and caf\xc3\xa9 \xe2\x9c\x93"\n}' "$ev")
  printf '%s' "$input" > "$TMP_ROOT/expected-stdin"
  run_hook "$DISCORD" "$input" "$ev"
  expect_status0 "$ev with the helper exits 0"
  if [ "$OUT" = "fake $ev output" ]; then pass "$ev prints the helper's output"; else fail "$ev prints the helper's output" "got: $OUT"; fi
  expect_file_has "$ev runs sk-discord hook $ev" "$H/fake/calls" "hook $ev"
  if cmp -s "$TMP_ROOT/expected-stdin" "$H/fake/stdin-$ev"; then pass "$ev passes stdin through byte for byte"; else fail "$ev passes stdin through byte for byte"; fi
done
expect_file_has "the helper sees the entry point" "$H/fake/entrypoint-session-start" "claude-desktop"
TEST_ENTRYPOINT=""

printf '{"decision":"block","reason":"Discord message(s) for this session: \\"hi\\""}\n' > "$H/fake/output-stop"
run_hook "$DISCORD" "$(event_input Stop)" stop
if json_valid && has '"decision":"block"'; then pass "the stop hook passes the block JSON through intact"; else fail "the stop hook passes the block JSON through intact" "$OUT"; fi
printf 'Discord: #s-d-desktop (Desktop)\nListener: sk-discord listen --session s-d\n' > "$H/fake/output-session-start"
run_hook "$DISCORD" "$(start_input s-d startup)" session-start
if [ "$OUT" = "$(cat "$H/fake/output-session-start")" ]; then pass "session-start output is printed as the helper wrote it"; else fail "session-start output is printed as the helper wrote it" "$OUT"; fi

rm -f "$(discord_dir)/config.json"
run_hook "$DISCORD" "$(start_input s-d startup)" session-start
expect_lacks "with the helper installed, the hook doesn't print its own offer" "$OFFER_LINE"
write_config '{"enabled":true,"offered":true}'

rm -f "$H/fake/calls"
start_json=$(printf '{"session_id":"s-ss",\n"cwd":"/tmp",\t"hook_event_name":"SessionStart","source":"startup"}')
printf '%s' "$start_json" > "$TMP_ROOT/expected-stdin"
run_hook "$SESSION_START" "$start_json"
expect_status0 "session-start with the helper exits 0"
expect_has "session-start keeps its own lines" "Session id: s-ss"
expect_has "session-start still asks for the start skill" "$START_LINE"
expect_has "session-start appends the helper's lines" "Discord: #s-d-desktop (Desktop)"
if cmp -s "$TMP_ROOT/expected-stdin" "$H/fake/stdin-session-start"; then pass "session-start passes its stdin on unchanged"; else fail "session-start passes its stdin on unchanged"; fi
if [ "$(printf '%s\n' "$OUT" | tail -n 1)" = "Listener: sk-discord listen --session s-d" ]; then pass "the helper's lines come last"; else fail "the helper's lines come last" "$(printf '%s\n' "$OUT" | tail -n 1)"; fi

touch "$H/fake/fail"
for ev in session-start prompt stop; do
  run_hook "$DISCORD" "$(event_input "$ev")" "$ev"
  expect_status0 "$ev exits 0 when the helper fails"
  expect_lacks "$ev prints nothing from a failed helper call" "error output"
done
rm -f "$H/fake/fail"

touch "$H/fake/sleep"
for ev in stop prompt session-start; do
  SECONDS=0
  run_hook "$DISCORD" "$(event_input "$ev")" "$ev"
  elapsed=$SECONDS
  if [ "$elapsed" -le 6 ]; then pass "$ev returns within 6 seconds when the helper hangs (${elapsed}s)"; else fail "$ev returns within 6 seconds when the helper hangs" "${elapsed}s"; fi
  expect_status0 "$ev exits 0 when the helper hangs"
  expect_lacks "$ev prints nothing from a helper that was stopped" "partial output"
done
rm -f "$H/fake/sleep"

echo "== discord: version follow"
new_home dver
install_fake
echo 0.1.0 > "$H/fake/version"
write_config '{"enabled":true,"offered":true}'
TEST_PLUGIN_ROOT=$PLUGIN_020
run_hook "$DISCORD" "$(start_input s-d startup)" session-start
expect_status0 "a version mismatch exits 0"
expect_has "the helper's output still comes first" "fake session-start output"
if [ "$(count_of "$UPDATE_LINE 0.2.0.")" -eq 1 ]; then pass "a version mismatch prints one update line"; else fail "a version mismatch prints one update line" "$OUT"; fi
wait_for "$H/fake/updates"
if [ "$(cat "$H/fake/updates" 2>/dev/null)" = "update --version 0.2.0" ]; then pass "the helper gets update --version 0.2.0"; else fail "the helper gets update --version 0.2.0" "$(cat "$H/fake/updates" 2>/dev/null)"; fi
wait_for "$(discord_dir)/helper.log"
expect_file_has "the update's output goes to helper.log" "$(discord_dir)/helper.log" "updating to 0.2.0"

printf 'Discord: #s-d-cli (CLI)' > "$H/fake/output-session-start"
run_hook "$DISCORD" "$(start_input s-d startup)" session-start
if printf '%s\n' "$OUT" | grep -q -x -F "$UPDATE_LINE 0.2.0."; then pass "the update line gets a line of its own"; else fail "the update line gets a line of its own" "$OUT"; fi
expect_has "helper output without a final newline is kept whole" "Discord: #s-d-cli (CLI)"
rm -f "$H/fake/output-session-start"
sleep 0.5

rm -f "$H/fake/updates"
for ev in stop notification; do
  run_hook "$DISCORD" "$(event_input "$ev")" "$ev"
  expect_lacks "$ev doesn't follow the version" "$UPDATE_LINE"
done
sleep 0.5
expect_no_file "other events start no update" "$H/fake/updates"

echo 0.2.0 > "$H/fake/version"
run_hook "$DISCORD" "$(start_input s-d startup)" session-start
expect_lacks "matching versions print no update line" "$UPDATE_LINE"
printf 'sk-discord v0.2.0\n' > "$H/fake/version"
run_hook "$DISCORD" "$(start_input s-d startup)" session-start
expect_lacks "a version printed with a name and a v still matches" "$UPDATE_LINE"
: > "$H/fake/version"
run_hook "$DISCORD" "$(start_input s-d startup)" session-start
expect_lacks "a helper that prints no version gets no update" "$UPDATE_LINE"
echo 0.1.0 > "$H/fake/version"

write_config '{"enabled":false,"offered":true}'
run_hook "$DISCORD" "$(start_input s-d startup)" session-start
expect_lacks "Discord turned off: no update line" "$UPDATE_LINE"
rm -f "$(discord_dir)/config.json"
run_hook "$DISCORD" "$(start_input s-d startup)" session-start
expect_lacks "no config.json: no update line" "$UPDATE_LINE"
sleep 0.5
expect_no_file "matching versions or Discord off start no update" "$H/fake/updates"

write_config '{"enabled":true,"offered":true}'
TEST_PLUGIN_ROOT=""
echo "$REPO_VERSION" > "$H/fake/version"
run_hook "$DISCORD" "$(start_input s-d startup)" session-start
expect_lacks "without CLAUDE_PLUGIN_ROOT, the hook's own plugin.json is used (same version)" "$UPDATE_LINE"
echo 0.0.1 > "$H/fake/version"
run_hook "$DISCORD" "$(start_input s-d startup)" session-start
expect_has "without CLAUDE_PLUGIN_ROOT, the hook's own plugin.json is used (older helper)" "$UPDATE_LINE $REPO_VERSION."
wait_for "$H/fake/updates"
expect_file_has "the update goes to the plugin's own version" "$H/fake/updates" "update --version $REPO_VERSION"
echo 0.1.0 > "$H/fake/version"
rm -f "$H/fake/updates"

TEST_PLUGIN_ROOT=$PLUGIN_020
touch "$H/fake/update-sleep"
SECONDS=0
run_hook "$DISCORD" "$(start_input s-d startup)" session-start
elapsed=$SECONDS
if [ "$elapsed" -le 3 ]; then pass "a slow update runs detached (${elapsed}s)"; else fail "a slow update runs detached" "${elapsed}s"; fi
expect_has "a slow update still prints its line" "$UPDATE_LINE 0.2.0."
rm -f "$H/fake/update-sleep"
run_hook "$SESSION_START" "$(start_input s-d startup)"
expect_has "session-start passes on the update line" "$UPDATE_LINE 0.2.0."
TEST_PLUGIN_ROOT=""
TEST_UNAME=Linux

echo "== autonomous guard"
WRAP=mcp__ccd_turn__wrap_up
START_SESSION=mcp__ccd_session__start_session
# guard_input <session id> <tool name> <tool_input JSON>
guard_input() { printf '{"session_id":"%s","transcript_path":"/tmp/t.jsonl","cwd":"/tmp","permission_mode":"default","hook_event_name":"PreToolUse","tool_name":"%s","tool_input":%s,"tool_use_id":"toolu_01"}' "$1" "$2" "$3"; }
# write_state <session id> <JSON>
write_state() { mkdir -p "$(state_dir)"; printf '%s\n' "$2" > "$(state_dir)/$1.json"; }
# expect_deny <name> [text...]: the output is one valid PreToolUse deny, and
# its reason holds each <text>.
expect_deny() {
  local name=$1
  shift
  if printf '%s' "$OUT" | python3 -c '
import json, sys
out = json.load(sys.stdin)
assert list(out) == ["hookSpecificOutput"], out
hso = out["hookSpecificOutput"]
assert hso["hookEventName"] == "PreToolUse"
assert hso["permissionDecision"] == "deny"
reason = hso["permissionDecisionReason"]
assert reason.strip()
for text in sys.argv[1:]:
    assert text in reason, text
' "$@" 2>/dev/null
  then pass "$name"; else fail "$name" "$OUT"; fi
}

new_home guard
write_state g-on '{"workflow":"multi","autonomous":{"on":true,"scope":"session","keepAwakeTaskId":"x"},"cloud":{"on":false},"updatedAt":"2026-11-13T10:00:00Z"}'
ASK_INPUT='{"recap":"Found why the button overlaps.","ask":"Fix the Describe button touching the last bar in small Mac windows?","actions":[{"label":"Yes, fix it"}]}'

run_hook "$GUARD" "$(guard_input g-on "$WRAP" "$ASK_INPUT")"
expect_status0 "wrap_up with an ask exits 0"
expect_deny "autonomous on: wrap_up with an ask and a button is denied" "autonomous mode" "recap"
run_hook "$GUARD" "$(guard_input g-on "$WRAP" '{"recap":"Done.","ask":"Ship it?"}')"
expect_deny "autonomous on: wrap_up with an ask alone is denied"
run_hook "$GUARD" "$(guard_input g-on "$WRAP" '{"recap":"Done.","actions":[{"action":"commit"}]}')"
expect_deny "autonomous on: wrap_up with buttons alone is denied"
run_hook "$GUARD" "$(guard_input g-on "$WRAP" '{"recap":"Done.","blocked":true}')"
expect_deny "autonomous on: wrap_up with blocked true alone is denied"
run_hook "$GUARD" "$(guard_input g-on "$WRAP" '{"recap":"Fixed the overlap and committed it."}')"
expect_status0 "a recap-only wrap_up exits 0"
expect_empty "autonomous on: a recap-only wrap_up passes"
run_hook "$GUARD" "$(guard_input g-on "$WRAP" '{"recap":"Logged \"ask\":\"Ship it?\", \"actions\":[{\"label\":\"Yes\"}] and \"blocked\":true from the old run."}')"
expect_empty "a recap that quotes ask, actions and blocked as text passes"
run_hook "$GUARD" "$(guard_input g-on "$WRAP" '{"recap":"Done.","ask":"","actions":[],"blocked":false}')"
expect_empty "an empty ask, an empty actions list and blocked false pass"
run_hook "$GUARD" "$(guard_input g-on "$WRAP" '{"recap":"Done.","ask":null,"actions":null}')"
expect_empty "a null ask and null actions pass"
run_hook "$GUARD" "$(guard_input g-on "$WRAP" '{"recap":"Done.","notes":{"ask":"Ship it?","blocked":true},"links":[{"actions":["a"]}]}')"
expect_empty "ask, actions and blocked nested deeper than wrap_up's own fields pass"
run_hook "$GUARD" "$(printf '{\n  "session_id": "g-on",\n\t"tool_name": "%s",\n  "tool_input": {\n    "recap": "Caf\xc3\xa9 \xe2\x9c\x93 done.",\n    "ask": "Merge it?"\n  }\n}' "$WRAP")"
expect_deny "a pretty-printed input with non-ASCII text is read"
if [ -n "$UTF8_LOCALE" ]; then
  TEST_LOCALE=$UTF8_LOCALE
  run_hook "$GUARD" "$(guard_input g-on "$WRAP" '{"recap":"Café café ✓ done — caf'"$(printf '\xc3\xa9')"'","ask":"Merge it?"}')"
  TEST_LOCALE=C
  expect_deny "an ask is denied under $UTF8_LOCALE"
else
  pass "no UTF-8 locale installed; skipped the UTF-8 locale check"
fi
long=$(awk 'BEGIN { for (i = 0; i < 20000; i++) printf "word \\\" " }')
SECONDS=0
run_hook "$GUARD" "$(guard_input g-on "$WRAP" '{"recap":"'"$long"'","ask":"Ship it?"}')"
elapsed=$SECONDS
expect_deny "a wrap_up with a 160 KB recap is still read"
if [ "$elapsed" -le 3 ]; then pass "a 160 KB input is read within 3 seconds (${elapsed}s)"; else fail "a 160 KB input is read within 3 seconds" "${elapsed}s"; fi

write_state g-task '{"workflow":"single","autonomous":{"on":true,"scope":"task","task":"fix the \"build\" {fast}"},"updatedAt":"x"}'
run_hook "$GUARD" "$(guard_input g-task "$WRAP" "$ASK_INPUT")"
expect_deny "task-scoped autonomous mode denies an ask"
write_state g-multiline '{
  "workflow": "multi",
  "autonomous": {
    "on": true,
    "scope": "session"
  },
  "updatedAt": "x"
}'
run_hook "$GUARD" "$(guard_input g-multiline "$WRAP" "$ASK_INPUT")"
expect_deny "a pretty-printed state file with autonomous on denies an ask"
write_state g-auto-first '{"workflow":"single","autonomous":{"on":true,"scope":"session"},"cloud":{"on":false},"updatedAt":"x"}'
run_hook "$GUARD" "$(guard_input g-auto-first "$WRAP" "$ASK_INPUT")"
expect_deny "autonomous on and cloud off denies an ask"
write_state g-off '{"workflow":"multi","autonomous":{"on":false},"updatedAt":"x"}'
run_hook "$GUARD" "$(guard_input g-off "$WRAP" "$ASK_INPUT")"
expect_status0 "autonomous off exits 0"
expect_empty "autonomous off: an ask passes"
run_hook "$GUARD" "$(guard_input g-none "$WRAP" "$ASK_INPUT")"
expect_status0 "no state file exits 0"
expect_empty "no state file: an ask passes"
write_state g-cloud '{"workflow":"multi","autonomous":{"on":false},"cloud":{"on":true,"remote":"unknown"},"updatedAt":"x"}'
run_hook "$GUARD" "$(guard_input g-cloud "$WRAP" "$ASK_INPUT")"
expect_empty "cloud on, autonomous off: an ask passes"
write_state g-cloud-first '{"workflow":"multi","cloud":{"on":true},"autonomous":{"on":false},"updatedAt":"x"}'
run_hook "$GUARD" "$(guard_input g-cloud-first "$WRAP" "$ASK_INPUT")"
expect_empty "cloud on before autonomous off: an ask passes"
write_state g-cloud-only '{"workflow":"multi","cloud":{"on":true},"updatedAt":"x"}'
run_hook "$GUARD" "$(guard_input g-cloud-only "$WRAP" "$ASK_INPUT")"
expect_empty "cloud on with no autonomous object: an ask passes"
write_state g-junk 'not json {"autonomous":'
run_hook "$GUARD" "$(guard_input g-junk "$WRAP" "$ASK_INPUT")"
expect_status0 "a broken state file exits 0"
expect_empty "a broken state file: an ask passes"

run_hook "$GUARD" "$(guard_input g-on "$START_SESSION" '{"initiation":"offer","title":"Fix the Describe button"}')"
expect_status0 "a start_session offer exits 0"
expect_deny "autonomous on: a start_session offer is denied" "autonomous mode" "user_asked"
for initiation in own_initiative user_asked; do
  run_hook "$GUARD" "$(guard_input g-on "$START_SESSION" '{"initiation":"'"$initiation"'","title":"Fix it","prompt":"Fix the button.","background":"The button overlaps the last bar in small windows."}')"
  expect_empty "autonomous on: start_session with $initiation passes"
done
run_hook "$GUARD" "$(guard_input g-on "$START_SESSION" '{"proposal_id":"task_ab12cd34"}')"
expect_empty "autonomous on: start_session with a proposal id passes"
run_hook "$GUARD" "$(guard_input g-on "$START_SESSION" '{"initiation":"user_asked","title":"Fix it","prompt":"Never send \"initiation\":\"offer\" here."}')"
expect_empty "a prompt that quotes initiation offer as text passes"
run_hook "$GUARD" "$(guard_input g-off "$START_SESSION" '{"initiation":"offer","title":"Fix it"}')"
expect_empty "autonomous off: a start_session offer passes"

run_hook "$GUARD" "$(guard_input g-on AskUserQuestion '{"questions":[{"question":"Ship it?"}],"ask":"Ship it?","blocked":true}')"
expect_empty "other tools pass, even with ask and blocked fields"
run_hook "$GUARD" "$(guard_input g-on mcp__ccd_turn__update_plan '{"ask":"Ship it?","initiation":"offer"}')"
expect_empty "update_plan passes"

run_hook "$GUARD" ""
expect_status0 "empty stdin exits 0"
expect_empty "empty stdin prints nothing"
run_hook "$GUARD" "not json at all {"
expect_status0 "garbage stdin exits 0"
expect_empty "garbage stdin prints nothing"
input=$(guard_input g-on "$WRAP" "$ASK_INPUT")
run_hook "$GUARD" "${input%?}"
expect_status0 "cut-off JSON exits 0"
expect_empty "cut-off JSON prints nothing"
run_hook "$GUARD" "$input garbage"
expect_empty "JSON with trailing text prints nothing"
run_hook "$GUARD" "$(guard_input g-on "$WRAP" '"Fix it?"')"
expect_empty "a tool_input that isn't an object prints nothing"
run_hook "$GUARD" '{"tool_name":"'"$WRAP"'","tool_input":'"$ASK_INPUT"'}'
expect_empty "no session id prints nothing"
mkdir -p "$H/.claude/session-kit"
cp "$(state_dir)/g-on.json" "$H/.claude/session-kit/g-up.json"
run_hook "$GUARD" "$(guard_input ../g-up "$WRAP" "$ASK_INPUT")"
expect_status0 "a session id with path characters exits 0"
expect_empty "a session id with path characters is not used in a path"
OUT=$(env -i HOME="$H" PATH="$PATH" "$GUARD" </dev/null 2>/dev/null); STATUS=$?
expect_status0 "no stdin at all exits 0"
expect_empty "no stdin at all prints nothing"
OUT=$(printf '%s' "$input" | env -i PATH="$PATH" "$GUARD" 2>/dev/null); STATUS=$?
expect_status0 "unset HOME exits 0"
expect_empty "unset HOME prints nothing"

WI_HEADER="# session-kit: workflow files"
TRACKED_LINE="Workflow files tracked in this repo:"
LOOSE_LINE="Workflow files not ignored in this repo:"
ignore_list() { printf '%s' "$H/.claude/session-kit/ignore"; }
global_ignore() { printf '%s' "$H/.config/git/ignore"; }
added_line() { printf 'session-kit added %s from ~/.claude/session-kit/ignore to the global git ignore file, %s.' "$1" "$2"; }
# write_list <text>: the ignore list, written as given
write_list() { mkdir -p "$(dirname "$(ignore_list)")"; printf '%s' "$1" > "$(ignore_list)"; }
# write_file <path> <text>: a file holding exactly <text>
write_file() { mkdir -p "$(dirname "$1")"; printf '%s' "$2" > "$1"; }
# expect_bytes <name> <file> <text>: the file holds exactly <text>
expect_bytes() {
  printf '%s' "$3" > "$TMP_ROOT/expected-bytes"
  if [ -f "$2" ] && cmp -s "$TMP_ROOT/expected-bytes" "$2"; then pass "$1"; else fail "$1" "$2: $(od -c "$2" 2>/dev/null | head -n 8)"; fi
}
expect_no_stderr() { if [ -s "$TMP_ROOT/stderr" ]; then fail "$1" "stderr: $(cat "$TMP_ROOT/stderr")"; else pass "$1"; fi; }
expect_lines() { # <name> <count>: the output has exactly <count> lines
  local n=0
  [ -z "$OUT" ] || n=$(printf '%s\n' "$OUT" | wc -l | tr -d ' ')
  if [ "$n" -eq "$2" ]; then pass "$1"; else fail "$1" "$n lines: $OUT"; fi
}
# tgit <git arguments...>: git for setting up test repos, with the same
# isolation as run_hook and a fixed author.
tgit() {
  env -i HOME="$H" PATH="$PATH" GIT_CONFIG_NOSYSTEM=1 GIT_CEILING_DIRECTORIES="$TMP_ROOT" \
    GIT_AUTHOR_NAME=Test GIT_AUTHOR_EMAIL=test@example.com \
    GIT_COMMITTER_NAME=Test GIT_COMMITTER_EMAIL=test@example.com git "$@"
}
# make_repo <dir> <file...>: a repo at <dir> with one commit that tracks each
# <file>. A file that doesn't exist yet is created.
make_repo() {
  local dir=$1 f
  shift
  mkdir -p "$dir"
  tgit init -q "$dir" >/dev/null 2>&1
  for f in "$@"; do
    [ -e "$dir/$f" ] || write_file "$dir/$f" $'x\n'
  done
  tgit -C "$dir" add -f -- "$@" >/dev/null 2>&1
  tgit -C "$dir" commit -q -m init >/dev/null 2>&1
}
wi_input() { printf '{"session_id":"s-w","transcript_path":"/tmp/t.jsonl","cwd":"%s","hook_event_name":"SessionStart","source":"%s"}' "$1" "${2:-startup}"; }

echo "== workflow-ignore: no ignore list"
new_home wnone
make_repo "$H/repo" .agentcontext
run_hook "$WORKFLOW_IGNORE" "$(wi_input "$H/repo")"
expect_status0 "no ignore list exits 0"
expect_empty "no ignore list prints nothing, even in a repo that tracks .agentcontext"
expect_no_file "no ignore list creates no global ignore file" "$H/.config"
expect_no_file "no ignore list writes no git config" "$H/.gitconfig"

echo "== workflow-ignore: global ignore file"
new_home wcreate
write_list $'# Workflow files\n.agentcontext\n\n  CLAUDE.md  \r\n.task/\n.agentcontext\n'
run_hook "$WORKFLOW_IGNORE" "$(wi_input "$H")"
expect_status0 "a new global ignore file exits 0"
expect_line "a new global ignore file gives one line" "$(added_line "3 patterns" "~/.config/git/ignore")"
expect_lines "a new global ignore file gives only that line" 1
expect_bytes "~/.config/git/ignore is created with the header and the patterns" "$(global_ignore)" "$WI_HEADER"$'\n.agentcontext\nCLAUDE.md\n.task/\n'
expect_no_file "the global ignore file is added without writing git config" "$H/.gitconfig"
expect_no_file "the lock is released" "$H/.claude/session-kit/ignore.lock"
expect_no_stderr "a new global ignore file writes nothing to stderr"
for src in startup compact resume; do
  run_hook "$WORKFLOW_IGNORE" "$(wi_input "$H" "$src")"
  expect_empty "a later run ($src) prints nothing"
done
expect_bytes "a later run leaves the file as it was" "$(global_ignore)" "$WI_HEADER"$'\n.agentcontext\nCLAUDE.md\n.task/\n'

new_home wxdg
TEST_XDG="$H/xdg"
write_list $'.agentcontext\n'
run_hook "$WORKFLOW_IGNORE" "$(wi_input "$H")"
TEST_XDG=""
expect_line "XDG_CONFIG_HOME moves the default file" "$(added_line "1 pattern" "~/xdg/git/ignore")"
expect_bytes "the file under XDG_CONFIG_HOME gets the pattern" "$H/xdg/git/ignore" "$WI_HEADER"$'\n.agentcontext\n'
expect_no_file "with XDG_CONFIG_HOME set, ~/.config is left alone" "$H/.config"

new_home wcustom
tgit config --global core.excludesFile '~/x/ignore'
cp "$H/.gitconfig" "$TMP_ROOT/gitconfig-before"
write_file "$H/x/ignore" $'*.log\n.DS_Store \t\n# mine\n\n'
write_list $'.agentcontext\n.DS_Store\n'
run_hook "$WORKFLOW_IGNORE" "$(wi_input "$H")"
expect_line "core.excludesFile set to ~/x/ignore: that file is named" "$(added_line "1 pattern" "~/x/ignore")"
expect_bytes "core.excludesFile: existing lines are kept and the block follows them" "$H/x/ignore" $'*.log\n.DS_Store \t\n# mine\n\n'"$WI_HEADER"$'\n.agentcontext\n'
expect_no_file "core.excludesFile: ~/.config/git/ignore isn't created" "$(global_ignore)"
if cmp -s "$TMP_ROOT/gitconfig-before" "$H/.gitconfig"; then pass "git config is left unchanged"; else fail "git config is left unchanged"; fi

new_home wpresent
write_list $'.agentcontext\nCLAUDE.md\n'
write_file "$(global_ignore)" $'CLAUDE.md  \n*.log\n.agentcontext\t\n'
run_hook "$WORKFLOW_IGNORE" "$(wi_input "$H")"
expect_status0 "patterns already present exits 0"
expect_empty "patterns already present (trailing whitespace aside) print nothing"
expect_bytes "patterns already present leave the file unchanged" "$(global_ignore)" $'CLAUDE.md  \n*.log\n.agentcontext\t\n'

new_home wnonl
write_list $'.agentcontext\n'
write_file "$(global_ignore)" '*.log'
run_hook "$WORKFLOW_IGNORE" "$(wi_input "$H")"
expect_bytes "a file without a final newline gets one before the block" "$(global_ignore)" $'*.log\n\n'"$WI_HEADER"$'\n.agentcontext\n'

new_home wheader
write_list $'.agentcontext\nCLAUDE.md\n.task/\n'
write_file "$(global_ignore)" $'*.log\n\n'"$WI_HEADER"$'\n.agentcontext\n\n# mine\n*.tmp'
run_hook "$WORKFLOW_IGNORE" "$(wi_input "$H")"
expect_line "an existing header: the count covers only the new patterns" "$(added_line "2 patterns" "~/.config/git/ignore")"
expect_bytes "an existing header gets the new patterns under it, and later lines stay as they were" "$(global_ignore)" $'*.log\n\n'"$WI_HEADER"$'\n.agentcontext\nCLAUDE.md\n.task/\n\n# mine\n*.tmp'
write_file "$(global_ignore)" $'*.log\n\n'"$WI_HEADER"$'\n.agentcontext'
run_hook "$WORKFLOW_IGNORE" "$(wi_input "$H")"
expect_bytes "a header block at the end of the file is extended, not repeated" "$(global_ignore)" $'*.log\n\n'"$WI_HEADER"$'\n.agentcontext\nCLAUDE.md\n.task/\n'

new_home wlink
write_file "$H/dotfiles/gitignore" $'*.log\n'
ln -s "$H/dotfiles/gitignore" "$H/.gitignore_global"
tgit config --global core.excludesFile '~/.gitignore_global'
write_list $'.agentcontext\n'
run_hook "$WORKFLOW_IGNORE" "$(wi_input "$H")"
if [ -L "$H/.gitignore_global" ]; then pass "a symlinked global ignore file stays a symlink"; else fail "a symlinked global ignore file stays a symlink"; fi
expect_bytes "a symlinked global ignore file's target gets the block" "$H/dotfiles/gitignore" $'*.log\n\n'"$WI_HEADER"$'\n.agentcontext\n'

new_home wlock
write_list $'.agentcontext\n'
mkdir -p "$H/.claude/session-kit/ignore.lock"
SECONDS=0
run_hook "$WORKFLOW_IGNORE" "$(wi_input "$H")"
elapsed=$SECONDS
expect_status0 "a held lock exits 0"
expect_empty "a held lock: the update is skipped quietly"
expect_no_file "a held lock: nothing is written" "$(global_ignore)"
if [ "$elapsed" -le 3 ]; then pass "a held lock is given up on quickly (${elapsed}s)"; else fail "a held lock is given up on quickly" "${elapsed}s"; fi
touch -t 202001010000 "$H/.claude/session-kit/ignore.lock"
run_hook "$WORKFLOW_IGNORE" "$(wi_input "$H")"
expect_line "a lock over a minute old is taken over" "$(added_line "1 pattern" "~/.config/git/ignore")"
expect_no_file "the stale lock is gone afterward" "$H/.claude/session-kit/ignore.lock"

new_home wrace
write_list $'.agentcontext\nCLAUDE.md\n.task/\n'
for i in 1 2 3 4 5 6; do
  printf '%s' "$(wi_input "$H")" | env -i HOME="$H" PATH="$PATH" GIT_CONFIG_NOSYSTEM=1 \
    GIT_CEILING_DIRECTORIES="$TMP_ROOT" "$WORKFLOW_IGNORE" > "$TMP_ROOT/race-$i" 2>/dev/null &
done
wait
expect_bytes "six runs at once add each pattern once" "$(global_ignore)" "$WI_HEADER"$'\n.agentcontext\nCLAUDE.md\n.task/\n'
if [ "$(cat "$TMP_ROOT"/race-* | grep -c -F 'session-kit added')" -eq 1 ]; then pass "six runs at once: only the one that wrote says so"; else fail "six runs at once: only the one that wrote says so" "$(cat "$TMP_ROOT"/race-*)"; fi

new_home wempty
tgit config --global core.excludesFile ''
write_list $'.agentcontext\n'
run_hook "$WORKFLOW_IGNORE" "$(wi_input "$H")"
expect_status0 "an empty core.excludesFile exits 0"
expect_empty "an empty core.excludesFile (global ignore turned off) is left alone"
expect_no_file "an empty core.excludesFile: nothing is written" "$(global_ignore)"

echo "== workflow-ignore: the current repo"
new_home wtracked
make_repo "$H/repo" .agentcontext .task/a.md README.md sub/keep.txt docs/notes-1.md
write_list $'.agentcontext\n.task/\nCLAUDE.md\nnotes-*.md\n'
run_hook "$WORKFLOW_IGNORE" "$(wi_input "$H/repo")"
expect_status0 "a repo with tracked workflow files exits 0"
expect_has "the global file is still updated" "$(added_line "4 patterns" "~/.config/git/ignore")"
expect_has "tracked .agentcontext and .task/a.md are both named, and so is a wildcard match" "$TRACKED_LINE .agentcontext, .task/a.md, docs/notes-1.md."
expect_has "the tracked line says how to untrack them" "git rm --cached"
expect_lacks "files that match no pattern aren't named" "README.md"
expect_lacks "tracked files aren't also called not ignored" "$LOOSE_LINE"
expect_lines "the global line and the tracked line" 2
run_hook "$WORKFLOW_IGNORE" "$(wi_input "$H/repo/sub")"
expect_has "from a subfolder, tracked files are named from the repo's top" "$TRACKED_LINE .agentcontext, .task/a.md, docs/notes-1.md."
expect_lines "a second run gives only the tracked line" 1
run_hook "$WORKFLOW_IGNORE" "$(wi_input "$H/repo/.git")"
expect_status0 "cwd inside .git exits 0"
expect_empty "cwd inside .git prints nothing"

new_home wmany
make_repo "$H/repo" .task/01.md .task/02.md .task/03.md .task/04.md .task/05.md .task/06.md .task/07.md .task/08.md .task/09.md .task/10.md .task/11.md .task/12.md
write_list $'.task/\n'
run_hook "$WORKFLOW_IGNORE" "$(wi_input "$H/repo")"
expect_has "a long list stops after 10 names" ".task/09.md, .task/10.md and 2 more."
expect_lacks "names past the tenth are left out" ".task/11.md"

new_home wloose
write_file "$H/repo/.gitignore" $'!CLAUDE.md\n'
make_repo "$H/repo" .gitignore
write_file "$H/repo/CLAUDE.md" $'notes\n'
write_file "$H/repo/sub/CLAUDE.md" $'notes\n'
write_file "$H/repo/.notes/n.md" $'notes\n'
write_file "$H/repo/.agentcontext" $'brief\n'
write_file "$H/repo/.task" $'a file, not a folder\n'
write_list $'.agentcontext\nCLAUDE.md\n.notes/\n.task/\n'
run_hook "$WORKFLOW_IGNORE" "$(wi_input "$H/repo")"
expect_status0 "a repo that re-includes CLAUDE.md exits 0"
expect_has "an untracked CLAUDE.md that the repo re-includes is named" "$LOOSE_LINE CLAUDE.md."
expect_lacks "ignored workflow files aren't named" ".notes"
expect_lacks "a file named like a folder pattern isn't named" ".task"
expect_lacks "nothing is called tracked" "$TRACKED_LINE"
run_hook "$WORKFLOW_IGNORE" "$(wi_input "$H/repo/sub")"
expect_has "from a subfolder, its own CLAUDE.md is named too" "$LOOSE_LINE CLAUDE.md, sub/CLAUDE.md."

new_home wfolder
write_file "$H/repo/.gitignore" $'!.notes/\n'
make_repo "$H/repo" .gitignore
write_file "$H/repo/.notes/n.md" $'notes\n'
write_list $'.notes/\n'
run_hook "$WORKFLOW_IGNORE" "$(wi_input "$H/repo")"
expect_has "a folder the repo re-includes is named with a slash" "$LOOSE_LINE .notes/."

new_home wclean
make_repo "$H/repo" README.md
write_file "$H/repo/.agentcontext" $'brief\n'
write_file "$H/repo/.task/a.md" $'spec\n'
write_list $'.agentcontext\n.task/\nCLAUDE.md\n'
run_hook "$WORKFLOW_IGNORE" "$(wi_input "$H/repo")"
expect_lines "a clean repo: only the global line on the first run" 1
run_hook "$WORKFLOW_IGNORE" "$(wi_input "$H/repo")"
expect_empty "a clean repo with the global file up to date prints nothing"

new_home wspace
make_repo "$H/untitled folder" .agentcontext
write_file "$H/untitled folder/CLAUDE.md" $'notes\n'
write_file "$H/untitled folder/.gitignore" $'!CLAUDE.md\n'
write_list $'.agentcontext\nCLAUDE.md\n'
run_hook "$WORKFLOW_IGNORE" "$(wi_input "$H/untitled folder")"
expect_status0 "a repo with a space in its path exits 0"
expect_has "a repo with a space in its path: tracked files are named" "$TRACKED_LINE .agentcontext."
expect_has "a repo with a space in its path: files not ignored are named" "$LOOSE_LINE CLAUDE.md."
expect_no_stderr "a repo with a space in its path writes nothing to stderr"

echo "== workflow-ignore: not a repo, bad input, no git"
new_home wplain
write_list $'.agentcontext\n'
write_file "$(global_ignore)" "$WI_HEADER"$'\n.agentcontext\n'
mkdir -p "$H/plain folder"
for dir in "$H/plain folder" "$H/missing"; do
  run_hook "$WORKFLOW_IGNORE" "$(wi_input "$dir")"
  expect_status0 "cwd $(basename "$dir") exits 0"
  expect_empty "cwd $(basename "$dir") prints nothing"
  expect_no_stderr "cwd $(basename "$dir") writes nothing to stderr"
done
rm -f "$(global_ignore)"
for input in "" "not json at all {" '{"session_id":"s-w","cwd":' '{"session_id":"s-w","source":"startup"}'; do
  run_hook "$WORKFLOW_IGNORE" "$input"
  expect_status0 "bad input '$input' exits 0"
  expect_empty "bad input '$input' prints nothing"
done
expect_no_file "bad input writes nothing" "$(global_ignore)"
OUT=$(env -i HOME="$H" PATH="$PATH" GIT_CONFIG_NOSYSTEM=1 "$WORKFLOW_IGNORE" </dev/null 2>/dev/null); STATUS=$?
expect_status0 "no stdin at all exits 0"
expect_empty "no stdin at all prints nothing"
OUT=$(printf '%s' "$(wi_input "$H")" | env -i PATH="$PATH" GIT_CONFIG_NOSYSTEM=1 "$WORKFLOW_IGNORE" 2>/dev/null); STATUS=$?
expect_status0 "unset HOME exits 0"
expect_empty "unset HOME prints nothing"

NOGIT_BIN="$TMP_ROOT/nogit-bin"
mkdir -p "$NOGIT_BIN"
for tool in bash cat tr sed awk head tail mkdir rmdir rm find mktemp wc sleep dirname grep cut od cmp; do
  p=$(command -v "$tool") && ln -sf "$p" "$NOGIT_BIN/$tool"
done
new_home wnogit
make_repo "$H/repo" .agentcontext
write_list $'.agentcontext\n'
OUT=$(printf '%s' "$(wi_input "$H/repo")" | env -i HOME="$H" PATH="$NOGIT_BIN" "$WORKFLOW_IGNORE" 2>"$TMP_ROOT/stderr"); STATUS=$?
expect_status0 "no git exits 0"
expect_empty "no git prints nothing"
expect_no_stderr "no git writes nothing to stderr"
expect_no_file "no git writes nothing" "$H/.config"

echo "== workflow-ignore: through session-start"
new_home wstart
make_repo "$H/repo" .agentcontext
write_list $'.agentcontext\n'
run_hook "$SESSION_START" "$(wi_input "$H/repo")"
expect_status0 "session-start with an ignore list exits 0"
expect_has "session-start keeps its own lines" "Session id: s-w"
expect_has "session-start adds the global file line" "$(added_line "1 pattern" "~/.config/git/ignore")"
expect_has "session-start adds the tracked line" "$TRACKED_LINE .agentcontext."
for src in clear compact resume fork; do
  run_hook "$SESSION_START" "$(wi_input "$H/repo" "$src")"
  expect_has "session-start ($src) runs the check" "$TRACKED_LINE .agentcontext."
done
rm -f "$(ignore_list)"
run_hook "$SESSION_START" "$(wi_input "$H/repo")"
expect_lacks "session-start without an ignore list adds nothing" "Workflow files"

echo
printf '%d passed, %d failed\n' "$passed" "$failed"
[ "$failed" -eq 0 ]
