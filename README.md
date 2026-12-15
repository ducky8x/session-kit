<p align="center"><img src="plugins/session-kit/assets/icon.svg" width="128" alt="session-kit icon"></p>

# session-kit

session-kit is a Claude Code plugin that sets up every session the same way. When a session starts, it asks whether one agent should do the work or coordinate worker agents (and how many may run at once), whether the session should run autonomously, whether worker agents pick their model and effort by task, and whether worker agents can run in the cloud. It also loads your standing rules into every session and subagent, and keeps a short per-project brief that new sessions read first. For a bigger task, it can work out a detailed spec with you and build it once you say go.

## Install

From GitHub, run these in a Claude Code session:

```text
/plugin marketplace add ducky8x/session-kit
/plugin install session-kit@session-kit
```

The install command opens the plugin's details in the `/plugin` panel, where you choose a scope and install. From your shell, `claude plugin marketplace add ducky8x/session-kit` and then `claude plugin install session-kit@session-kit` do the same.

From a local clone, add the clone's folder as the marketplace. Run this from the folder that holds the clone, or give an absolute path. A relative path has to start with `./` or `../`, because Claude Code reads a bare `name/name` as a GitHub repository:

```text
/plugin marketplace add ./session-kit
/plugin install session-kit@session-kit
```

A marketplace added from a local folder reads the plugin's files in place, so edits in the clone apply at the next session start or after `/reload-plugins`.

