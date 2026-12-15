---
name: autonomous-mode
description: Toggle autonomous mode for this session. When on, stop asking clarifying questions and make the best-effort call instead, so work keeps running for a long stretch while the user is away from the keyboard. Invoking it once turns it on; invoking it again while it's on turns it off. Use when the user says "turn on autonomous mode", "go autonomous", "stop asking me things", "I'm stepping away, keep going", or similar, and when they ask for one task to be done that way ("autonomously do X", "do X in autonomous mode"), which turns it on for that task only.
---

# Autonomous mode

A toggle for the whole session or for one task. Its state lives in this session's state file, so it survives a summary of the chat (compaction) and a resume.

## Find the current state

Read this session's state file first: `~/.claude/session-kit/state/${CLAUDE_SESSION_ID}.json`. The session-kit hook also prints its path at session start as `State file: ...`. If the path above has no session id in it (it shows a placeholder, or the file name is just `.json`), use the hook's path.

- `autonomous.on` is `true`: this call turns the mode **OFF**.
- The file or the field is missing, or `autonomous.on` is `false`: this call turns it **ON**.
- A hook note such as `Session setup (restored): ... Autonomous: ON` after a summary or a resume means it's on, even when the conversation no longer shows the call that turned it on.
- Two exceptions keep it as it is. A task-scoped request while session scope is already on changes nothing (see "Scope"). If the user asked for a specific state ("turn it on") and it's already in that state, say so and change nothing.

Fall back to the conversation only when there's no session id or the state file can't be read. Then scan back for the most recent call of this skill: none, or one that turned it off, means this call turns it on. One that turned it on, with nothing since that turned it off, means this call turns it off. A task-scoped ON that has switched itself off counts as off.

Say the new state in one short line, such as `Autonomous mode: ON (this session)` or `Autonomous mode: OFF`. Don't ask the user to confirm the toggle.

## Save the state

Write the new state back to the state file. Read the file first, change only the `autonomous` object and `updatedAt`, and keep every other field, such as `workflow`:

```json
{
  "workflow": "multi",
  "autonomous": {
    "on": true,
    "scope": "task",
    "task": "fix the failing build",
    "heartbeatCronId": "c41d9e",
    "resetWakeCronId": "f83a1c",
    "resetWakeAt": "2026-01-01T15:41Z"
  },
  "updatedAt": "2026-01-01T12:00:00Z"
}
```

- `scope` is `"session"` or `"task"`. `task` names the task in a few words and is set only for task scope.
- `heartbeatCronId` is the id of the heartbeat. Record it when you start it, so you can stop it after a summary of the chat. Keep-awake needs no id of its own: its task id is this session's id (see "Keep the computer awake"). A state file from an older version may still have `keepAwakeTaskId`, the id of a background `caffeinate` command. Stop that command with `TaskStop` once, if it's still running, and drop the field.
- `resetWakeCronId` is the id of the one-shot usage-limit wake-up, and `resetWakeAt` the UTC minute it fires (see "Wake up when the 5-hour limit resets").
- When it turns off, save `"autonomous": { "on": false }`.

Use the Write tool with the absolute path, or a Bash heredoc. If the write is refused or fails, carry on, and say in one line that the setting won't survive a summary of the chat.

## Scope: session or one task

- **Session scope.** The user turns it on by itself ("turn on autonomous mode", `/session-kit:autonomous-mode` with no task), the `session-kit:start` skill turns it on, or a question went unanswered. It stays on until toggled off.
- **Task scope.** The user asks for a specific task to be done autonomously ("autonomously fix the build", `/session-kit:autonomous-mode` followed by a task). It's on for that task only. When the task is finished and you've given the final report, turn it off yourself: end that message with `Autonomous mode: OFF (task finished)`, end keep-awake, stop the heartbeat and the usage-limit wake-up, and save it as off. Normal behavior resumes from the next message.
- If session scope is already on when a task-scoped request arrives, nothing changes: it stays on after the task.

In the ON line, say which scope applies: `Autonomous mode: ON (this session)` or `Autonomous mode: ON (until <task> is done)`.

## Turning ON

State the following as a standing directive for the rest of the session, or for the task in task scope:

