# Changelog

## 0.6.0 - 2026-12-14

- Keep-awake now runs per task and in time-boxed Amphetamine sessions, instead of `caffeinate -ims` running for as long as autonomous mode was on. A new helper, `sk-awake`, registers a task when a subagent starts (a SubagentStart hook) or when the main session works in autonomous mode, and unregisters it when the work ends (a new SubagentStop hook, or turning autonomous mode off). While a task is registered, an Amphetamine session of 32 minutes keeps the Mac awake with the display allowed to sleep, and a background watcher renews it every 30 minutes, before it ends. When the last task ends, the session ends. A task older than 6 hours, or from before the last restart, is dropped, so a crashed session can't keep the Mac awake for good.
- On battery below 35%, keep-awake ends, and it starts again once the Mac is on power or the battery is back to 35%.
- While a session runs, `pmset disablesleep` keeps the Mac awake with the lid closed, and Low Power Mode turns on while the lid is closed. Both go back when the session ends, the lid opens (Low Power Mode), the battery cut happens or the watcher stops, even from a signal, and a leftover from a killed run is cleared at the next start. A setting that was already on is never changed. These changes use `sudo -n` with a narrow sudoers rule you install yourself (in the README); without it they are skipped, with one line in the log, and keep-awake still works with the lid open. session-kit never edits sudoers and never uses a password. Amphetamine Enhancer isn't needed.
- Without Amphetamine, `sk-awake` falls back to `caffeinate -ims -t 1920` for each 32-minute window. `sk-awake status` shows the tasks, session, lid, battery, both settings and whether the sudoers rule works, and `sk-awake end --all` stops everything. It only does anything on macOS.
- The autonomous-mode skill no longer starts a background `caffeinate` or saves `keepAwakeTaskId`. It runs `sk-awake start` with the session's id, renews it on every heartbeat, and runs `sk-awake end` when the mode turns off. During a usage pause, the start skill keeps keep-awake through a 5-hour stop, so the Mac stays awake and the wake-up fires on time, and ends it for a daily-share stop, which lasts until the next midnight. The pause line then says the Mac may sleep until it's woken.
- A SessionStart hook runs `sk-awake sweep`, which clears the settings a crashed run left on. All the new hooks return at once, never fail the agent, and log problems to `~/.claude/session-kit/awake/awake.log`.

## 0.5.4 - 2026-12-14

- Every agent's name in the agent list now also says where it runs, "· local" (on this Mac) or "· cloud", for example "Build the Printer tab · Opus high · local". It says "cloud" only when the agent really runs in the cloud, so a cloud task that falls back to this Mac says "local".

## 0.5.3 - 2026-12-12

- The session-kit plugin now lives in its own folder, `plugins/session-kit`, next to `plugins/learn`, so claude.ai can list it. Nothing in how it works changed, and existing installs update normally.

## 0.5.2 - 2026-12-12

- Briefs for Sonnet agents are now written as small specs, with nothing left to guess: what the change is and why, the exact files and changes, the approach, edge cases, tests and check commands, what is out of scope, and the decisions already made, so the agent never has to stop and ask. If a brief can't be that detailed, the coordinator reads more first or gives the task to Opus.
- Moderate work that isn't UI now runs on Sonnet at high, or xhigh when the logic is tricky but well understood (networking, retries and timeouts, reachability, URL schemes, timers with tests). It goes to Opus only when it's truly hard: an unknown cause, work across modules, or new architecture.

## 0.5.1 - 2026-12-11

- Adaptive agents now have floors: Sonnet never runs below medium effort, and Opus never below high. Low is gone, and so is medium for Opus. The floors also hold when the coordinator picks a model itself; a model or effort you name for a task still wins.
- New tiers: UI work runs on Opus at high (xhigh for big or intricate UI), animation and motion work on Opus at high or xhigh, hard work that isn't UI on Opus at high (xhigh for the hardest), moderate work on Sonnet at high, and easy work on Sonnet at medium.
- Every agent's description now ends with its model and effort, such as "Build the Printer tab · Opus high" or "Fix a typo · Sonnet medium", so the agent list shows them. With Same as this session, it ends with "· session model".

