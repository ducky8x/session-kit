---
name: checklist
description: Keep the project's task queue and status checklist in .list.json at the project root, render it to .list.md, and work from it. Every open item is either queued (started automatically, in order) or waiting on the user, with the reason named. Sets up the list, adds items, checks claims before ticking items off, answers status questions, and starts the next queued task when a slot frees. Use when the user says "set up a task list", "make a progress file", "add X to the list", "queue X", "what's queued", "what's running", "checklist me", "status", "progress", or says an item is already done ("this is fixed already"). Also use whenever the project has a .list.json or .list.md file and a task is added, started, finished, paused or unblocked, or the session stops or wakes for a usage limit.
---

# Checklist

This skill keeps the session's task queue and its status checklist together, in two files at the top of the project: what's done, what's running and how far along it is, what starts next, and what waits on the user.

- `.list.json` is the source of truth. You update it after every change, start queued work from it, and answer status questions from it. The checklist-pane plugin, from the same marketplace as session-kit, shows it live in a pane beside the chat.
- `.list.md` is the same list rendered for people to read, generated from the JSON by this skill's renderer.

## The files

- Both live at the top of the main checkout (`git rev-parse --show-toplevel`), or in the current folder outside git. Worktrees don't get a copy.
- Only the agent the user talks to writes them: the single agent, or the coordinator in a multi-agent session. Worker agents report back and never edit them.
- They're workflow files. Keep them out of git the same way `session-kit:brainstorm` keeps `.task/` out. From the top of the project:

  ```bash
  if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    ex=$(git rev-parse --git-path info/exclude)
    for f in .list.json .list.md; do
      git check-ignore -q "$f" || { mkdir -p "$(dirname "$ex")" && printf '%s\n' "$f" >> "$ex"; }
    done
  fi
  ```

  If it added a rule, say so in one line: the exclude file is private to this clone, and the user can list the files in `.gitignore` instead to share the rule. Never commit either file or copy them into tracked docs.

## The data: `.list.json`

`.list.json` holds the list, version 1:

```json
{
  "version": 1,
  "project": "Trailmap",
  "owner": "sam",
  "updated": "2026-11-30T14:50:00-08:00",
  "summary": [
    { "label": "main", "value": "31844a1" },
    { "label": "Last full check", "value": "812/812 green" },
    { "label": "Running", "value": "2 agents" },
    { "label": "Agents at once", "value": "2 max" }
  ],
  "items": [
    { "status": "in_progress", "id": "3", "title": "GPX import", "detail": "agent on feat/gpx-import", "progress": 60, "eta": "2026-11-30T15:30:00-08:00" },
    { "status": "queued", "id": "4", "title": "GPX export", "detail": "after 3", "progress": null, "eta": "2026-11-30T17:00:00-08:00" },
    { "status": "waiting", "id": "5", "title": "Pricing page", "detail": "needs your OK to publish", "progress": null, "eta": "15 min after your OK" },
    { "status": "done", "id": "2", "title": "Trail search", "detail": "4d7b1a2", "progress": 100, "doneAt": "2026-11-30T11:05:00-08:00" }
  ],
  "archive": [
    { "date": "2026-11-29", "items": [
      { "status": "done", "id": "1", "title": "Offline map tiles", "detail": "9c1e2f0", "progress": 100, "doneAt": "2026-11-29T16:40:00-08:00" }
    ] }
  ]
}
```

- **`project`**: the project's name, for the title.
- **`owner`**: what the user's rules call them: a "Call me ..." or "Call the owner ..." line in the session-kit rules file (`~/.claude/session-kit/rules.md`) or the project's `CLAUDE.md` or `AGENTS.md`. Leave it empty when there's no such line; the file then says "you". Choose it when you create the file and keep it.
- **`updated`**: the time of this write, as an ISO 8601 timestamp with the local offset: `date +%Y-%m-%dT%H:%M:%S%z | sed -E 's/([0-9]{2})$/:\1/'`.
- **`summary`**: label and value pairs, in this order:
  - `main`: the main branch's short commit.
  - `Last full check`: the last full test run on main, such as `812/812 green`. Leave it out when the project has no tests or none has run yet.
  - `Running`: what runs, such as `2 agents` or `me, on 3`. When nothing runs, say why: `nothing (everything open waits on you)` or `nothing (queue empty)`.
  - `Agents at once`: only in a multi-agent session, from `agentCap` in the session's state file (see `session-kit:start`), such as `2 max`, or `no cap` when it's `null`.
  - `Next wake`: only while a usage stop holds the session, with the time work resumes, such as `12:01 AM Tue Dec 1`.
