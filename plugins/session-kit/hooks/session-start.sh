#!/usr/bin/env bash
# session-kit SessionStart hook.
#
# Prints context for the model on stdout; Claude Code adds a SessionStart
# hook's plain stdout to the session's context. It prints the session id and
# state file path, asks for the start skill on a new session, restates the
# saved setup after a resume or a summary of the chat, gives the boss-and-
# workers note for work handed over from the main chat, names a .list.json
# task file in the session's folder, and loads the user's rules file. It also
# prunes old state files. At the end it passes its input on to
# workflow-ignore.sh and then discord.sh, and adds their lines, if any.
#
# Needs only bash and POSIX tools. It must never fail the session, so every
# path exits 0.

RULES_LIMIT=8000       # bytes; a larger rules file is not loaded inline
STATE_MAX_AGE_DAYS=30  # state files older than this are pruned
TASK_MAX_CHARS=200     # cap on the task text restated after a restore

# json_str <flattened json> <key>: print the string value of <key>, if any.
json_str() {
  printf '%s' "$1" |
    sed -n -E 's/.*"'"$2"'"[[:space:]]*:[[:space:]]*"(([^"\\]|\\.)*)".*/\1/p' |
    head -n 1
}

# json_bool <flattened json> <key>: print true or false, if set.
json_bool() {
  printf '%s' "$1" |
    sed -n -E 's/.*"'"$2"'"[[:space:]]*:[[:space:]]*(true|false).*/\1/p' |
    head -n 1
}

# json_obj <flattened json> <key>: print the body of the object <key>, if
# any, without its braces. The object must hold no other object; braces
# inside its string values are fine.
json_obj() {
  printf '%s' "$1" |
    sed -n -E 's/.*"'"$2"'"[[:space:]]*:[[:space:]]*\{(([^{}"]|"([^"\\]|\\.)*")*)\}.*/\1/p' |
    head -n 1
}

# json_cap <flattened json>: print the agentCap value, a whole number or
# null, if set. A key written inside a string value is escaped (\"agentCap\"),
# so only a quote with no backslash before it counts.
json_cap() {
  printf '%s' "$1" |
    sed -n -E 's/(^|.*[^\\])"agentCap"[[:space:]]*:[[:space:]]*(null|[0-9]+)[[:space:]]*[,}].*/\2/p' |
    head -n 1
}

# json_models <flattened json>: print the agentModels value, adaptive or
# inherit, if it is one of the two. Anything else prints nothing. A key
# written inside a string value is escaped, so only a quote with no
# backslash before it counts.
json_models() {
  printf '%s' "$1" |
    sed -n -E 's/(^|.*[^\\])"agentModels"[[:space:]]*:[[:space:]]*"(adaptive|inherit)"[[:space:]]*[,}].*/\2/p' |
    head -n 1
}

# unescape <json string body>: undo the escapes a path can hold.
unescape() { printf '%s' "$1" | sed -e 's/\\"/"/g' -e 's/\\\//\//g' -e 's/\\\\/\\/g'; }

# print_list <flattened hook input>: if the session's folder (cwd) holds
# the session-kit:checklist task queue, .list.json (or only its rendered
# .list.md), name it.
print_list() {
  local cwd file
  cwd=$(json_str "$1" cwd)
  [ -n "$cwd" ] || return 0
  cwd=$(unescape "$cwd")
  cwd=${cwd%/}
  if [ -f "$cwd/.list.json" ]; then
    file=.list.json
  elif [ -f "$cwd/.list.md" ]; then
    file=.list.md
  else
    return 0
  fi
  printf 'Task list: %s/%s holds this project'"'"'s task queue and status checklist. Read it before starting work, and keep it current as the session-kit:checklist skill describes. Waiting items never start on their own.\n' \
    "$cwd" "$file"
}

file_size() { wc -c < "$1" 2>/dev/null | tr -d ' '; }