## 0.5.0 - 2026-12-11

- A new startup question, **Agent model**, asked only when you pick Multi-agent. **Adaptive** (the default) has the coordinator set the model and effort on each worker agent by task: Opus for anything involving UI (screens, layout, visual design, icons, UI text, rendering checks) and for hard work, Sonnet for easy and moderate fixes. Effort follows the difficulty: medium for small UI tweaks and high for other UI work, high for hard work, high for moderate work, low or medium for easy fixes. **Same as this session** keeps the old behavior, where every worker agent runs on the session's model and effort.
- The choice is saved as `agentModels` (`adaptive` or `inherit`) in the session's state file. A multi-agent state file without the field, from an older session, reads as `inherit`, so nothing changes for sessions you already have. A model you name for a task always wins.
- Switch it mid-session with "adaptive agents on" or "adaptive agents off". A first message such as "adaptive agents" or "same model agents" answers the question, an unanswered question picks Adaptive, and work handed over from the main chat uses Adaptive too.
- The setup restated after a summary of the chat, a resume or a fork now includes `Agent model: adaptive` or `Agent model: same as session` for multi-agent sessions.

## 0.4.0 - 2026-12-10

- The checklist pane is now part of session-kit, and the separate checklist-pane plugin is gone from the marketplace. Updating session-kit brings the pane, its weekly usage calendar, its command and the `checklist_update` tool, which is now `mcp__session-kit__checklist_update`. If you installed checklist-pane on its own, uninstall it after you update (`/plugin uninstall checklist-pane@session-kit`), or you get two panes and two tools. The pane needs Claude Code 2.1.334 or later; on an older version, the rest of session-kit works as before.
- `/checklist-pane` opens the pane, or prints the list as text where no pane can be shown. `/checklist` stays the checklist skill's command. In the desktop app, the pane opens by itself when a session starts in a project that has a `.list.json`.
- A pane beside the chat shows `.list.json` as one table, split into in progress, queued, waiting on you and done, with each item's description, where it runs or what it waits for, and a progress bar. It redraws within a few seconds of a change to the file and fits its columns to the pane's width.
- When the file has a `usage` block, a calendar of the usage week sits under the table.
- A `checklist_update` tool changes the list without hand-editing the JSON: it sets, adds and removes items, sets summary values and updates the usage block. It records `doneAt` when it marks an item done and keeps the `archive`, so session-kit's renderer files each done item under the right day.
- Each open item can have an ETA, shown beside its progress with the time left (`10:45 AM`, `in 40 min`), which stays current while the pane is open. Once the time has passed, it reads `late`. `checklist_update` takes `eta` as an ISO time, a duration from now such as `1h30m`, or a short text, and clears it when the item is done.
- The checklist skill names session-kit's pane as the source of the `checklist_update` tool, and documents an optional `description` for each item, which the pane shows and `.list.md` leaves out.
- Every open item on the task list gets an ETA: a time for one in progress or queued, or a text such as "2 h after your OK" for one waiting on you. It's an optional `eta` in `.list.json`, so older files still work. `.list.md` shows it in a last column, and "checklist me" and the Discord posts include it. The checklist skill says how Claude estimates it, rounds it, and moves one that has passed.

## learn 0.1.0 - 2026-12-10

The first release of learn, a plugin of its own in the session-kit marketplace. Install it with `/plugin install learn@session-kit`.

- `learn-visual` draws one numbered diagram of the topic under discussion and walks through it part by part, then names the spots people usually get wrong and asks a question that uses the diagram.
- `learn-quiz` asks a short multiple-choice quiz, 5 to 8 questions by default, one at a time, and explains each answer before the next question. It ends with the score and what to review.