- **`items`**: one object per item, in this order: in progress, queued in the order they'll start, waiting on the user, then done. Done comes last because it grows.
  - `status`: `in_progress`, `queued`, `waiting` or `done`.
  - `id`: the item's number, as a string. Each item gets the next unused number when it's added and keeps it, so "start 5" always means the same task. Numbers aren't reused, and a task split in two gets a letter (`7b`). Small side work with no number of its own, such as housekeeping, may leave it empty.
  - `title`: the task in short, plain words, 32 characters at most. If the plan has an internal code for a task, use its plain name instead. No emoji.
  - `description` (optional): a sentence or two on what the task is and why. The pane shows it as its widest column; `.list.md` leaves it out.
  - `detail`: one short phrase, 40 characters at most, so the row fits on one line. For an item in progress, who works on it (an agent, a cloud agent, or `me` in a single-agent session) and the branch. For a queued item, when it starts: `next`, `after 3`, `when a slot frees`, or a time during a usage stop (`starts 12:01 AM Tue`). For a waiting item, what the user has to give, starting with `needs` (see "Queued or gated"). For a done item, the merge commit or the release.
  - The renderer cuts a longer title, detail or ETA text and ends it with `…`, so a cut never hides what the user needs: put that first.
  - `progress`: a whole percent for an item in progress (see "The checklist reply"), `100` when done, and `null` otherwise.
  - `eta`: for an open item, when you expect it to be finished (see "Estimating ETAs"). It's an ISO 8601 time with the offset, as in `updated`, or a text of 24 characters at most for an item that waits on the user, such as `2 h after your OK`. Missing or `null` means no estimate. Remove it when the item is done; `doneAt` says when it finished.
  - `doneAt`: for a done item, when it was finished, in the same format as `updated`. Set it when you mark the item done.