print_rules() {
  local rules="$HOME/.claude/session-kit/rules.md" state_dir=$1 sid=$2 size
  if [ -f "$rules" ] && [ -r "$rules" ]; then
    size=$(file_size "$rules")
    [ -n "$size" ] || return 0
    if [ "$size" -le "$RULES_LIMIT" ]; then
      printf '\nThe user'"'"'s standing rules from ~/.claude/session-kit/rules.md follow. They hold for the whole session, in the main agent and in every subagent.\n\n'
      cat "$rules"
      # End with a newline even if the file doesn't.
      [ -z "$(tail -c 1 "$rules")" ] || printf '\n'
    else
      printf '\nThe user'"'"'s standing rules are in %s (%s bytes, over the %s-byte limit for loading here). Read the whole file with the Read tool before any real work, and follow it for the whole session.\n' \
        "$rules" "$size" "$RULES_LIMIT"
    fi
  elif [ "${CLAUDE_CODE_REMOTE:-}" = true ]; then
    # A cloud session: the rules file lives on the user's own computer.
    printf '\nThis is a cloud session, so the user'"'"'s rules file (~/.claude/session-kit/rules.md on their own computer) isn'"'"'t here. Follow the project'"'"'s CLAUDE.md and what the user says in the conversation.\n'
  elif [ -z "$(find "$state_dir" -maxdepth 1 -type f -name '*.json' ! -name "$sid.json" 2>/dev/null | head -n 1)" ]; then
    # First run: no other session has saved a state file yet.
    printf '\nTip: no rules file yet. Standing rules kept in ~/.claude/session-kit/rules.md load into every session and subagent; the session-kit:start skill explains how to create one.\n'
  fi
}

# describe_setup <state file>: one line such as "Workflow: multi-agent ·
# Agents: 4 at once · Agent model: adaptive · Autonomous: ON (this session) ·
# Cloud agents: ON". The agents part shows only for a multi-agent session
# with an agentCap of a positive whole number or null. The agent model part
# shows for every multi-agent session: adaptive, or same as session for
# inherit, a missing field or any other value. The cloud part is left out
# when the file has no cloud object.
describe_setup() {
  local state auto cloud workflow on scope task cap w a g="" c="" m=""
  state=$(tr '\n\r\t' '   ' < "$1" 2>/dev/null)
  workflow=$(json_str "$state" workflow)
  # "on" is a key in both objects, so read each one inside its own object.
  auto=$(json_obj "$state" autonomous)
  cloud=$(json_obj "$state" cloud)
  on=$(json_bool "$auto" on)
  scope=$(json_str "$auto" scope)
  task=$(json_str "$auto" task | sed -e 's/\\[nrt]/ /g' -e 's/\\"/"/g' -e 's/\\\\/\\/g')
  case $workflow in
    single) w="single-agent" ;;
    multi) w="multi-agent" ;;
    *) w="not set" ;;
  esac
  if [ "$workflow" = multi ]; then
    cap=$(json_cap "$state")
    case $cap in
      null) g=" · Agents: no cap" ;;
      '' | 0*) ;;
      *) g=" · Agents: $cap at once" ;;
    esac
    if [ "$(json_models "$state")" = adaptive ]; then
      m=" · Agent model: adaptive"
    else
      m=" · Agent model: same as session"
    fi
  fi
  if [ "$on" = true ]; then
    if [ "$scope" = task ]; then
      if [ -n "$task" ]; then
        [ "${#task}" -le "$TASK_MAX_CHARS" ] || task="${task:0:$TASK_MAX_CHARS}..."
        a="ON (until $task is done)"
      else
        a="ON (this task)"
      fi
    else
      a="ON (this session)"
    fi
  else
    a="OFF"
  fi
  if [ -n "$cloud" ]; then
    if [ "$(json_bool "$cloud" on)" != true ]; then
      c=" · Cloud agents: OFF"
    elif [ "$(json_str "$cloud" remote)" = unavailable ]; then
      c=" · Cloud agents: ON (running locally: not available)"
    else
      c=" · Cloud agents: ON"
    fi
  fi
  printf 'Workflow: %s%s%s · Autonomous: %s%s' "$w" "$g" "$m" "$a" "$c"
}