## 0.3.4 - 2026-12-07

- Boss and workers: every session now starts knowing that the Claude Duet main chat may hand it work. The session-start hook prints a short note on every start, `/clear`, summary, resume and fork, and the full rules are in `skills/start/main-chat.md`. Handed-over work is treated as your request relayed by a colleague, done with subagents (even in a single-agent session), never held up by `AskUserQuestion`, and reported back to the sending session, in Discord and as the session's last message. Steps that need your own yes still wait for your own word. A new session whose first message is a hand-over skips the start questions and runs multi-agent, with autonomous mode on for that task.
- Subagents are told to report handed-over work to the agent that started them, not to the main chat.
- In a cloud session with no rules file, the session-start hook says the rules file lives on your own computer instead of suggesting you create one. `/session-kit:start` can add a boss-and-workers block to a project's `CLAUDE.md`, so cloud sessions in that project get it even without the plugin.
- The brainstorm skill's go-ahead question has a third answer, **Read it first**, for when you want time with the spec before deciding. The spec stays waiting for your go, the task list marks it as waiting on you ("reading the spec"), and no wake-up or heartbeat starts it.

## 0.3.3 - 2026-12-01

- A task you give while a usage stop holds is queued for when the stop lifts, such as 12:01 AM for the daily weekly share, instead of being started, autonomous mode included. Saying "do it now" (or "don't wait for midnight") starts that one task anyway. Claude now checks usage whenever a new request arrives.
- New skill, `/session-kit:checklist`, keeps the session's task queue and status checklist in `.list.json` at the top of the project and renders it to `.list.md`: a summary line and one aligned table in a `diff` code block, colored by status. Every open item is queued or waiting on you. Queued items start on their own, in order and within the agent cap, including after a usage-limit wake-up; items waiting on you never start by themselves, even in autonomous mode. "checklist me" or "status" gets the checklist with a percent and a bar for each item in progress, "add X to the list" adds an item, and an item you say is already done is checked against git, the code or the releases first. Both files stay out of git. The renderer needs Node.
- With Discord on, each item checked off on the task list posts one line and the full checklist.
- Task list rows fit on one line: a task name is at most 32 characters and its detail at most 40, and the renderer cuts anything longer. An item waiting on you says what it needs from you, such as "needs your OK to push" or "needs your answer: SQLite or Postgres?", instead of "your go".
- Done items stay on the task list. They sit in the table on the day they finish, then move to an Archive section below it, grouped by day, newest first. The renderer moves them the first time it runs on a new day and saves the move in `.list.json` (`archive`), and each done item records when it finished (`doneAt`). The rule that folded old done items into one line is gone.
- The session-start hook names a `.list.json` (or a lone `.list.md`) in the session's folder, so new sessions, resumes and summaries of the chat pick up the queue.
- Discord posts stream in: questions, their reminders, permission prompts and check-ins go out as they happen instead of waiting until you've been away 5 minutes. Every post is silent, so it shows up without a notification, and none @mentions you. A post you asked to be pinged about (`send --ping`) is the one that still notifies. `holdWhileAtComputer` in `config.json` brings back the wait.
- `/session-kit:handover` builds its checklist from the task list and updates the list with what its fact check finds. The start and autonomous-mode skills take queued work from the task list after a wake-up, on the heartbeat and when an agent slot frees.

## 0.3.2 - 2026-11-30