- **`archive`**: done items from earlier days, one entry per day, newest first: `date` is the local day (`2026-11-29`) and `items` the items finished that day. The renderer fills it: each time it runs, it moves every done item finished before today out of `items` and into its day here, and saves `.list.json`. A done item without `doneAt` gets the current time and moves the next day. Never delete archived items; they stay on the checklist.
- **`usage`** (optional): the weekly usage limit, drawn as a calendar at the bottom of both views. Leave the key out and neither view shows it.

  ```json
  "usage": {
    "title": "Weekly usage",
    "resets": "2026-12-05T22:00:00-08:00",
    "now": { "date": "2026-12-02", "weekly": 68 },
    "days": [
      { "date": "2026-12-01", "start": 40, "end": 56 },
      { "date": "2026-12-02", "start": 56, "end": 68, "cap": 60, "note": "cap 60, then Thursday's share" },
      { "date": "2026-12-03", "cap": 80, "planned": true }
    ]
  }
  ```

  - `resets`: when the weekly limit resets, in the same format as `updated`.
  - `now`: today's local day and the weekly percent used so far.
  - `days`: one entry per day of the usage week. `start` and `end` are the weekly percent when the day began and when it ended (now, for today), so the day used `end - start` points. `cap` is the weekly percent to stop at that day. A future day has only `cap` and `planned: true`; its budget is its cap minus where the day before stops (that day's cap, or its end once it has one). `note` is a few words, such as `resets 10 PM`.

When the session has a `checklist_update` tool (the checklist-pane plugin provides it, as `mcp__checklist-pane__checklist_update`), you may use it instead of editing `.list.json` by hand. It writes the same file and keeps the keys it doesn't change, `archive` included. Marking an item done through it sets `progress` to 100 and `doneAt` to the time of the write, and clears `eta`. Its `set` and `add` operations take `eta` as an ISO time, a text, or a duration from now (`45m`, `2h`, `1h30m`, `2d`), which it stores as an ISO time; `null` or an empty text clears it. Its `usage` operation sets the `usage` block: `day` with `start`, `end`, `cap`, `note` or `planned`, plus `now` and `resets`. Regenerate `.list.md` after it as after any other write.

## The view: `.list.md`

Never edit `.list.md` by hand. After each write to `.list.json`, regenerate it with the renderer in this skill's folder, which needs only Node:

```bash
node "${CLAUDE_SKILL_DIR}/render-list.mjs" <project folder>
```

The folder defaults to the current one. The renderer writes a title, a bold summary line with `updated` in 12-hour local time, then the items as a column-aligned text table inside a `diff` code block, with a key line under it. It pads every column, pads queued rows to full width so their closing `@@` lines up, and writes the owner's name in capitals in the waiting label. When an open item has an `eta`, an ETA column comes last: `3:30 PM` for today, `Wed 2 PM` for another day within a week, `Dec 19` for later, `late (was 2:10 PM)` for a time that had passed when the file was rendered, and a text as it is. The pane also shows the time left, such as `in 40 min`. Diff highlighting colors each row by the mark at its start, so the colors show in any viewer that highlights code, even one that strips HTML:

| Mark | Status | Color |
| :- | :- | :- |
| `!` | in progress | orange |
| `@@ ... @@` | queued | blue or purple |
| `-` | waiting on the user | red |
| `+` | done | green |

The header row and its dashed rule have no mark and stay uncolored. The example above renders as:

````markdown
# Trailmap progress

**Updated 2:50 PM PST, Mon Nov 30 2026** · main `31844a1` · Last full check **812/812 green** · Running **2 agents** · Agents at once **2 max**

```diff
   STATUS          #  TASK          WHERE / WAITS FOR         PROGRESS        ETA
   --------------  -  ------------  ------------------------  --------------  --------------------
!  IN PROGRESS     3  GPX import    agent on feat/gpx-import  ██████░░░░ 60%  3:30 PM
@@ QUEUED          4  GPX export    after 3                                   5:00 PM              @@
-  WAITING ON SAM  5  Pricing page  needs your OK to publish                  15 min after your OK
+  DONE            2  Trail search  4d7b1a2                   100%
```

Key: `!` in progress · `@@` queued (starts on its own) · `-` waiting on sam · `+` done

## Archive

**Sun Nov 29 2026**

```diff
+  1  Offline map tiles  9c1e2f0
```
````

Today's done items stay in the table. From the next day they're listed under Archive, by day, newest first.

When the file has `usage`, a Weekly usage block comes last, after the archive. It's a calendar table with a column per weekday, Sunday to Saturday, and a row per week. Each day shows its date, the points it used and the weekly percent at its end. Today's cell is bold and says whether the day went over its cap. Planned days are in italics, with the day's budget and where to stop. Under the table come the day notes, then the current percent and the reset time. For the `usage` example above, with more days filled in:

```markdown
## Weekly usage

| Sun | Mon | Tue | Wed | Thu | Fri | Sat |
| :-- | :-- | :-- | :-- | :-- | :-- | :-- |
|  |  |  |  |  |  | Nov 28 · +0 → 0% |
| 29 · +26 → 26% | 30 · +14 → 40% | Dec 1 · +16 → 56% | **2 · today · +12 → 68% · over cap 60%** | _3 · budget +12, stop at 80%_ | _4 · budget +9, stop at 89%_ | _5 · budget +9, stop at 98%_ |

- Wed Dec 2: cap 60, then Thursday's share

Now **68%** · resets Sat 10 PM
```

If the renderer exits 1, it prints why (an unknown status, a version other than 1, JSON that doesn't parse, a `usage` that isn't an object) and leaves `.list.md` as it was. Fix `.list.json` and run it again. Without Node, say so once and keep `.list.json` current; the pane and the next session can still read it.

## When to update it

Update `.list.json`, with a fresh `updated` time and summary, then regenerate `.list.md`, right after any of these:

- an item is added, removed, reordered, gated or ungated;
- work on an item starts: an agent is dispatched or you start it yourself;
- an item finishes (merged and verified) or fails;
- an agent stops, pauses or resumes;
- the session stops for a usage limit, wakes from one, or ends;
- the agent cap changes;
- a full test run on main finishes;
- the session starts, resumes or wakes in a new day, so yesterday's done items move to the archive.
- the weekly usage moves, when the file has `usage`: bring today's `end` and `now` up to date, and give the day before its final `end`.

Refresh the percents and the ETAs whenever you update, and on each heartbeat. Commits alone don't need an update.

## Estimating ETAs

Every open item gets an `eta`. For an item in progress or queued, it's the time you expect it to be finished. For a waiting item, it's a text saying how long the item takes once the user has answered, such as `2 h after your OK` or `a day after your answer`.

Work the time out from:

- **The work left**: the plan steps still open, the tests and the merge, and how long similar items on this list took.
- **What it waits for**: the items before it, a shared test run, a free agent slot. A queued item's time starts from when it can start, so it's never earlier than the ETA of an item it depends on.
- **Usage stops** (see "Usage limits" in `session-kit:start`): an item that can't finish before the next stop gets a time after the next wake, counting only the hours the session works.

Round to what's honest: to 5 minutes when it's under an hour away, to 15 or 30 minutes beyond that, and to a day for anything long.

When an ETA has passed and the item is still open, look at what's left and set a new time. An open item never keeps a passed ETA after an update or a heartbeat.

## Setting it up

When the user asks for a task list or a progress file, or asks to add something to a list that doesn't exist yet:

1. Gather the open work: this conversation, the session's plan file, specs in `.task/` whose status isn't `done`, a handover file if there is one, unmerged branches (`git branch --no-merged`), and the agents still running.
2. Give each item a status: in progress, queued, waiting on the user, or done (finished this session), using "Queued or gated" below. Give each open item an ETA.
3. Write `.list.json`, render `.list.md`, and keep both out of git (see "The files").
4. Reply with the checklist (see "The checklist reply") and the path of `.list.md`.

## Adding an item

When the user says "add X to the list", "queue X" or "put X on the list":

1. Give it the next number. Put it at the end of the queue unless the user says where ("next", "before 4", "after the export work") or it depends on an item further down.
2. Decide whether it's queued or gated (next section). When the user says it needs brainstorming, questions or their input, it waits with `needs you for questions`. Give it an ETA either way.
3. Update `.list.json`, render `.list.md`, and confirm in one line, such as `Added 9. Map legend: queued, after 4, ETA 6:30 PM.` or `Added 10. Pricing page: needs your OK to publish, ETA 15 min after your OK.`
4. If it's queued, ready, and a slot is free, start it (see "Working the queue"), unless a usage stop holds: then it waits for the wake-up, with its start time in `detail`, unless the user said to do it now (see "New tasks during a stop" in `session-kit:start`).

## Queued or gated

Every open item that isn't running is one of two kinds.

**Queued** items may start without asking: in queue order, when a slot is free and every item they depend on is done. A queued item can wait on another queued item (`after 3`) and stays queued; it starts once that item is done.

**Gated** items wait for something only the user can give. Their status is `waiting`, and their `detail` says exactly what the user has to give, in a few words starting with `needs`. Name the action, not just "your go":

- **`needs your OK to <action>`**, such as `needs your OK to push` or `needs your OK to delete old data`: it changes something the user signs off on (pushing, publishing, deleting data, spending money). When the user only wants to decide when it starts: `needs your OK to start`.
- **`needs you for questions`**: it goes through `session-kit:brainstorm`, whose questions need the user at the keyboard.
- **`needs your answer: <question>`**, such as `needs your answer: SQLite or Postgres?`: an open question blocks it. Shorten the question to fit.
- **`after <item>: needs your OK`** or **`after the 2.0 release`**: it depends on a gated item or on something outside the list. Name what the user has to do for it to move, when that's them.

A new item is queued unless the user says to wait, it needs one of the gates above, or its first step can't be taken without the user.

Gated items never start on their own, autonomous mode included. Autonomous mode decides how to do queued work; it doesn't lift gates. Wake-ups and heartbeats skip gated items.

A gate lifts when the user gives the go, answers the question, or is back for the question rounds. Move the item to the queue, or start it if a slot is free, and say so in one line. For question rounds, run `session-kit:brainstorm` with the user. After their go on the spec, the item runs as the spec's plan, and its `detail` names the spec (`.task/<name>.md`).

## The checklist reply

When the user asks for status ("checklist me", "status", "what's running", "what's queued", "progress"):

1. Refresh first: check each running agent and background job, the git log on main, recent merges and the last test results. Update the percents and ETAs in `.list.json` and render `.list.md`.
2. Reply with the checklist in three parts, matching the list:
   - **Done**: what's merged and verified.
   - **In progress**: each item with a rough percent, a text bar and its ETA.
   - **Not started**: the queued items in order, each with when it starts and its ETA, then the items waiting on the user, each with its gate and its ETA.

   Keep the lines short and in plain words. When nothing runs, give the reason from the summary's `Running` value. A narrow question ("what's running", "what's queued") gets just that part, unless the user asked for the checklist. For the example list:

   ```markdown
   **Done**
   - 2. Trail search (4d7b1a2)

   **In progress**
   - 3. GPX import [██████░░░░] 60%, ETA 3:30 PM

   **Not started**
   - 4. GPX export: queued, after 3, ETA 5:00 PM
   - 5. Pricing page: needs your OK to publish, ETA 15 min after your OK
   ```

Write ETAs as `.list.md` does: 12-hour local time, with the weekday or the date when it isn't today.

Estimate a percent from the plan steps done, the agent's last report and the commits on its branch. Store it as a whole number in `progress`. In the reply, show it as a ten-cell bar, one cell filled per 10%, rounded down: `[███░░░░░░░] 35%`. An item never shows 100% in progress. It moves to Done once it's merged and verified.

## Ticking items off

An item is done when it's merged into main (or shipped, if that's how the project defines done) and verified: the tests pass and the change does what the item asked for.

