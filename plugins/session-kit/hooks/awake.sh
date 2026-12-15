#!/usr/bin/env bash
# session-kit keep-awake hook.
#
#   awake.sh start   SubagentStart: register the subagent as a keep-awake task
#   awake.sh end     SubagentStop: unregister it
#   awake.sh sweep   SessionStart: clean up what a crashed run left behind
#
# The task id is "sub-" and the agent_id from the hook's JSON input. Without an
# agent_id there is nothing to pair a start with a stop, so the hook does
# nothing. sk-awake, in ../bin, does the work and returns at once: it writes a
# file and starts or wakes a background watcher.
#
# It must never fail or slow the agent, so every path exits 0, and a problem
# goes to the keep-awake log instead. SK_AWAKE_BIN points it at another
# sk-awake (the tests use that).

# log_problem <text>: a line in the keep-awake log, if it can be written.
log_problem() {
  local dir=${SK_AWAKE_DIR:-${HOME:-}/.claude/session-kit/awake}
  [ -n "${HOME:-}" ] || [ -n "${SK_AWAKE_DIR:-}" ] || return 0
  mkdir -p "$dir" 2>/dev/null || return 0
  printf '%s awake hook: %s\n' "$(date '+%Y-%m-%d %H:%M:%S' 2>/dev/null)" "$1" >> "$dir/awake.log" 2>/dev/null
  return 0
}

main() {
  local action=${1:-} raw="" id bin
  # Read the input so the writer never hits a closed pipe.
  if [ ! -t 0 ]; then
    raw=$(cat 2>/dev/null)
  fi
  bin=${SK_AWAKE_BIN:-$(dirname "$0")/../bin/sk-awake}
  if [ ! -f "$bin" ]; then
    log_problem "$bin is missing"
    return 0
  fi

  case $action in
    sweep)
      bash "$bin" sweep > /dev/null 2>&1 || log_problem "sweep failed"
      return 0
      ;;
    start | end) ;;
    *) return 0 ;;
  esac

  id=$(printf '%s' "$raw" | tr '\n\r\t' '   ' |
    sed -n -E 's/.*"agent_id"[[:space:]]*:[[:space:]]*"([^"\\]*)".*/\1/p' | head -n 1)
  if [ -z "$id" ]; then
    log_problem "no agent_id in the $action input; skipped"
    return 0
  fi
  bash "$bin" "$action" "sub-$id" > /dev/null 2>&1 || log_problem "$action sub-$id failed"
  return 0
}

main "$@" 2>/dev/null
exit 0