session-kit also shows the task list in a pane beside the chat; see [Checklist pane](#checklist-pane). If you installed the separate checklist-pane plugin before 0.4.0, [uninstall it](#if-you-installed-checklist-pane-on-its-own) after you update.

The setup questions come from a SessionStart hook, so after you install they first appear in your next new session or after `/clear`.

To try the plugin for one session without installing it, start Claude Code with `--plugin-dir` pointing at the plugin's folder inside the clone:

```bash
claude --plugin-dir ./session-kit/plugins/session-kit
```

## What happens when a session starts

1. The SessionStart hook gives Claude the session id, the path of the session's state file, a short note on [work from the main chat](#work-from-the-main-chat-boss-and-workers) and your rules file, and asks it to run `/session-kit:start` before anything else.
2. The start skill asks four questions in one dialog. A second dialog follows for Agents and Agent model in a multi-agent session and for Discord when it's offered:
   - **Workflow**: Single-agent (one agent does all the work) or Multi-agent (this agent plans, hands tasks to worker agents, reviews their results, and handles the repo and git).
   - **Autonomous**: No (Claude asks when a decision is yours) or Yes (Claude decides, notes each assumption, and keeps going).
   - **Cloud**: No (worker agents run on your computer) or Yes (in a multi-agent session, worker tasks that don't need your computer run as cloud subagents once Claude Code offers them, and on your computer until then). See [Cloud agents](#cloud-agents).
   - **Usage**: how far into the usage limits the session may work. The default stops at 98% of the 5-hour window and at today's share of 98% of the weekly limit (98% ÷ 8 calendar days × which day it is, counted from the weekly reset), so a week's usage is spread over its days. You're reminded at 80% and 90%. A task you give while a stop holds is queued for when it lifts (12:01 AM for the daily share) unless you say "do it now". Other choices: 98% of the whole week, no stop, or numbers you type. Needs the desktop app.
   - **Agents**, asked only when you pick Multi-agent: how many worker agents may run at once. Choices: 4 (the default), 2, 6, no cap, or a number you type. When an agent finishes, the next queued task takes its slot.
   - **Agent model**, asked only when you pick Multi-agent: how worker agents pick their model and effort. **Adaptive** (the default) sets them on each agent by task: Opus for UI work, animation and motion work, and hard work (cross-module joins, merges with conflicts, new architecture, debugging unknown failures), Sonnet for easy and moderate fixes. Effort is high for UI, animation and hard work (xhigh for big or intricate UI, animation and the hardest work), high for moderate work (xhigh when the logic is tricky but well understood, such as networking, retries and timers) and medium for easy fixes. Briefs for Sonnet agents are written as full small specs, with the files, approach, edge cases, tests and decisions spelled out. Sonnet never runs below medium and Opus never below high, whether adaptive or the coordinator picks. Every agent's name in the agent list ends with its model, effort and where it runs, such as "Build the Printer tab · Opus high · local" or "Fix a typo · Sonnet medium · cloud" ("· session model · local" for Same as this session). **Same as this session** runs every worker agent on the session's model and effort. A model you name for a task always wins. A resumed agent keeps its model, so a follow-up that needs a different one starts a new agent.
   - **Discord**, asked on macOS until you set Discord up or turn it down: Yes (Claude walks you through setting up a private Discord server with a channel for each session) or No (you can turn it on later with `/discord on`). See [Discord](#discord).

   It skips what your first message already answers, and it doesn't ask in subagents or in print mode (`claude -p`). If you set `askUserQuestionTimeout` and nobody answers in time, it picks single-agent, autonomous mode on, cloud agents off and the default usage stop, and it asks about Discord again in the next session. An unanswered Agents question picks 4, and an unanswered Agent model question picks Adaptive.
3. It saves the answers in the session's state file and prints one line, such as `Workflow: multi-agent · Agents: 4 at once · Agent model: adaptive · Autonomous: ON · Cloud agents: ON`.
4. If a `.agentcontext` file exists in the current folder or a parent folder, it runs `/session-kit:load-context`. Then it starts on your request.

After a summary of the chat (compaction), a resume or a fork, the hook restates the saved setup instead of asking again. To change the setup mid-session, run `/session-kit:start` or say something like "switch to single-agent", "adaptive agents on" or "adaptive agents off".

## Skills

| Command | What it does |
| :- | :- |
| `/session-kit:start` | Sets the session's workflow, how many worker agents run at once, their model and effort, autonomous mode and [cloud agents](#cloud-agents). Runs by itself at session start; run it again to change the setup. It also creates your rules file from the template when you ask. |
| `/session-kit:autonomous-mode` | Turns autonomous mode on or off. Followed by a task, it turns it on for that task only. While it's on, Claude decides instead of asking, still stops for irreversible steps, lists the decisions it made, and keeps a Mac awake while work runs (see [Keep-awake](#keep-awake)). In the desktop app, Claude schedules a wake-up for one minute after the 5-hour usage limit resets, so stopped work and agents pick up again then. Also in the desktop app, Claude doesn't end a turn on a next-step question or a new-session offer (a hook enforces this). It takes the step itself, or names it in the recap when the step needs you. |
| `/session-kit:load-context` | Reads every `.agentcontext` file in the current folder and its parents, plus the README each one points to. |
| `/session-kit:create-context` | Writes a `.agentcontext` brief for the current project and keeps it out of git. |
| `/session-kit:update-context` | Updates `.agentcontext` with what the session finished and what's left, and prunes stale lines. |
| `/session-kit:handover` | Writes a long handover task log: a done / in progress / not started checklist, then a detailed section per open task, so a new agent or session can carry on without this one's memory. |
| `/session-kit:checklist` | Keeps the project's task queue and status checklist in `.list.json`, rendered to `.list.md` for reading. Queued items start on their own, in order and within the agent cap; items waiting on you never do. Ask "checklist me" for status, or "add X to the list". See [Task list](#task-list); the [checklist pane](#checklist-pane) shows the list beside the chat. |
| `/session-kit:brainstorm` | Plans a task with you before building it. Claude researches the project, asks rounds of questions, writes a spec to `.task/<name>.md`, and starts building only when you say go. |
| `/session-kit:discord` | Connects your sessions to Discord (macOS only). `on` sets it up or turns it back on, `off` turns it off, `status` says what's wrong if it isn't working, and `update` reinstalls the helper. See [Discord](#discord). |

Claude also runs these skills on its own when a request matches, such as "go autonomous" or "catch me up".

Each skill also answers to its bare name, such as `/start`, as long as no other skill or command uses that name. Claude Code has no built-in `/start`. If you have a personal skill with the same name, the bare name runs yours, and the `/session-kit:` name runs the plugin's. The superpowers plugin's skill is named `brainstorming`, so bare `/brainstorm` doesn't collide with it.

## Task specs

Ask Claude to brainstorm, plan or spec out a task ("let's brainstorm the export feature", or `/session-kit:brainstorm` followed by the task), and it writes a spec before building anything. Each task gets one file, `.task/<name>.md`, in the current folder. Inside a git repo, the skill adds `.task/` to the clone's private exclude file unless git already ignores it, so specs stay out of your commits.

1. Claude reads the code, the docs and `.agentcontext` first, so it doesn't ask what the project already answers.
2. It splits the task into parts and drafts the spec.
3. It asks rounds of questions, up to four at a time, each with a default, until every part is covered in the same detail: what it does, inputs and outputs, edge cases, how it's built and how it's verified.
4. It asks whether you want to read the full spec or a short summary in chat, then asks for a go-ahead or what to change.
5. On your go, it works through the spec's plan, ticks off each step, and notes in the spec anything it had to do differently.

The questions and the go-ahead run even when autonomous mode is on. Autonomous mode applies to the work after the go. If a round of questions goes unanswered, Claude takes the defaults, marks them as unanswered in the spec's Decisions log, and finishes the spec, but it still waits for your go before building anything.

Each spec has a status (drafting, awaiting go-ahead, approved, in progress, done). When `/session-kit:load-context` briefs you on a project, it names the specs that aren't done yet.

## Task list

Ask Claude to set up a task list ("set up a task list", "make a progress file"), and it keeps the session's queue and status checklist in two files at the top of the project:

- `.list.json` holds the list: every item with its status, number, title, details, progress and ETA, plus a short summary (main's commit, the last full test run, what's running, the agent cap, the next wake-up). Claude updates it after every change. The [checklist pane](#checklist-pane) shows the same file beside the chat.
- `.list.md` is the list rendered for reading: a summary line, then one aligned table inside a `diff` code block, where diff highlighting colors each row: in progress orange, queued blue, waiting on you red, done green. The last column is each open item's ETA: a time, or for an item waiting on you, how long it takes after your answer, such as `2 h after your OK`. Done items stay in the table for the day they finish. After that they move to an Archive section below it, listed by day, so they stay on the checklist without crowding it. The skill's renderer, `plugins/session-kit/skills/checklist/render-list.mjs`, writes it from the JSON and needs Node.

Both files are kept out of git through the clone's private exclude file, the same way task specs are.

Every open item is either queued or waiting on you. Claude starts queued items on its own, in order, as agent slots free up, including after a usage-limit wake-up. Items waiting on you (your OK, your answer, or you at the keyboard for brainstorm questions) never start by themselves, autonomous mode included. Each one says what it needs from you in a few words, such as "needs your OK to push" or "needs your answer: SQLite or Postgres?", and every row fits on one line: a task name over 32 characters or a detail over 40 is cut short.

- "add X to the list" adds an item, decides whether it's queued or waits on you, and confirms in one line.
- "checklist me", "status" or "what's queued" gets the checklist: done, in progress with a percent and a bar, and not started, split into queued and waiting on you. Every open item has its ETA.
- "this is fixed already" makes Claude check git, the code or the releases before it checks the item off.
- With [Discord](#discord) on, each item checked off posts one line and the full checklist, silently, like every other post.

When a session starts in a folder with a `.list.json`, the session-start hook tells Claude, so the queue carries over to new sessions, resumes and summaries of the chat. `/session-kit:handover` builds its checklist from the same list.

## Work from the main chat (boss and workers)

You can ask for work in the Claude Duet main chat instead of typing into a Claude Code session. That Claude is the boss: it hands the work to a Claude Code session (a worker), and gives related work to a session that's already on it before starting a new one. Each worker does its task with its own subagents and reports back.

Every session loads this. The session-start hook prints a short note about it on every start, `/clear`, summary of the chat, resume and fork, and points to the full rules in `plugins/session-kit/skills/start/main-chat.md`. A worker that gets handed-over work:

- treats it as your request relayed by a colleague. Steps that need your own yes, such as pushing to `main`, deleting things, releases, spending money or messaging other people, still wait for your own word, at the keyboard, in Discord or quoted from your own message;
- does it with subagents, even in a single-agent session, unless it's a one-step job;
- doesn't stop on `AskUserQuestion`, since nobody's at the keyboard. It decides, notes the decision, and puts what truly needs you in its report;
- reports back when the task is done, blocked or needs you: to the session that sent it when it can message sessions, in Discord when that's on, and as its last message. The first line says what happened, then what changed, how it was checked, what's left and the decisions it made;
- keeps its session title naming the project and task, so the boss can see what it's on.

When a new session's first message is a hand-over, the start questions are skipped: it runs multi-agent with 4 agents, adaptive agent models, cloud agents off, the default usage stop, and autonomous mode on for that task, unless the message says otherwise. Discord isn't offered in that session.

### Cloud sessions

A plugin installed with `/plugin` on your computer, and your rules file in `~/.claude/session-kit/`, aren't in cloud sessions. Plugins synced to your Claude account do reach them, and their SessionStart hooks run there, so session-kit's note loads in a cloud session only when the plugin comes that way. When it does run in a cloud session without a rules file, the hook says the rules file isn't there instead of suggesting you create one.

To make sure cloud sessions in a project get the boss-and-workers rules either way, ask Claude to "add the boss-and-workers setup to this repo". It adds a short block to the project's `CLAUDE.md`, which every session reads, cloud ones included.

## Checklist pane

session-kit shows the task list's `.list.json` in a pane beside the chat and redraws it within a few seconds of any change to the file. The pane comes with the plugin; there's nothing else to install.

- **The pane**: one table, split into in progress, queued, waiting on you and done, with each item's description, where it runs or what it waits for, a progress bar, and its ETA with the time left. An ETA that has passed reads `late`. Done is folded until you open it. When the file has a `usage` block, a calendar of the usage week sits under the table.
- **`/checklist-pane`** opens the pane. `/checklist` stays the checklist skill's command.
- **A `checklist_update` tool** (`mcp__session-kit__checklist_update`) that Claude uses to change the list instead of editing the JSON by hand. It writes the same file the checklist skill reads: it keeps the `archive`, and it records `doneAt` when it marks an item done. Claude still regenerates `.list.md` after it.

The pane is made for the desktop app. There it opens by itself when a session starts in a project that has a `.list.json`. In a terminal, `/checklist-pane` opens it when the window is wide enough and prints the list as text otherwise. The pane doesn't show the archive: done items from earlier days are listed only in `.list.md`.

The pane needs Claude Code 2.1.334 or later. On an older version, the pane, `/checklist-pane` and the tool don't load, and the rest of session-kit works as before. The file format and the tool's operations are in [plugins/session-kit/hooks/pane/README.md](plugins/session-kit/hooks/pane/README.md).

### If you installed checklist-pane on its own

Before 0.4.0 the pane was a separate plugin, checklist-pane, in this marketplace. Update session-kit to 0.4.0 or later, then uninstall checklist-pane so you don't get two panes and two update tools:

```text
/plugin uninstall checklist-pane@session-kit
```

From your shell, `claude plugin uninstall checklist-pane@session-kit` does the same. In the desktop app, click + next to the prompt box, then Plugins, and remove checklist-pane. If you loaded it from a clone with `--plugin-dir` or `CLAUDE_CODE_PLUGIN_DIRS`, remove that path too: the clone no longer has a `plugins/checklist-pane` folder.

## Learn plugin

learn is a plugin in the same marketplace with two study skills. Each works on what the chat has been about, a file you attached, or a topic you name. Install it on its own with `/plugin install learn@session-kit`, or from your shell with `claude plugin install learn@session-kit`.

- **`/learn:learn-visual`** draws one numbered diagram of the topic and walks you through it part by part.
- **`/learn:learn-quiz`** asks a short multiple-choice quiz one question at a time and explains each answer.

"show me" and "quiz me" work too. More in [plugins/learn/README.md](plugins/learn/README.md).

## Cloud agents

The **Cloud** startup question decides whether worker agents can run in the cloud. It only matters in a multi-agent session: a single-agent session saves the answer but sends nothing to the cloud.

With Cloud on, every worker task that doesn't need your computer goes to a cloud subagent, however long it is. Each dispatch line says where the task went, such as "Dispatched fix/parser-crash (cloud)". A task stays on your computer when it:

1. runs macOS-only tools, such as `xcodebuild`, `codesign`, `osascript` or `defaults`;
2. builds, launches or tests a macOS or iOS app, or uses the iOS Simulator;
3. reads or writes anything outside the repo, such as `~/.claude` or `~/Downloads`, or your real data, settings or apps;
4. can't be pushed, because the repo has no GitHub remote or you said not to push it;
5. needs the screen, a browser pane, computer use, hardware, or a local server you're watching;
6. needs secrets kept on your computer, such as the Keychain or a `.env` file that isn't in git;
7. runs one command longer than about 9 minutes that can't save checkpoints and resume;
8. would produce a single output file over 2 GB, the GitHub release asset limit.

If Claude isn't sure, the task stays local.

Claude Code doesn't document cloud subagents yet, and until it offers them, a task sent to the cloud runs on your computer. So the first cloud task in each session checks where it ran. If it ran locally, Claude says so once, merges its work as usual, and runs every later task in that session locally. The same happens if a cloud task can't push to the repo. From then on, the setup restated after a summary of the chat or a resume shows `Cloud agents: ON (running locally: not available)`. The next session checks again.

Turning Cloud on lets Claude push to your GitHub repo without asking, in two cases:

- **Task branches.** Each cloud task gets its own branch, made from your local `main`. Claude pushes the branch before dispatching the task, the cloud agent pushes its commits to it, and Claude deletes it from GitHub after the merge. If your `main` has commits you haven't pushed, they go up on the task branch.
- **Draft releases for files over 50 MB.** A cloud task commits smaller files and uploads bigger ones to a draft GitHub release. Claude downloads them, checks their SHA-256 hashes, and deletes the release once they match.

Cloud mode never pushes `main`, and every other push still waits for your OK.

A cloud machine runs one command for at most 10 minutes, and it pauses after a few minutes without activity. So a command expected to run longer than about 9 minutes goes to the cloud only if it can save checkpoints and resume. The cloud agent then runs it in 9-minute chunks, each starting from the last checkpoint, and commits small outputs such as metrics and logs after each chunk.

To switch mid-session, say "turn cloud agents on" or "turn cloud agents off", or run `/session-kit:start cloud on` or `/session-kit:start cloud off`.

## Discord

session-kit can give every interactive session its own channel in a private Discord server of yours. A small helper, `sk-discord`, runs in the background and keeps one bot in that server.

- Each channel is named after its session, with a suffix for where the session runs: `-desktop` (the Claude desktop app), `-vs` (VS Code) or `-cli` (the terminal).
- Renaming a session renames its channel within a minute, even after the session has ended. Discord allows two renames per channel in any 10 minutes, so a third one waits.
- A session's channel appears with its first prompt or post, so a session you never use gets none. One chat keeps one channel: after `/clear`, or when you move a chat to the background, the channel goes with it.
- A session posts in its channel when work finishes, fails or needs you, and when something you asked to be told about happens, such as "let me know when the tests pass". What you type in the channel reaches that session; `stop`, `pause`, `resume` and `status` work as commands.
- A channel with no messages for 7 days moves to an Archive category. After 30 days without messages it's deleted.

The helper runs only on macOS.

To turn it on, answer Yes when your first session after installing session-kit asks "Set up Discord now?", or run `/discord on` later. Claude takes you through the setup one step at a time: it installs the helper from this repository's GitHub releases, and you create the server and the bot. You paste the bot token only into `sk-discord setup token` in your own terminal, never into the chat. Claude never sees it, and the helper keeps it in the macOS Keychain.

Every post goes out as it happens: session updates, questions and their reminders, permission prompts and hourly check-ins, whether or not you're at the computer. Posts are silent (Discord's `@silent`), so they show up in the channel without a push or desktop notification, and the bot never @mentions you. The one exception is a post you asked to be pinged about ("ping me when the tests pass"): it @mentions you and notifies you. Keep the server to yourself: anyone else in it can read every post.

To hold posts while you're at the computer instead, set `"holdWhileAtComputer": true` in `~/.claude/session-kit/discord/config.json`, then run `/discord on`. A post then goes out once you've gone 5 minutes without touching the keyboard or mouse (`awayMinutes`, at least 1), and one made while you're at the computer is dropped if you keep using it. A question or permission prompt still goes out the first time you're away, unless you answered it at the keyboard first, and a check-in that comes due while you're there is skipped. Posts for a session whose channel you wrote in during the last 30 minutes still go out at once.

On battery power the helper keeps no live connection to Discord. It checks for new messages every 5 minutes instead, so what you type in a channel can take up to 5 minutes to reach the session; posts from sessions don't wait for these checks. When the Mac is back on AC power, it reconnects and picks up anything sent since the last check. To check more or less often, set `batteryPollMinutes` in `~/.claude/session-kit/discord/config.json` (at least 1), then run `/discord on`.

When the helper restarts or reconnects to Discord, after an update for example, what you typed in the meantime still reaches the session. Messages more than 15 minutes old are skipped, since the session has likely moved on.

`/discord status` shows whether the helper is connected and what to fix if it isn't. `/discord off` stops new channels and posts but keeps the setup, so `/discord on` turns it back on. After a plugin update, the session-start hook updates the helper to the plugin's version by itself.

The helper is `~/.claude/session-kit/bin/sk-discord`. Its settings, session list and log are in `~/.claude/session-kit/discord/`, and a LaunchAgent, `~/Library/LaunchAgents/io.github.ducky8x.session-kit.discord.plist`, starts it at login.

## Keep-awake

On a Mac, session-kit keeps the computer awake only while agents are working. It never runs around the clock.

- A hook registers each subagent as a task when it starts and unregisters it when it stops. Autonomous mode registers the main session's own work the same way.
- While a task is registered, an [Amphetamine](https://apps.apple.com/app/amphetamine/id937984704) session of 32 minutes keeps the Mac awake. A small background watcher renews it every 30 minutes, before it ends, so work isn't cut off. The display may still sleep.
- When the last task ends, the Amphetamine session ends. A task nobody ended, because its session crashed, is dropped after 6 hours, or at the next restart of the Mac.
- On battery below 35%, keep-awake ends. It starts again once the Mac is on power or the battery is back to 35%.
- While a session runs, the closed-lid keep-awake setting (`pmset disablesleep`) stops a closed lid from putting the Mac to sleep. With the lid closed, Low Power Mode also turns on, to spare the battery. Low Power Mode goes back when the lid opens. Both go back when the session ends, when the battery cut happens, and when the watcher stops, even from a signal. If a run was killed outright (a crash, a power loss), the next task, session start or `sk-awake sweep` puts them back. A setting that was already on is left alone.
- Without Amphetamine, it runs `caffeinate -ims -t 1920` for each 32-minute window instead. The first time, macOS asks whether to let it control Amphetamine. If you say no, it uses `caffeinate`.

The closed-lid and Low Power Mode changes need root. They run with `sudo -n`, which never asks for a password, so they work only with a sudoers rule that allows exactly those four commands and nothing else. Without the rule, session-kit skips them, writes one line to the log, and keeps the Mac awake with the lid open. session-kit never edits sudoers and never uses a password. Install the rule yourself, once. Run this, and in the editor that opens, add the line below with your own short user name (`whoami` prints it):

```bash
sudo visudo -f /etc/sudoers.d/session-kit-keep-awake
```

```text
your-user-name ALL=(root) NOPASSWD: /usr/bin/pmset -a disablesleep 0, /usr/bin/pmset -a disablesleep 1, /usr/bin/pmset -a lowpowermode 0, /usr/bin/pmset -a lowpowermode 1
```

`visudo` checks the line before it saves. To remove the rule, delete `/etc/sudoers.d/session-kit-keep-awake`. If a closed-lid setting is ever left on, turn it off yourself with `sudo pmset -a disablesleep 0`. Turning Low Power Mode back off uses `-a`, so it ends up off on battery and on power.

The helper is `bin/sk-awake` in the plugin folder, and the plugin's `bin` folder is on the Bash tool's path. `sk-awake status` shows the tasks, the session, whether Amphetamine is installed, the lid, the battery, both settings and whether the sudoers rule works. `sk-awake end --all` unregisters every task and stops everything. Its state and log are in `~/.claude/session-kit/awake/` (`awake.log`).

## Your rules file

Put your standing rules in `~/.claude/session-kit/rules.md`: how to address you, git conventions, writing style, things never to do. The hooks load the file into the session at startup, after `/clear`, after a summary of the chat and on resume, and into every subagent.

Keep it under 8000 bytes. A file of up to 8000 bytes loads in full. A bigger one gets only a note telling Claude to read it, because Claude Code cuts hook output over 10,000 characters down to a short preview.

To start one, ask Claude to create your session-kit rules file, and the start skill copies the template for you. Or copy it yourself from the root of a clone:

```bash
mkdir -p ~/.claude/session-kit
cp -n plugins/session-kit/skills/start/rules-template.md ~/.claude/session-kit/rules.md
```

The file is yours. The plugin never overwrites it: the start skill copies the template only when no rules file exists.

## Keeping workflow files out of git

To keep files like `.agentcontext`, `CLAUDE.md` and `.task/` out of every repo, list them in `~/.claude/session-kit/ignore`. Nothing happens until that file exists.

The file holds gitignore patterns, one per line. Blank lines and lines that start with `#` are skipped. For example:

```gitignore
# Files I never commit
.agentcontext
CLAUDE.md
AGENTS.md
.task/
.notes/
```

At every session start, the session-start hook:

1. Adds each listed pattern that's missing to git's global ignore file, so every repo ignores it, including repos you create later. That's the file named by `core.excludesFile` in your global git config. If that isn't set, it's `~/.config/git/ignore`, or `$XDG_CONFIG_HOME/git/ignore` if you set that variable. New lines go under a `# session-kit: workflow files` header. Your git config and the file's other lines stay as they are, and Claude is told which file changed.
2. In a git repo, names the tracked files that match a pattern. It also names listed files and folders that exist but still aren't ignored, for example because the repo's `.gitignore` re-includes one with a `!` line. Tracked files are only flagged, never untracked for you. Claude can untrack them with `git rm --cached`, but git history still holds them.

When everything is in order, it prints nothing. Removing a pattern from the list doesn't remove it from the global ignore file; edit that file yourself.

## Where state lives

Each session's setup is saved in `~/.claude/session-kit/state/<session id>.json`: the workflow, how many worker agents run at once, whether they pick their model and effort by task (`agentModels`: `adaptive` or `inherit`; an older multi-agent file without it means `inherit`), whether autonomous mode is on and for what scope, the ids of its heartbeat and usage-limit wake-up, and the Cloud answer with whether cloud subagents turned out to be available. That file lets the setup survive a summary of the chat. The session-start hook deletes state files older than 30 days.

## Requirements

- bash and standard tools (`sed`, `awk`, `grep`, `find`, `tr`, `wc`). The hooks don't need python3 or jq. On Windows, the hooks need Git Bash.
- git, for [keeping workflow files out of git](#keeping-workflow-files-out-of-git). Without it, that check does nothing.
- Node, for the [task list](#task-list)'s rendered `.list.md`. Without it, Claude keeps `.list.json` current and skips the rendered file.
- [Keep-awake](#keep-awake) works on macOS only. On other systems the helper says so and does nothing, and autonomous mode runs without it. It uses [Amphetamine](https://apps.apple.com/app/amphetamine/id937984704) from the Mac App Store, and falls back to `caffeinate` without it. Closed-lid keep-awake and Low Power Mode need the sudoers rule above.
- Claude Code 2.1.334 or later for the [checklist pane](#checklist-pane). The rest of session-kit doesn't need it.

## Running the tests

```bash
bash tests/test-hooks.sh
bash tests/test-checklist.sh
bash tests/test-pane.sh
bash tests/test-awake.sh
```

The first file tests the hooks, the second the task list renderer; it needs Node and skips its tests without it. The tests run each hook with a temporary `HOME`, so they never touch your real `~/.claude`. Git in the tests reads only that `HOME`'s config and skips the system config, so your git settings and global ignore file aren't touched either. The tests use python3 to check the JSON that the subagent hook and the autonomous-mode guard print, and git to set up test repos.

The third file runs the checklist pane's tests in `tests/pane` with `claude plugin test` and validates the plugin. `claude plugin test` runs every test file under the folder it's given, so the script runs it on a copy of the plugin without the helper's bun tests. It needs Claude Code 2.1.334 or later and skips with a note when `claude` is missing or older; set `CLAUDE_BIN` to the path of a newer `claude` to use that one. It also runs with a temporary `HOME`.

The fourth file tests the [keep-awake](#keep-awake) helper and its hook. Fakes stand in for `osascript`, `pmset`, `sudo`, `ioreg` and `caffeinate`, and the clock is a variable, so the tests never start Amphetamine, change a power setting or run `sudo`. They start a few real background watchers, with fast passes, in a temporary folder, and stop them afterward. They need python3 for one check of `hooks.json`.

## If you already have your own versions

- **Skills with the same names** in `~/.claude/skills` (`start`, `autonomous-mode`, `load-context`, `create-context`, `update-context`, `handover`, `checklist`, `brainstorm`, `discord`): remove or rename them. Otherwise both copies load, Claude sees two skills for the same job, and the bare `/name` runs your copy.
- **SessionStart or SubagentStart hooks** in `~/.claude/settings.json` that ask setup questions or inject a rules file: remove them. Plugin hooks run alongside the hooks in your settings, so you'd get both. Move your rules into `~/.claude/session-kit/rules.md`.

## Reporting issues

Report bugs and other problems on the [GitHub issues page](https://github.com/ducky8x/session-kit/issues).

## License

MIT. See [LICENSE](LICENSE).