When the user says an item is already done ("this is fixed already", "5 landed yesterday"), check before you tick it:

- the git log of main, and other branches with `git log --oneline --all --grep=<words>`;
- the code: open the file and confirm the fix or feature is there;
- releases, when the item is one: tags, `gh release list`, the CHANGELOG.

If it holds, mark it done, drop it from the queue, and take it out of any scheduled wake-up or heartbeat prompt that would start it: find the job with `CronList`, delete it with `CronDelete`, and create it again without that item. Say in one line what confirmed it. If it doesn't hold, say what's missing and keep the item open. If the user still says to tick it, mark it done and say it was ticked on their word.

## Working the queue

- **Single-agent**: when you finish an item, take the next queued item whose dependencies are done, and keep going in order.
- **Multi-agent**: dispatch from the queue, keeping to `agentCap` in the state file (see "Multi-agent" in `session-kit:start`). Fill free slots when an agent finishes, after a wake-up from a usage stop, on each heartbeat fire, and when an item is added or a gate lifts. Take items in queue order. An item whose dependencies aren't done, or whose files overlap a running agent's, keeps its place and waits for the next slot. When more items are ready than there are slots, the start skill's rule applies: start first the ones that unblock the most other work.
- The usage stops in `session-kit:start` hold. At a stop, start nothing new. The summary's `Next wake` says when work resumes, and the queued items' `detail` says when they start. Name `.list.json` in the wake-up prompt, so the wake-up takes the queue from the file.
- Update the list after each start.

