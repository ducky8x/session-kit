---
name: start
description: Set up how this session runs, single-agent or multi-agent, how many worker agents a multi-agent session runs at once, whether they pick their model and effort by task, autonomous or not, cloud agents or not, and how far into the usage limits it may work, save the choice, then work that way. It also covers work handed over from the user's Claude Duet main chat (boss and workers). The session-kit SessionStart hook asks for it at the start of every new session. Also use mid-session when the user types /start or asks to switch ("go multi-agent", "switch to single-agent", "cap agents at 3", "adaptive agents on", "turn autonomous on for the session", "turn cloud agents on"), or asks to create a rules file for session-kit, or to add the boss-and-workers setup to a project.
---

# Start

This skill sets up the session: the workflow (single-agent or multi-agent), how many worker agents a multi-agent session runs at once, whether they pick their model and effort by task, whether it runs autonomously, whether worker tasks may run as cloud agents, and how much of the usage limits the session may spend. It saves them in a state file, so the setup survives a summary of the chat (compaction) and a resume.

## State file

This session's state file is `~/.claude/session-kit/state/${CLAUDE_SESSION_ID}.json`. The session-kit hook also prints it at session start as `State file: ...`, next to `Session id: ...`. If the path above has no session id in it (it shows a placeholder, or the file name is just `.json`), use the hook's path instead. Never write a state file without a session id in its name.

The file holds one JSON object. A missing field means not set.

```json
{
  "workflow": "multi",
  "agentCap": 4,
  "agentModels": "adaptive",
  "autonomous": { "on": true, "scope": "session" },
  "cloud": { "on": true, "remote": "unknown" },
  "usage": { "fiveHour": 98, "weekly": "daily", "weeklyTotal": 98, "remindAt": [80, 90] },
  "updatedAt": "2026-01-01T12:00:00Z"
}
```

- `workflow` is `"single"` or `"multi"`. This skill owns it.
- `agentCap` is the Agents answer: the most worker agents a multi-agent session runs at once, as a whole number, or `null` for no cap. This skill owns it. A single-agent session doesn't write it, and a switch to single-agent leaves it in place for a switch back.
- `agentModels` is the Agent model answer: `"adaptive"` or `"inherit"`. This skill owns it. `"adaptive"` means the coordinator sets the model and effort of each worker agent by the task's difficulty (see "Multi-agent"). `"inherit"` means every worker agent runs on the session's model and effort. A single-agent session doesn't write it, and a switch to single-agent leaves it in place for a switch back. A multi-agent state file without the field, from an older session, means `"inherit"`.
- `autonomous` belongs to the `session-kit:autonomous-mode` skill, which adds the scope, the task and the ids of its background jobs. When you change `workflow`, `agentCap`, `agentModels` or `cloud`, keep the other fields as they are.
- `cloud` is the Cloud answer. Yes writes `{ "on": true, "remote": "unknown" }` and No writes `{ "on": false }`. This skill owns `cloud.on`. `remote` says whether cloud subagents really run in the cloud in this session: `"unknown"` until the first cloud task reports back, then `"available"` or `"unavailable"`, set as `cloud.md` in this skill's folder describes.

- `usage` is the Usage answer (see "Usage limits"). This skill owns it. `fiveHour` is the percent of the 5-hour window to stop at, or `null` for no stop. `weekly` is `"daily"` (a daily share of `weeklyTotal`), `"flat"` (stop at `weeklyTotal` percent) or `"none"`. `remindAt` lists the percents at which to remind the user. The autonomous-mode skill may add `reminded`, the reminders already sent for each window.

To update the file, read it if it exists, change only your fields, set `updatedAt` to the current time, and write the whole object back. Use the Write tool with the absolute path from the hook, or a Bash heredoc:

```bash
mkdir -p ~/.claude/session-kit/state
cat > ~/.claude/session-kit/state/${CLAUDE_SESSION_ID}.json <<'EOF'
{ "workflow": "single", "autonomous": { "on": false }, "cloud": { "on": false }, "updatedAt": "2026-01-01T12:00:00Z" }
EOF
```

If the write is refused or fails, carry on, and say in one line that the setup won't survive a summary of the chat.

## When to ask

Ask at the start of a new session, before acting on the user's first message. Skip the questions when:

