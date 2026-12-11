# checklist-pane

A Claude Code plugin that shows a project's task checklist in a pane beside the chat. The list lives in `.list.json` in the session's working directory. The pane redraws within a few seconds of any change to that file. It reads and writes the same file as session-kit's checklist skill, which renders it to `.list.md`.

## Install

The plugin is in the session-kit marketplace. In a Claude Code session:

```text
/plugin install checklist-pane --marketplace ducky8x/session-kit
```

Answer `y` to add the marketplace, then pick a scope. If you've already added the marketplace, `/plugin install checklist-pane@session-kit` does the same. From your shell, run `claude plugin install checklist-pane@session-kit` after `claude plugin marketplace add ducky8x/session-kit`. In the desktop app, where `/plugin` doesn't run, click + next to the prompt box, then Plugins, add the `ducky8x/session-kit` marketplace, and add checklist-pane.

It needs Claude Code 2.1.334 or later, and it's made for the desktop app, where the pane opens by itself.

## What it adds

- **The Checklist pane.** Project name, the time of the last update, and the summary values at the top. Below them, one table with the columns Status, #, Task, Description, Where / waits for, Progress, and ETA. Group rows inside the table split it into In progress, Queued, Waiting on the owner, and Done, each with its count. In-progress rows show a short bar and the percent; done rows show 100%. Done is folded by default; press its header to open it. In the desktop app's small widget form, the pane shows counts and the current task with its ETA.

  Each status has its own symbol as well as its own color: `◐` in progress (shown as "Working"), `○` queued, `◆` waiting on the owner, `✓` done.

  The ETA is in local 12-hour time: `10:45 AM` for today, `Wed 2 PM` for another day within a week, `Dec 19` for later, with the time left under it in muted text (`in 40 min`, `in 3 h`). Once the time has passed, it reads `late` in the warning color, with when it was due (`was 9:10 AM`). A text shows as it is, and done items show no ETA. While the pane is open, it redraws when one of these texts changes, so the time left stays current. When no open item has an ETA, the column is left out.

  The table fits itself to the pane's width. From 110 columns it shows every column. From 80 to 109, the Where text moves to a muted line under the description, and the ETA goes under the progress bar. Below 80, the Status column keeps only the symbol, and the title, description and Where stack in one cell; the ETA stays under the bar.