# print_main_chat: the boss-and-workers note. Printed on every source
# (startup, clear, compact, resume, fork), so a summary of the chat never
# drops it. The full rules are in skills/start/main-chat.md.
print_main_chat() {
  printf '\nBoss and workers: the user'"'"'s Claude Duet main chat may hand you work (a message sent by another Claude session, or one that says it comes from the main chat). Do it with your own subagents, decide instead of using AskUserQuestion, wait for the user'"'"'s own word on steps that need their yes, and report back to the sender. Read %s first.\n' \
    "${CLAUDE_PLUGIN_ROOT:-the session-kit plugin folder}/skills/start/main-chat.md"
}

# print_hook <hook input> <script> [arguments...]: run another session-kit
# hook with the same input, and add what it prints after a blank line.
print_hook() {
  local input=$1 hook out
  hook="$(dirname "$0")/$2"
  shift 2
  [ -f "$hook" ] || return 0
  out=$(printf '%s' "$input" | "${BASH:-bash}" "$hook" "$@" 2>/dev/null)
  [ -n "$out" ] || return 0
  printf '\n%s\n' "$out"
}

main() {
  local raw="" input sid source state_dir state_file state
  [ -n "${HOME:-}" ] || return 0
  if [ ! -t 0 ]; then
    raw=$(cat 2>/dev/null)
  fi
  input=$(printf '%s' "$raw" | tr '\n\r\t' '   ')
  sid=$(json_str "$input" session_id)
  source=$(json_str "$input" source)
  # The id becomes a file name: allow only safe characters.
  case $sid in
    '' | .* | *[!A-Za-z0-9._-]*) return 0 ;;
  esac

  state_dir="$HOME/.claude/session-kit/state"
  state_file="$state_dir/$sid.json"

  if [ -d "$state_dir" ]; then
    find "$state_dir" -maxdepth 1 -type f -name '*.json' ! -name "$sid.json" \
      -mtime +"$STATE_MAX_AGE_DAYS" -exec rm -f {} + 2>/dev/null
    # Keep this session's file from being pruned while it is in use.
    [ -f "$state_file" ] && touch "$state_file" 2>/dev/null
  fi

  printf 'session-kit\n'
  printf 'Session id: %s\n' "$sid"
  printf 'State file: %s\n' "$state_file"

  case $source in
    startup | clear | '')
      printf 'This is a new session. Before anything else in your first response, invoke the session-kit:start skill and follow it: it sets the workflow (single-agent or multi-agent) and whether the session runs autonomously. Skip it if you are a subagent or the session is non-interactive (print mode).\n'
      ;;
    *)
      if [ -f "$state_file" ]; then
        state=$(tr '\n\r\t' '   ' < "$state_file" 2>/dev/null)
        printf 'Session setup (restored): %s\n' "$(describe_setup "$state_file")"
        printf 'This setup was saved earlier in this session. Keep working with it: don'"'"'t ask the startup questions again, and don'"'"'t toggle autonomous mode because of this note.\n'
        if [ "$(json_bool "$(json_obj "$state" cloud)" on)" = true ]; then
          printf 'Cloud agent rules: %s (read it before dispatching).\n' \
            "${CLAUDE_PLUGIN_ROOT:-the session-kit plugin folder}/skills/start/cloud.md"
        fi
        if [ "$source" = resume ] && [ "$(json_bool "$(json_obj "$state" autonomous)" on)" = true ]; then
          printf 'Background commands, heartbeats and the usage-limit wake-up from before the resume have stopped. If unattended work is still under way, start keep-awake, the heartbeat and the usage-limit wake-up again as described in %s, and record the new ids in the state file. Read that file rather than invoking the skill, which would toggle the mode.\n' \
            "${CLAUDE_PLUGIN_ROOT:-the session-kit plugin folder}/skills/autonomous-mode/SKILL.md"
        fi
      elif [ "$source" = fork ]; then
        printf 'This session was forked from another one. Keep the setup the conversation already settled and don'"'"'t ask the startup questions again. Save that setup to the state file above so it survives a summary of the chat.\n'
      else
        printf 'No setup was saved for this session. Keep the setup the conversation already settled (single-agent and not autonomous if none), and don'"'"'t ask the startup questions again.\n'
      fi
      ;;
  esac

  print_main_chat
  print_list "$input"
  print_rules "$state_dir" "$sid"
  print_hook "$raw" workflow-ignore.sh
  print_hook "$raw" discord.sh session-start
}

main 2>/dev/null
exit 0