- A new start question, Agents, asked in multi-agent sessions, sets how many worker agents may run at once: 4 by default, or 2, 6, no cap or a number you type. Claude never runs more than that, starts the next queued task when one finishes, and keeps to it when autonomous mode resumes stopped agents. A first message such as "cap 3" answers it, `/start` changes it, and the restored setup after a summary or resume shows it, such as `Agents: 4 at once`.
- New skill, `/session-kit:handover`, writes a long task log for the next agent or session. It starts with the status checklist, then explains each open task in full: why it exists, where the code is, what to build, how to run it, traps, when it's done and who decides. It also covers orientation, decisions waiting on you and a start-of-shift checklist. It checks what the plan says against git and the code before writing, and keeps the file out of git.
- `sk-discord send --ping` @mentions you again, so a post you asked to be pinged about notifies you even when the server isn't set to All Messages. Claude adds it only when you ask to be pinged or @mentioned; every other post still mentions no one. A ping post that waits in the queue, offline or held while you're at the computer, keeps its mention.

## 0.3.1 - 2026-11-29

The first published build of 0.3.0: its release build stopped on helper tests that tried to update to 0.3.0 itself. Everything listed under 0.3.0 below ships in this release.

- The helper's update tests now update to a far-future version, so a release never stops on its own version number.

## 0.3.0 - 2026-11-29

- A fourth start question, Usage, sets how far into the usage limits a session may work. The default stops at 98% of the 5-hour window and at a daily share of 98% of the weekly limit: 98% ÷ the calendar days the weekly window touches (8, since the reset day is split in two) × which day it is. Claude reminds you at 80% and 90% of either window, at the keyboard and in Discord. A stop finishes what's running, saves the plan, and schedules a wake-up for when it lifts: 12:01 AM for a daily share, when the new day's share resumes the paused work, or a minute after the 5-hour reset. While paused, only that wake-up and keep-awake stay: the heartbeat, other wake-ups and loggers are removed, and the wake-up restarts them before resuming. Discord, when offered, moves to a second question dialog. Needs the desktop app.
- In the desktop app, autonomous mode now wakes the session one minute after the 5-hour usage limit resets. Claude reads the reset time when work starts and every hour, keeps one wake-up scheduled for it, and moves it when the reset time moves. When it fires, a single-agent session picks up the interrupted work, and a multi-agent session resumes its stopped agents and background services. Outside the desktop app, the heartbeat resumes work as before.
- An optional ignore list, `~/.claude/session-kit/ignore`. At each session start, its gitignore patterns are added to git's global ignore file, so files like `.agentcontext` and `.task/` stay out of every repo. Claude is also told about any that the current repo tracks or doesn't ignore.
- In the desktop app, autonomous mode no longer leaves a session waiting on a next-step question or a New session / Do it here card. A new PreToolUse hook denies those prompts while it's on, and Claude takes the step itself, or names it in the recap when the step needs you.
- Discord on battery power: the helper drops its live connection and checks for new messages every 5 minutes (`batteryPollMinutes` in `config.json` changes that), then reconnects and catches up on AC power. Posts don't wait for those checks, and `sk-discord status` says when it's on battery.
- Discord questions and permission prompts wait while you're at the computer and go out the first time you've been away 5 minutes (`awayMinutes` in `config.json`) instead of after 2 minutes, and a check-in that comes due while you're there is skipped. Posts from sessions go out at once, even while you're at the computer. Set `holdWhileAtComputer` in `config.json` to hold them too: one made while you're there is then dropped if you keep using the computer.
- The Discord bot never @mentions you, so set the server to All Messages to be notified. `sk-discord send --ping` is still accepted but does nothing.
- Renaming a session after it has ended, in the desktop app's sidebar or with `/rename` after resuming it somewhere else, now renames its Discord channel too, and a channel can be renamed twice in any 10 minutes instead of once every 5.
- Sessions keep listening on Discord while the helper restarts, such as after an update: a session waits up to 3 minutes for the helper to come back before it tells you the helper is down.
- What you type in a session's Discord channel while the helper restarts now reaches the session once the helper is back, instead of being lost. Messages more than 15 minutes old are skipped.
- When you ask a session to ping you about something, such as "let me know when the tests pass", it now posts in its Discord channel when that happens, as well as telling you at the keyboard.
- The release build falls back to an Intel Mac runner when no Apple silicon runner is free.
- Multi-agent sessions now run independent pieces of work in parallel by default. Claude splits each plan by file ownership, keeps several worker agents busy at once, and starts every piece whose dependencies are met, instead of using as few agents as the work needs.
- Cloud agents: a startup question that sends worker tasks that don't need your computer to cloud subagents, once Claude Code offers them. Until then they run locally.