- Don't use `AskUserQuestion`, and don't pause in text to ask a clarifying question, for anything you can reasonably decide yourself. Pick the most sensible interpretation or default, note the assumption in one line, and keep going without waiting for a reply.
- In the Claude desktop app, never end a turn on a question. Leave `ask`, `actions` (the buttons) and `blocked` out of `mcp__ccd_turn__wrap_up`, since any of them leaves the session waiting in the next-step box, and don't call `mcp__ccd_session__start_session` with `"initiation": "offer"`, whose New session / Do it here card waits too. If the step you'd have asked about is safe and can be undone, such as a fix you found, a local commit or merge, or the next part of the work, do it. If it needs the user, such as a push, deleting data, spending money or sending a message, skip it, keep going with any other work, and name it in the recap. Do work you'd have offered as a new session here, unless the user asked in their own words for a separate session; then start it with `"initiation": "user_asked"`. A session-kit hook denies these calls while autonomous mode is on.
- One exception: the `session-kit:brainstorm` skill still asks its question rounds and waits for the user's go-ahead while autonomous mode is on. Autonomous mode covers the work after the go.
- Don't stop a multi-step task partway through just to report interim status and wait. Carry it through to completion, and report at natural milestones or at the end.
- This changes when you stop to ask, not what's safe to do. Still pause for irreversible or high-blast-radius actions that need explicit sign-off: force-pushing, dropping data, sending messages outside the session, spending money, deleting things you didn't create. Normal judgment about risk and reversibility still applies.
- If you hit a real blocker, such as missing credentials, contradictory requirements with no reasonable default, or something only the user can authorize, stop and say so. Autonomous mode means defaulting to a decision, not never stopping.
- Keep a running tally of every call you make on your own: each assumption picked, default chosen or decision taken without asking. At a natural stopping point (end of turn, a milestone, or completion), close with a short "Decisions I made" list, one line each, specific enough that the user can spot-check or override any of them. Leave the list out only if the turn needed no such calls, and don't pad it with routine steps.

## Keep the computer awake

When it turns on, in either scope, keep the Mac awake while work runs unattended, with session-kit's keep-awake helper, `"${CLAUDE_PLUGIN_ROOT}/bin/sk-awake"`. It never runs around the clock: it runs only while a task is registered, in 32-minute Amphetamine sessions, and ends when the last task ends. Each subagent registers itself through the SubagentStart and SubagentStop hooks, so only the main session registers its own work here.

- Run `"${CLAUDE_PLUGIN_ROOT}/bin/sk-awake" start <session id>`, with this session's id (the file name of its state file, without `.json`). It returns at once. It registers the task and makes sure a background watcher is running. The watcher starts an Amphetamine session of 32 minutes with the display allowed to sleep, renews it every 30 minutes before it ends, and ends it when no task is left. It isn't a background shell command, so there's nothing to stop with `TaskStop` and no id to save.
- It works only on macOS. Elsewhere it prints that and exits 0. Then say so in the ON line, for example `Autonomous mode: ON (this session) · keep-awake not available on this system`. On a Mac, say `Autonomous mode: ON (this session) · Mac kept awake while work runs`.
- A task that isn't renewed lapses after 6 hours, in case the session dies. Run the same `start` command on every heartbeat fire and every wake-up: registering an id again only renews it, and never starts a second session.
- Without Amphetamine (Mac App Store), the helper uses `caffeinate -ims -t 1920` for each 32-minute window instead. `sk-awake status` shows which one it's using, and whether the sudoers rule is installed.
- Remind the user once to keep the Mac on power. Keep-awake ends by itself when the battery drops below 35% and starts again on power or at 35%. With the sudoers rule from the README, the Mac also stays awake with the lid closed, in Low Power Mode. Without that rule, closing the lid still puts the Mac to sleep, and the helper logs it once.
- During a usage pause (see "Usage limits" in the start skill), keep-awake stays on through a 5-hour stop, so the wake-up fires on time, and ends for a daily-share stop, which lasts until the next midnight. Registering the same id again, as the wake-up's restart does, only renews the task.
- When the mode turns off (toggled off, or a task-scoped run finishes), run `"${CLAUDE_PLUGIN_ROOT}/bin/sk-awake" end <session id>`. It ends the Amphetamine session at once, unless a subagent is still working.

## Keep going through usage limits

When the mode is on and a usage limit stops agents or workflows (the error says when the limit resets), don't end the run.