## Discord

When Discord is on for the session (see `session-kit:discord`), post every time an item is checked off (merged and verified, or confirmed done when the user said so): one line naming the item, then the full checklist, with the ETA of every open item. Like every other post, it goes without `--ping`: it shows up silently and mentions no one. Pass the text on stdin:

```bash
~/.claude/session-kit/bin/sk-discord send --session <id> - <<'EOF'
Done: 3. GPX import (merged, 812/812 tests green).

**Done**
- 3. GPX import (b81c0de)
- 2. Trail search (4d7b1a2)

**In progress**
- 4. GPX export [█░░░░░░░░░] 10%, ETA 5:00 PM

**Not started**
- 5. Pricing page: needs your OK to publish, ETA 15 min after your OK
EOF
```

When nothing is left running or queued after the item, add `--done` too, which stops the hourly check-ins. Add `--ping` only when the user asked to be pinged about that item (see the discord skill).

## With the other skills

- **Handover**: `session-kit:handover` builds its checklist from `.list.json`, and anything it finds while checking facts goes into both, so the list matches the handover file afterward.
- **Brainstorm**: items gated on question rounds go through `session-kit:brainstorm`, and their spec's path goes in their `detail`.
- **Start and autonomous mode**: wake-ups and heartbeats that start queued work take it from `.list.json`, in order, and skip gated items.
- **After a summary of the chat or a resume**: `.list.json` is the source of truth for the queue. Read it again before starting anything. The session-start hook names it when a session starts in the folder that holds it.