## 0.2.0 - 2026-11-05

Discord companion: every interactive session can get its own channel in a private Discord server of yours. macOS only.

### Discord helper

- `sk-discord`, a background helper compiled with Bun into one binary for Apple silicon and Intel Macs and started at login by a LaunchAgent. It holds the bot's connection to Discord, keeps the session list and the posts made while offline, and reads the bot token from the macOS Keychain.
- A channel per interactive session, in a Desktop, VS Code or CLI category, named after the session with a `-desktop`, `-vs` or `-cli` suffix and renamed once the session has a name. The channel appears at the session's first prompt or post, so sessions that never start a chat get none, and a chat that's cleared or moved to the background keeps its channel. A channel moves to Archive after 7 days without messages and is deleted after 30.
- `sk-discord send` posts from a session. Permission prompts, input dialogs and questions nobody answers at the keyboard post with an @mention.
- What you type in a session's channel reaches that session: at once while it listens, at the end of its turn while it's busy, by waking it when it's a closed terminal session, and when it's opened again for a closed desktop or VS Code session. `stop`, `pause`, `resume` and `status` work as commands.
- A question left unanswered at the keyboard for 2 minutes goes to Discord, with a reminder at 30 minutes, the defaults taken at an hour, and hourly check-ins after that. Typing at the keyboard, or pressing Esc on the question, keeps it off Discord.

### Skills

- `discord`: `/discord on`, `off`, `status` and `update`, a guided setup that runs one step at a time, and the rules sessions follow to listen and post. You paste the bot token only into `sk-discord setup token` in your own terminal, or pipe it in with `pbpaste` when pasting at the hidden prompt doesn't work.
- `start`: offers the Discord setup once, in the first session after installing session-kit, as a third startup question.

### Hooks

- SessionStart also runs `hooks/discord.sh`, which registers the session with the helper, prints its listener command, and updates the helper when its version differs from the plugin's.
- SessionEnd, Notification (permission prompts and input dialogs), PreToolUse and PostToolUse for AskUserQuestion, UserPromptSubmit, and Stop hooks pass their events to the helper. Without the helper installed, they print nothing.

### Releases

- A release workflow builds and ad hoc signs the helper for each `v*` tag that matches the plugin's version, and publishes `sk-discord-darwin-arm64`, `sk-discord-darwin-x64` and `checksums.txt`. CI also runs the helper's tests on macOS and Linux.

## 0.1.0 - 2026-11-04

First release.

### Skills

- `start`: asks whether the session runs single-agent or multi-agent and whether it runs autonomously, saves the answers, and creates your rules file from a template when you ask.
- `autonomous-mode`: turns autonomous mode on or off for the session, or on for one task. While it's on, Claude decides instead of asking and lists the decisions it made.
- `brainstorm`: plans a task with you in rounds of questions, writes a spec to `.task/<name>.md`, and builds it only after you say go.
- `create-context`: writes a `.agentcontext` brief for the current project and keeps it out of git.
- `update-context`: records in `.agentcontext` what the session finished and what's left, and prunes stale lines.
- `load-context`: reads every `.agentcontext` in the current folder and its parents, plus the README each one points to, and names the task specs that aren't done.

### Hooks

- SessionStart: asks for the start skill in a new session, restates the saved setup after a resume, a fork or a summary of the chat, loads `~/.claude/session-kit/rules.md`, and deletes state files older than 30 days.
- SubagentStart: gives every subagent your rules file and tells it not to run the start skill.