- In the main session, keep a recurring heartbeat with `CronCreate` at an off-minute schedule such as `7,37 * * * *`, and save its id as `heartbeatCronId`. It normally starts when agent work begins (see the next section). If it isn't running yet when a limit hits, start it then. Its prompt names the plan file and what was stopped, and tells it to renew keep-awake with `sk-awake start <session id>`. On every fire, it resumes each stopped agent with `SendMessage`, or a stopped workflow with `resumeFromRunId`, instead of starting duplicates. In a multi-agent session it keeps to the agent cap (see "Stay within the agent cap").
- Keep a short plan file in the session's scratchpad directory, so each heartbeat knows what's next.
- If the limit is still in effect, the heartbeat does nothing and waits for the next fire.
- Keep the computer awake (see above).
- When the run is done or the mode turns off, delete the heartbeat with `CronDelete`, using `heartbeatCronId` from the state file, and the usage-limit wake-up, using `resetWakeCronId`.
- Tell agents to commit after each step, so a stop loses nothing.

## Wake up when the 5-hour limit resets

In the Claude desktop app, the main session schedules a wake-up for one minute after the 5-hour usage window resets, so work goes on as soon as the limit lifts. A subagent doesn't do this.

### Check the window

Check when work starts (the mode turns on with a task, or a new task arrives while it's on). After that, check at least once an hour while the mode is on: on a heartbeat fire, or between steps of long work once an hour has passed since the last check. Checking on every heartbeat fire is fine.

1. Call `mcp__ccd_session_mgmt__get_usage`. In `plan.windows`, find the window labeled `5-hour limit` and read its `percentUsed` and `resetsAt`. If a weekly window is at `percentUsed` 100, use that window's `resetsAt` instead: the 5-hour reset won't free the session. When the 5-hour `percentUsed` is 90 or more, bring the plan file up to date and commit finished work, so the wake-up can pick up from there.
2. Turn `resetsAt` into the wake-up time, the first whole minute at least one minute after it. This prints the cron in local time, then the UTC stamp for `resetWakeAt`:

   ```bash
   r="2026-11-30T03:40:00.492Z"   # resetsAt
   s=${r%Z}; s=${s%%.*}
   t=$(date -j -u -f %Y-%m-%dT%H:%M:%S "$s" +%s 2>/dev/null || date -u -d "$s" +%s)
   w=$(( (t + 119) / 60 * 60 ))
   date -r "$w" '+%-M %-H %-d %-m *' 2>/dev/null || date -d "@$w" '+%-M %-H %-d %-m *'
   date -u -r "$w" +%Y-%m-%dT%H:%MZ 2>/dev/null || date -u -d "@$w" +%Y-%m-%dT%H:%MZ
   ```

3. Compare the stamp with `resetWakeAt` in the state file. Compare stamps, not raw `resetsAt` values: their milliseconds change from call to call.
   - Same stamp: a wake-up is already set for this reset. Do nothing.
   - No `resetWakeAt`, or a different stamp (the window moved): if `resetWakeCronId` is set, delete that job with `CronDelete`. Then call `CronCreate` with the cron from step 2, `recurring: false`, and the wake-up prompt below. Save the returned id as `resetWakeCronId` and the stamp as `resetWakeAt`.

Skip the check, and rely on the heartbeat as before, when `get_usage` isn't available (the CLI and other surfaces), when its `plan.status` isn't `"ok"`, or when no `5-hour limit` window has a `resetsAt`. After `"unavailable"`, try again at the next check.

The wake-up prompt, with the real paths filled in:

```text
session-kit: the 5-hour usage limit reset a minute ago. Resume the autonomous run. State file: <state file>. Plan file: <plan file>. Follow "When the wake-up fires" in <path of this SKILL.md>.
```

At the same checks, apply "Usage limits" in the start skill (`${CLAUDE_PLUGIN_ROOT}/skills/start/SKILL.md`): its stops and reminders hold in autonomous runs too. A stop that waits for a daily weekly share schedules its own one-shot wake-up at 12:01 AM local time the next day, when the new day's share starts, and the paused work resumes with that share; record it the same way, as `resetWakeCronId` and `resetWakeAt`. While paused, the heartbeat and any 5-hour wake-up are deleted and the wake-up restarts them (see "Usage limits"), so `heartbeatCronId` is removed from the state file until then.

### When the wake-up fires

1. The job is gone once it fires. Remove `resetWakeCronId` and `resetWakeAt` from the state file.
2. If autonomous mode is off or the run is done, stop here.
3. Read `workflow` in the state file:
   - **Single-agent:** continue the interrupted work from where it stopped. The plan file and the conversation say where that was. Then take the next queued item from the project's `.list.json`, if it keeps one.
   - **Multi-agent:** resume the agents that stopped on the usage limit with `SendMessage`, and every stopped workflow with `resumeFromRunId`, up to the agent cap (see "Stay within the agent cap"). Never start a duplicate of anything still running.
4. In either workflow, restart any background service the session relies on that has stopped: keep-awake (`sk-awake start <session id>`: it starts a new session after a daily-share stop ended it, and after a 5-hour stop it only renews the task that is still registered), Discord or other listeners, dev servers, and the heartbeat if `CronList` no longer shows it. Record any new ids in the state file, then carry on with the work, or with coordinating it in multi-agent.
5. Run "Check the window" again to schedule the wake-up for the next window. If the new window has no `resetsAt` yet, the next hourly check schedules it.

## Stay within the agent cap

In a multi-agent session, `agentCap` in the state file is the most worker agents that may run at once (see "Multi-agent" in the start skill). `null` means no cap, and a multi-agent state file without the field means 4. Every heartbeat fire, wake-up and restart below keeps to it:

- Count the agents still running first. A resumed agent and a fresh replacement each take a slot.
- Resume or start agents only while the count is under the cap. Leave the rest stopped, with a note in the plan file, and resume them as slots free up.
- Resume stopped agents before starting queued work: they hold commits and context that new agents don't.
- When a slot frees up and nothing is stopped, start the next queued piece whose dependencies are met and whose files don't overlap a running agent's.
- When the project keeps a task list (`.list.json`, see `session-kit:checklist`), queued pieces come from it, in its order. Items waiting on the user never start, even in autonomous mode.

## Keep going when agents fail or stall

When the mode is on, a failed, crashed or stalled agent or workflow never ends the run. Neither does finding no agents running while the plan file still lists work.

- Start the heartbeat as soon as autonomous work with agents begins, not only after a limit is hit.
- On every fire, the heartbeat also checks for failures and stalls. It reads the plan file, then checks each agent or workflow listed there: task notifications, the workflow's `journal.jsonl`, and agent transcript files that stopped growing.
- Resume a stopped agent with `SendMessage`. Resume a stopped workflow with the Workflow tool's `resumeFromRunId`; agents that already finished come back from cache.
- If resuming fails, start a fresh agent whose brief says what was already committed.
- Resume and restart within the agent cap (see "Stay within the agent cap").
- Never start a duplicate of something still running.
- Before restarting, read the error. If the same step fails the same way twice, change the approach instead of retrying it unchanged: a smaller task, a different brief, or a fix for the cause.
- Note each restart and why in the plan file and in the "Decisions I made" list.
- When the run is done, delete the heartbeat and the usage-limit wake-up with `CronDelete`.
- Set each agent's model and effort as the start skill's "Multi-agent" section says for the state file's `agentModels`: leave them out for `"inherit"` (or a missing field), set them by difficulty for `"adaptive"`, and use the ones the user names, and write Sonnet briefs as small specs, as that section says. Keep the floors (Sonnet at least medium, Opus at least high) and end each Agent call's `description` with the model and effort, as that section says.

## After a summary of the chat or a resume

- After a summary, keep-awake, the heartbeat and the usage-limit wake-up are still running. The ids of the last two are in the state file; keep-awake is the task named after this session's id.
- After a resume, background commands, heartbeats and the usage-limit wake-up from before have stopped. The keep-awake watcher runs on its own, but its task lapses after 6 hours, so run `sk-awake start <session id>` again. If unattended work is still under way, start the rest again as described above and record the new ids. For the wake-up, drop the old `resetWakeCronId` and `resetWakeAt` and run "Check the window". Do this without toggling the mode.

## Recap format

Keep each line of the decisions list to the decision plus a few words of why, if the reason isn't obvious. Don't restate the whole task. For example:

```
Decisions I made:
- Kept the old config loader as a fallback, since two callers still use it
- Used port 8080 for the dev server because 3000 was taken
- Left the lint warnings in utils/ alone: they predate this task
```

## Turning OFF

Say plainly that normal behavior resumes: ask clarifying questions and confirm nontrivial decisions as usual for the rest of the session.

Then clean up, using the ids in the state file:

- End keep-awake with `"${CLAUDE_PLUGIN_ROOT}/bin/sk-awake" end <session id>`.
- Delete the heartbeat with `CronDelete` (`heartbeatCronId`).
- Delete the usage-limit wake-up with `CronDelete` (`resetWakeCronId`).
- Save `"autonomous": { "on": false }`.

If an id is missing, for example because a write failed, look for the task or the scheduled job in the conversation or with `CronList`, and stop it there.