- the first message already says how to run (for example "multi-agent, autonomous, cloud: ..." or "single-agent, no cloud: ..."). Use that, and ask only what it leaves open. "cloud" answers the Cloud question Yes, and "no cloud" answers it No. A cap such as "cap 3", "4 agents" or "no agent cap" answers the Agents question. "Adaptive agents" answers the Agent model question Adaptive, and "same model agents" or "agents on this model" answers it Same as this session;
- you are a subagent, or the session is non-interactive (print mode, `-p`). Don't ask anything and don't write `cloud`, `agentCap` or `agentModels`; work single-agent unless the request says otherwise;
- the hook restored a setup after a resume or a summary of the chat (`Session setup (restored): ...`), or the conversation already settled it;
- the first message is work handed over from the main chat: it's marked as sent by another Claude session, or says it comes from the main chat, Claude Duet or the boss (see "Work from the main chat"). Nobody is at the keyboard to answer. Use what the message says about the setup, and for the rest: **Multi-agent**, **Agents: 4**, **Agent model: Adaptive**, **Cloud: No** and the default Usage. Turn autonomous mode on for that task only, by invoking `session-kit:autonomous-mode` with the task, unless the message says otherwise. Don't ask about Discord, and write nothing for it, so the next session at the keyboard asks.

## How to ask

Make one `AskUserQuestion` call with four questions: Workflow, Autonomous, Cloud and Usage. One call holds at most four questions, so once it's answered, make a second call for the rest: Agents and Agent model when the Workflow answer was Multi-agent, and Discord when it hasn't been offered yet (see "Discord offer"). That makes at most three questions. When none applies, skip the second call. Don't mark any option "(Recommended)": this is the user's choice.

1. Question "Which workflow should this session run on?", header "Workflow":
   - **Single-agent**: "One agent does all the work itself."
   - **Multi-agent**: "This agent only manages: it sends tasks to worker agents, collects and combines their results, and handles the repo and git."
2. Question "Should this session run autonomously?", header "Autonomous":
   - **No**: "Ask me when a decision is mine to make."
   - **Yes**: "Don't ask me anything; decide, note the assumption, keep going."
3. Question "Use cloud agents for worker tasks?", header "Cloud". Mark neither option as the default:
   - **No**: "Worker agents run on this computer."
   - **Yes**: "In multi-agent sessions, tasks that don't need this computer run as cloud subagents once Claude Code offers them; until then they run here."
4. Question "How far into the usage limits may this session work?", header "Usage". The first option is the default:
   - **98% · daily share (Default)**: "Stop at 98% of the 5-hour window, and at today's share of 98% of the weekly limit, so the week's usage is spread over its days. Remind me at 80% and 90%."
   - **98% · whole week**: "Stop at 98% of the 5-hour window and at 98% of the weekly limit, with no daily share. Remind me at 80% and 90%."
   - **No stop**: "Work until a limit stops it. Remind me at 80% and 90%."

   A typed answer (through Other) sets the numbers, for example "90% 5-hour, weekly 70% daily". Read the 5-hour stop, the weekly mode and total, and any reminder percents from it; anything it leaves out keeps the default.
5. Only when the Workflow answer was Multi-agent, in the second call: question "How many worker agents may run at once?", header "Agents". The first option is the default:
   - **4 (Default)**: "Up to 4 worker agents run at the same time. When one finishes, the next queued task takes its place."
   - **2**: "Up to 2 at a time, which is lighter on this computer and on usage."
   - **6**: "Up to 6 at a time, for work that splits into many independent pieces."
   - **No cap**: "Run as many at once as the work splits into."

   A typed answer (through Other) gives any whole number, for example "3".
6. Only when the Workflow answer was Multi-agent, in the second call, next to Agents: question "How should worker agents pick their model and effort?", header "Agent model". The first option is the default:
   - **Adaptive (Default)**: "Opus for UI, animation and hard work, Sonnet for easy and moderate fixes; effort matched to the task, never below medium on Sonnet or high on Opus."
   - **Same as this session**: "Every worker agent runs on this session's model and effort."
7. Only when the session-start hook printed `Discord: not offered yet.`, in the second call: question "Set up Discord now?", header "Discord". Mark neither option as the default:
   - **Yes**: "Set up a private Discord server where each session gets a channel for its updates and your replies. Runs after these questions."
   - **No**: "Don't set it up. You can turn it on later with /discord on."