- **Weekly usage.** When the file has a `usage` block, a calendar of the usage week sits under the table: Sunday-to-Saturday columns, a row per week, and a cell per day in the file (other days stay blank). A past day shows its date, the points it used (`+16`) and the weekly percent at its end. Today's cell is outlined in the accent color, with a bar of the points used against the day's cap, red once past it. A planned day shows `budget +12, stop at 80%` in muted text. Under the grid: `Now 68% · resets Sat 10 PM`. Below 80 columns the calendar becomes a list, one line per day. Without `usage` there's no section.
- **`/checklist`.** Opens the pane. When another plugin already has `/checklist` (session-kit's checklist skill does), the command is `/checklist-pane` instead; if that's taken too, the plugin loads without a command, and the pane and tool still work. Where no pane can be shown (a narrow terminal, or no app attached), it prints the list as text, with each ETA at the end of its item's line and each description on an indented line under it.
- **The `checklist_update` tool** (`mcp__checklist-pane__checklist_update`). It changes the list so nobody has to edit the JSON by hand. It takes a list of operations:
  - `set`: change the item matched by `match` (its id, else its title, else a unique part of its title): `status`, `progress`, `eta`, `title`, `description`, `detail`, `id`.
  - `add`: a new item. `title` is required, `status` defaults to `queued`, and `description`, `detail`, `id`, `progress` and `eta` are optional.
  - `remove`: delete the matched item.
  - `summary`: set a header value by `label`. An empty `value` removes it.
  - `usage`: set the weekly usage block, creating it if needed. `day` (`YYYY-MM-DD`) creates or updates that day with `start`, `end`, `cap`, `note` and `planned`; a number set to `null` clears it, and giving `start` or `end` drops `planned`. `now` (`{ weekly, date }`) sets the current percent and today's date, `resets` the reset time, and `title` the heading.

  `eta` takes an ISO time with its offset, a duration from now (`45m`, `2h`, `1h30m`, `2d`), which is stored as an ISO time, or a text of 24 characters at most. `null` or an empty text clears it. Anything else that looks like a time, such as `3 PM` or a date alone, is refused with a message that names the accepted forms. Marking an item done clears its `eta`, and a done item can't be given one.

  Every change sets `updated` to the current local time. An item that becomes done also gets `doneAt`, the same time, and an item moved out of done loses it. The tool writes to a temporary file and renames it over `.list.json`, and it leaves a file it can't parse untouched. With no operations it returns the current list.

The pane opens by itself at session start only in the desktop app, and only when the project has a `.list.json`.

## The file

```json
{
  "version": 1,
  "project": "Example",
  "owner": "sam",
  "updated": "2026-11-30T17:20:00-08:00",
  "summary": [{ "label": "main", "value": "31844a1" }],
  "items": [
    {
      "status": "in_progress",
      "id": "",
      "title": "Pane",
      "description": "Show the list beside the chat as a table.",
      "detail": "on feat/pane",
      "progress": 10,
      "eta": "2026-11-30T18:00:00-08:00"
    },
    {
      "status": "queued",
      "id": "2",
      "title": "Fix login",
      "description": "The reset link expires before the email arrives.",
      "detail": "starts 12:01 AM Tue",
      "progress": null,
      "eta": "2026-12-01T09:00:00-08:00"
    },
    { "status": "waiting", "id": "5", "title": "Balance pass", "detail": "your go", "progress": null, "eta": "2 h after your OK" },
    { "status": "done", "id": "1", "title": "Pings", "detail": "abc1234", "progress": 100 }
  ]
}
```

Each item has:

- `status`: `in_progress`, `queued`, `waiting` or `done`.
- `id`: a short id shown in the # column; may be empty.
- `title`: the task's name, a few words.
- `description`: a sentence or two on what the task is. It's the table's widest column and wraps over as many lines as it needs. Optional; files written before it existed load as they are.
- `detail`: a short note on where the task runs or what it waits for, such as a branch, a start time or a commit.
- `progress`: 0 to 100, or `null`.
- `eta`: when an open item is expected to be finished, as an ISO time with its offset, or a text of 24 characters at most for an item that can't have a clock time yet, such as `2 h after your OK`. Missing or `null` means no estimate. Optional; files written before it existed load as they are.
- `doneAt`: for a done item, when it was finished, as an ISO time. session-kit's renderer uses it to move done items from earlier days into `archive`. The pane doesn't show the archive, and the tool keeps it as it is.

The optional `usage` block holds the weekly usage limit:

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

- `resets`: when the weekly limit resets, an ISO time.
- `now`: today's date and the weekly percent used so far. Without `date`, today is the machine's local day.
- `days`: `start` and `end` are the weekly percent when the day began and when it ended (now, for today); the day used `end - start` points. `cap` is the weekly percent to stop at that day. A future day has only `cap` and `planned: true`, and its budget is its cap minus where the day before stops: that day's cap if it's planned, else its end, or for today the higher of its end and cap.

Items show in file order within each group. Queued items run in that order, and the tool puts newly finished items at the top of Done. When `owner` is empty, the Waiting group reads "Waiting on you". Keys the tool doesn't know are kept as they are.

## Files

- `hooks/register.tsx`: the hooks (session start, the command, the tool, the pane's drawing) and the file polling.
- `hooks/checklist.ts`: parsing, edits and grouping, with no engine calls.
- `hooks/eta.ts`: reading an `eta` the tool is given, and the text the pane shows for it.
- `hooks/time.ts`: clock and ISO time formatting in local time.
- `hooks/usage.ts`: the usage block: parsing, each day's points and budget, the calendar weeks and the `usage` edit.
- `hooks/view.tsx`: the pane's layout: the table, its widths, the three width layouts and the usage calendar.
- `types/index.d.ts`: the state the pane keeps.
- `tests/checklist-pane.test.tsx`: run with `claude plugin test <this folder>`, or `bash tests/test-pane.sh` from the top of the session-kit repo, which also validates the plugin. Use Claude Code 2.1.334 or later; an older one doesn't know some of the events the pane uses.