Then, in the same turn:

1. Write the state file: `workflow`; in a multi-agent session, `agentCap` from the Agents answer (`4`, `2`, `6`, the typed number, or `null` for No cap) and `agentModels` from the Agent model answer (`"adaptive"` or `"inherit"`); `"autonomous": { "on": false }` if the Autonomous answer was No; `usage` from the Usage answer (the default is `{ "fiveHour": 98, "weekly": "daily", "weeklyTotal": 98, "remindAt": [80, 90] }`, "whole week" sets `"weekly": "flat"`, "No stop" sets `"fiveHour": null, "weekly": "none"`); and `cloud`, which is `{ "on": true, "remote": "unknown" }` if the Cloud answer was Yes and `{ "on": false }` if it was No.
2. Say the result in one line, for example `Workflow: multi-agent · Agents: 4 at once · Agent model: adaptive · Autonomous: ON · Cloud agents: ON · Usage: 98% 5-hour, daily share of 98% weekly`. With no cap, say `Agents: no cap`. For Same as this session, say `Agent model: same as session`. A single-agent session leaves the agent parts out.
3. If the Autonomous answer was Yes, invoke `session-kit:autonomous-mode`. That turns it on for the whole session.
4. If a `.agentcontext` file exists in the current folder or any parent folder, invoke `session-kit:load-context`. It keeps its brief short when a request is waiting. To check:

   ```bash
   d=$PWD; while :; do [ -e "$d/.agentcontext" ] && { echo "$d/.agentcontext"; break; }; [ "$d" = / ] && break; d=$(dirname "$d"); done
   ```

5. If Discord was offered, act on the answer (see "Discord offer").
6. Carry on with the user's first request.

Follow the same steps when you skipped the questions because the first message settled them.

## Discord offer

On macOS, while `~/.claude/session-kit/discord/config.json` doesn't exist (Discord was never offered or set up), the session-start hook prints `Discord: not offered yet.` Only then ask the Discord question. Ask it even when the first message settled the others, and only once in a session: a later `/start` doesn't ask it again.

- **Yes**: after steps 1 to 4, invoke `session-kit:discord`, which runs its guided setup. The user's first request waits until the setup is done or the user sets it aside.
- **No**: save the answer so it isn't offered again, then say in one line that Discord can be turned on later with `/discord on`:

  ```bash
  mkdir -p ~/.claude/session-kit/discord && chmod 700 ~/.claude/session-kit/discord
  [ -e ~/.claude/session-kit/discord/config.json ] || printf '{"offered":true,"enabled":false}\n' > ~/.claude/session-kit/discord/config.json
  ```

- **No answer**: write nothing and skip the setup, so the next session asks again. The rules for unanswered questions below don't pick an answer for this one.

## If the question goes unanswered

When an answer timeout is set, an unanswered question closes by itself with a note that the user may be away from the keyboard. Treat that as no answer: use **Single-agent**, **Autonomous: ON**, **Cloud: No** and the default Usage, say so, and follow the steps above.

If the first call was answered with Multi-agent and the second call goes unanswered, keep the other answers and use **4** for Agents and **Adaptive** for Agent model. The standing rule below applies to it as to any unanswered question.

## Standing rule: an unanswered question means work autonomously

For the rest of the session, whenever any `AskUserQuestion` comes back auto-continued because nobody answered:

- Take the option you'd recommend.
- Turn autonomous mode on by invoking `session-kit:autonomous-mode`, unless the state file says it's already on.
- Ask nothing more this session.
- In your next message, name the question that went unanswered and what you picked.

## Rules file

The user's standing rules live in `~/.claude/session-kit/rules.md`. The user owns that file and the plugin never overwrites it. The session-kit hooks load it into the session at startup, after `/clear`, after a summary of the chat and on resume, and into every subagent. A file of up to 8000 bytes loads in full. A larger one gets only a note telling the model to read it, so it should stay under 8000 bytes.

If there's no rules file and the user asks for one, copy the template from this skill's folder, without replacing an existing file:

```bash
mkdir -p ~/.claude/session-kit
[ -e ~/.claude/session-kit/rules.md ] || cp "${CLAUDE_SKILL_DIR}/rules-template.md" ~/.claude/session-kit/rules.md
```

Then tell the user to edit it, that it loads in full only while it stays under 8000 bytes, and that changes apply from the next session start, `/clear` or new subagent.

## Single-agent

Do the work yourself. Spawn subagents only when the user asks for them. Work handed over from the main chat counts as such an ask: do that task with subagents (see "Work from the main chat").

A Cloud answer of Yes is saved and restated, but a single-agent session sends nothing to cloud agents.

## Multi-agent

Choosing this is the user's explicit request to use subagents (the Agent tool) for the whole session. You are the coordinator, the agent the user talks to. Worker agents do the building.

You do these yourself:

- talking with the user: take requests, say which agent is on what, and report what came back;
- planning, splitting the work into tasks and writing the briefs;
- dispatching agents and tracking them;
- reading results, diffs and files to review and plan;
- making the decisions;
- the repo and git: branches, worktrees, commits, merges, a test run after each merge, and pushes when the user asks for them. Follow the project's own conventions (`CLAUDE.md`, `.agentcontext`, `CONTRIBUTING` and similar).

Everything that is real implementation goes to an agent: writing or editing code and docs, research, debugging, and verifying a change. If you can't tell whether a task is mechanical, treat it as work and dispatch it.

How to manage:

- Run agents in the background so you stay responsive to the user. Run independent tasks in parallel and dependent ones in order. Never put two agents on the same files, and don't duplicate an agent's work yourself.
- Write each brief so it stands alone. It gives:
  - the goal and the files involved;
  - the branch and worktree to work in;
  - the project's rules from its context files (`CLAUDE.md`, `.agentcontext` and similar), such as branch naming, commit style and any attribution rule;
  - when the task counts as done;
  - what to report back.

  The SubagentStart hook gives every agent the user's rules file, so a brief doesn't need to repeat those rules. It still has to carry the project's own.
- A brief for a Sonnet agent is a small spec, written out in full, because Sonnet does best when nothing is left to guess. On top of the usual brief, it gives:
  - what the change is and why, in the user's own words where there are some;
  - the exact files and, where known, the functions, types, lines or settings to change, and what each change is;
  - the approach to take, and the cause when it's a fix;
  - named edge cases and what should happen in each;
  - the tests to add or update, by name or behavior, and the commands that check the work;
  - what is out of scope, including the files other agents own;
  - the decisions already made, so the agent never has to stop and ask. Brainstorm's question rounds don't run here: settle the answers yourself from the code, the request and the project's conventions, and write them into the brief.

  If you can't write a brief that detailed, the task isn't understood well enough yet: read more first, or give it to Opus.
- Review each result. If it's wrong or incomplete, send it back to the same agent with `SendMessage`, which keeps its context, or dispatch a fix. Don't patch it yourself.
- Merge one branch at a time and run the project's tests after each merge, as a background command. If a merge conflicts in more than a line or two, dispatch an agent to resolve it.
- Pick each worker agent's model and effort by `agentModels` in the state file. A model or effort the user names for a task always wins.
  - `"inherit"`: leave out `model` and `effort` on Agent calls, so the agent runs on the session's model and effort. A multi-agent state file without the field, from an older session, means this.
  - `"adaptive"`: set `model` and `effort` on every Agent call, by the task. Take the first rule that fits:
    1. **UI work** (screens, layout, visual design, icons, UI text, rendering checks): `model: "opus"`, `effort: "high"`, or `"xhigh"` for big or intricate UI. This wins over the rules below, except the next one.
    2. **Animation and motion work**: `model: "opus"`, `effort: "high"` or `"xhigh"`.
    3. **Hard work that isn't UI**: `model: "opus"`, `effort: "high"`, or `"xhigh"` for the hardest. Examples: joining work across modules, merges with conflicts, new architecture, debugging a failure with an unknown cause.
    4. **Moderate work that isn't UI**: `model: "sonnet"`, `effort: "high"`, or `"xhigh"` when the logic is tricky but well understood. Examples: one feature in files you already know, with tests; networking, retries and timeouts, reachability, URL schemes, timers with tests. Such work goes to Opus only when it's truly hard (an unknown cause, work across modules, new architecture).
    5. **Easy work that isn't UI**: `model: "sonnet"`, `effort: "medium"`. Examples: a change of a few lines, a label or setting change, a one-file fix whose cause is known, a follow-up on a finished branch.

    A brief for a Sonnet agent follows the small-spec rule above.

    When two rules could fit, take the harder one. A resumed agent keeps its model and effort, so when a follow-up needs a different model or effort (an easy fix after an Opus agent's hard task, say), start a new agent with a brief that stands alone instead of resuming.
  - Floors: Sonnet never runs below `effort: "medium"`, and Opus never below `effort: "high"`. They apply to adaptive and to any model or effort you pick yourself, so never use `"low"`, or `"medium"` on Opus. A model or effort the user names for a task still wins, even below a floor.
- Label every Agent call. End its `description` with the model, the effort and where it runs, for example "Build the Printer tab · Opus high · local" or "Fix a typo · Sonnet medium · cloud", so the user sees them in the agent list. With `"inherit"`, end it with "· session model · local" (or "· session model · cloud"). The last word is "cloud" only when the Agent call really dispatches a cloud agent (`isolation: "remote"`, see cloud.md). Everything else is "local", including a cloud task that falls back to running on this Mac.
- Keep to the agent cap, `agentCap` in the state file:
  - Never have more than `agentCap` worker agents running at once, cloud agents included. An agent counts as running from its dispatch until its final report, and one you resume with `SendMessage` counts again. `null` means no cap. A multi-agent state file without the field, from an older session, means the default, 4.
  - When an agent finishes, fill its slot from the queue: the next piece whose dependencies are met and whose files don't overlap a running agent's. When the project keeps a task list (`.list.json`, see `session-kit:checklist`), that list is the queue, and items waiting on the user never start on their own.
  - The overlap guidance below still applies inside the cap: keep every slot busy while independent work is queued, and when more pieces are ready than there are free slots, start first the ones that unblock the most other work.
  - A cap the user lowers mid-session stops no running agent. Let them finish, and start new ones only once the count is under the new cap.
- Overlap the work so several agents are busy at once:
  - Cut each plan into pieces by file ownership, so the independent pieces run in parallel.
  - Start every piece whose dependencies are met, and order only the pieces that really depend on each other.
  - When a step waits on another, look for the part of it that doesn't wait and start that part now. The split is often engine and UI, server and client, or new files and shared ones.
  - Give each agent its own files, branch, worktree and test ports, and tell every agent which files the others own.
  - When shared files can't be avoided (schemas, migrations, lockfiles, shared config), name one owner for them. The other agents merge `main` and regenerate those files after the owner's work lands.
  - Watch the machine. When several agents share it, tell them to run targeted tests while they work, save full test runs for the end, and check the load before starting one.
  - Don't run a single agent while independent work is queued unless you have a reason, and tell the user what it is. A cap of 1 is reason enough.

Reading files to plan or review is fine.

When `cloud.on` is true in the state file, read `${CLAUDE_SKILL_DIR}/cloud.md` before the first dispatch. It says which tasks go to cloud agents, how to dispatch them, and how their work comes back. It also covers the pushes that cloud mode allows without asking: task branches and draft releases, never `main`.

## Work from the main chat

The user often asks for work in the Claude Duet main chat, and that Claude (the boss) hands it to Claude Code sessions (the workers), sending related work to a session that's already on it first. The session-start hook prints a short note about this in every session, on every start, `/clear`, summary, resume and fork, and names `main-chat.md` in this skill's folder. Read that file before acting on handed-over work. It says how to recognize a hand-over, what still waits for the user's own yes, that the work is done with subagents (even in a single-agent session), and how to report back.

When the user asks to add the boss-and-workers setup to a project, so cloud sessions in it get it too, add the snippet at the end of `main-chat.md` to the project's `CLAUDE.md` as that file says.

## Usage limits

These rules hold in the main session for its whole life, whatever the workflow. They need `mcp__ccd_session_mgmt__get_usage` (the Claude desktop app). Without it, skip them and say once that usage stops are off in this surface.

Check usage when work starts, when each new request from the user arrives, then at least once an hour and before starting each large piece of work (a dispatch, a full test run). In `plan.windows`, read `percentUsed` and `resetsAt` of the `5-hour limit` window and of the `Weekly · all models` window.

**Today's weekly share** (when `weekly` is `"daily"`): the weekly window spans 7 days but touches 8 calendar days when it doesn't reset at local midnight, since the reset day is split in two. Count the days in local time:

- `days` = the number of calendar days the window touches: 8, or 7 when it resets at local midnight.
- `day` = which of those calendar days today is, counting the day of the last reset as day 1.
- Today's share = `weeklyTotal` ÷ `days` × `day`.

Example: a window that resets Saturday 10 PM and a total of 98%. Saturday evening is day 1 (12.25%), Sunday is day 2 (24.5%), and the following Saturday is day 8 (98%).

```bash
r="2026-12-06T06:00:00Z"   # weekly resetsAt; the last reset was 7 days earlier
s=${r%Z}; s=${s%%.*}; t=$(date -j -u -f %Y-%m-%dT%H:%M:%S "$s" +%s 2>/dev/null || date -u -d "$s" +%s)
last=$((t - 7*86400)); d0=$(date -r $last +%Y-%m-%d 2>/dev/null || date -d @$last +%Y-%m-%d)
mid=$(date -j -f "%Y-%m-%d %H:%M:%S" "$d0 00:00:00" +%s 2>/dev/null || date -d "$d0 00:00:00" +%s); [ "$(date -r $last +%H%M 2>/dev/null || date -d @$last +%H%M)" = 0000 ] && days=7 || days=8
day=$(( ( $(date +%s) - mid ) / 86400 + 1 )); echo "days=$days day=$day"
```

**Stops.** Stop when the 5-hour `percentUsed` reaches `fiveHour`, or the weekly `percentUsed` reaches today's share (`"daily"`) or `weeklyTotal` (`"flat"`). To stop:

1. Start nothing new. In multi-agent, tell running agents to commit and send their final report, and merge what's clean.
2. Bring the plan file, and the project's task list if it keeps one (`session-kit:checklist`), up to date and commit finished work.
3. Say it in one line at the keyboard, and in Discord when it's on, with when work resumes. For a daily-share stop, add that the Mac may sleep until someone wakes it (see keep-awake in step 4).
4. Schedule a one-shot `CronCreate` wake-up (`recurring: false`) for when the stop lifts, and say the time in step 3:
   - **Daily weekly share:** 12:01 AM local time the next day (cron `1 0 <day> <month> *`). At midnight the new day's share starts, and the paused work picks up with it.
   - **5-hour stop:** one minute after the 5-hour reset (see the autonomous-mode skill).

   Then clear out the background jobs that only matter while work runs, since a pause makes them useless: delete the heartbeat and any other recurring check-in (`CronDelete`), delete any wake-up for a stop that isn't the one holding the session (a 5-hour wake-up during a daily-share pause, for example), and stop loggers and watchers that only track running work. Keep listeners for the user's messages and servers the user uses. Write in the wake-up's prompt what to restart, and save the paused state in the state file. There's then one job left: the wake-up.

   Keep-awake (when the session registered one, see the autonomous-mode skill) depends on the stop. The wake-up is a scheduled job, and it can't fire while the Mac sleeps.
   - **5-hour stop:** keep it, so the Mac stays awake and the wake-up fires on time. The heartbeat that renewed it is gone, so run `"${CLAUDE_PLUGIN_ROOT}/bin/sk-awake" start <session id>` once as the pause begins. That renews the task for the whole pause, since 5 hours is under its 6-hour limit.
   - **Daily weekly share stop:** the pause lasts until 12:01 AM the next day, so end keep-awake with `"${CLAUDE_PLUGIN_ROOT}/bin/sk-awake" end <session id>` (subagents that are still finishing keep their own tasks until they stop). The Mac may sleep until someone wakes it, and the wake-up can't fire until then. Say so in step 3.

   When it fires, check usage again. If no stop applies, resume the paused work with the new share: first restart the jobs the pause removed (keep-awake with `sk-awake start <session id>` when the session is autonomous: it starts a new session after a daily-share stop, and after a 5-hour stop it only renews the task that is still registered, never a second one; the heartbeat, loggers, the next 5-hour wake-up), then resume the work: a single-agent session continues where it stopped; a multi-agent session resumes the agents it told to stop and starts the queued work, never running more than `agentCap` worker agents at once. Queued work comes from the project's `.list.json` when it has one. If a stop still applies, schedule the next wake-up the same way.

**New tasks during a stop.** While a stop holds, a new task from the user is queued, not started, even when it's small and even in autonomous mode. Asking for the task is not permission to go past the stop.

1. Before starting any new task, check usage. If a stop applies, don't edit files, dispatch agents, run builds or test suites, or commit for it.
2. Add it to the plan file, and to the task list as a queued item when the project keeps one (`detail` such as `starts 12:01 AM Tue`), and put it in the wake-up's prompt. Schedule the wake-up as in step 4 above if none is set.
3. Say in one line that it's queued, when it starts, and that saying "do it now" starts it right away.
4. Start it before the wake-up only when the user says so in plain words for this task, such as "do it now", "don't wait for midnight" or "go past the limit". That lifts the stop for that one task only: everything else stays paused, and the next task is queued again.

Answering a question, or reading files to answer one, isn't a task and doesn't wait.

**Reminders.** When the 5-hour or the weekly `percentUsed` first reaches a percent in `remindAt` (80 and 90 by default), tell the user in one line at the keyboard, and in Discord when it's on, with the window, the percent, its reset time and the stop that applies. Remind once per percent per window: keep `reminded` in `usage`, such as `{ "5h:2026-11-30T03:40Z": [80], "week:2026-12-06": [80, 90] }`, keyed by window and reset, and drop keys for windows that have reset.

## Keep working while a question is open

An `AskUserQuestion` pauses your turn until it's answered or times out. Background agents and background commands keep running meanwhile.

- Before asking, start any work that doesn't depend on the answer in the background.
- If you have a sensible default, don't block on `AskUserQuestion`. Ask in plain text, say which default you're going with, and keep working. The user's reply arrives mid-turn, and you adjust when it does.

## Changing the setup mid-session

- The user asks to switch ("go multi-agent", "switch to single-agent"): update `workflow` in the state file and say the new setup in one line. Don't ask again. A switch to multi-agent keeps a saved `agentCap`, takes a cap the request names, and otherwise writes the default, `4`. It does the same for `agentModels`: it keeps a saved value, takes one the request names, and otherwise writes `"adaptive"`.
- The user asks to change the agent cap ("cap agents at 3", "run up to 6 agents", "no agent cap"): set `agentCap` in the state file and say the new setup in one line. In a single-agent session, save it for a later switch to multi-agent and say so.
- The user asks to turn adaptive agents on or off ("adaptive agents on", "adaptive agents off", "use the same model for agents"): set `agentModels` in the state file (`"adaptive"` or `"inherit"`) and say the new setup in one line. The rule applies from the next Agent call; running agents keep their model. In a single-agent session, save it for a later switch to multi-agent and say so.
- The user asks to turn autonomous mode on or off: if the state file shows it already in that state, say so. Otherwise invoke `session-kit:autonomous-mode`, which updates the state file.
- The user asks to turn cloud agents on or off ("turn cloud agents on", "turn cloud agents off"): set `cloud.on` in the state file and say the new setup in one line. Turning it on writes `{ "on": true, "remote": "unknown" }`, so the next cloud task checks again whether cloud subagents are available.
- The user types `/start` (or `/session-kit:start`): if it comes with a setup ("/start multi-agent", "/start cloud on", "/start cloud off"), apply that. Otherwise ask the questions again, with Agents and Agent model in the second call when the Workflow answer is Multi-agent. Apply only what changed: invoke `session-kit:autonomous-mode` only when the answer differs from what the state file says, since each invocation flips it.

## After a resume, a fork or a summary of the chat

The hook restates the saved setup. Keep working with it: don't ask the questions again, and don't toggle autonomous mode because of the note. If the hook says no setup was saved but the conversation shows one (after a fork, for example), write that setup to this session's state file without asking, `agentCap`, `agentModels` and `cloud` included, with `remote` as the conversation last showed it.

When cloud is on, the hook also prints `Cloud agent rules: <path> (read it before dispatching).` A summary of the chat drops what you read before, so read that file again before the next dispatch. Keep `cloud.remote` as the state file has it: `"unavailable"` means later tasks run locally without a new check.
