---
name: handover
description: Write a long handover task log for the current project, so a new agent or session with no memory of this one can pick up every open task. It is a status checklist (done / in progress / not started) followed by a long explanation of each open task (background, where the code is, what to build, when it's done, how to run it, traps, who decides), plus orientation, decisions still waiting on the user, and a start-of-shift checklist. Facts are checked against the code and git before they go in. Use when the user says "handover", "write a handover", "write a task log", "brief the next agent", "write it up so a new agent can continue", or asks for the checklist with long explanations per task.
---

# Handover

This skill writes one document: a task log that lets an agent with none of this session's memory continue the work. That agent reads only this file and the files it points to, so it has to explain everything. The short checklist at the top is a summary. The real value is the long section for each open task.

Write it for that reader. Each task's section should answer, before they have to ask: why the task exists, what the user actually said, where the code lives, what has already been tried, what "done" means, and what will go wrong if they're careless.

## 1. Where the file goes

- Default: `handover.md` in the project's untracked notes folder. Use the folder the session already keeps plans in (such as `.notes/`), or `.task/` when there is none. If the user names a path or a file name, use that.
- The file is a workflow file. Keep it out of git the same way `session-kit:brainstorm` keeps `.task/` out: create the folder, then, if `git check-ignore -q <folder>` fails, add the folder to the clone's exclude file (`git rev-parse --git-path info/exclude`). Never commit it, push it, or copy it into tracked docs.
- If a handover file already exists, read it first. Rewrite it in full with what is true now, and keep any still-open item it lists that this session didn't touch. Don't append a second log below the old one.

## 2. Gather everything first

Read before you write. Missing context is the usual failure: the next agent will trust the log over their own checks.

- **This conversation**: every request and correction from the user, decisions made, work finished, work stopped halfway, and questions that were asked and never answered. Quote the user's words for anything they asked for, with the date. Their exact phrasing settles arguments later.
- **Standing rules**: the session-kit rules file (the SessionStart hook gives its path) and any project rules (`CLAUDE.md`, `AGENTS.md`). Pull out the rules a newcomer is most likely to break.
- **Project context**: `.agentcontext`, the README, the specs in `.task/`, the coordinator's plan or queue file, the task list in `.list.json` (see `session-kit:checklist`), and the project's notes folder.
- **Memory**: the memory files for this project. Read the ones that bear on open work.
- **Git**, run for real, not from memory:
  - `git log --oneline -1` on the main branch, and `git status`
  - `git worktree list`
  - `git branch --no-merged <main>`, with each branch's commit count and last commit date
  - uncommitted files in every worktree
  - files staged or parked outside the normal paths (such as a pending migration folder)
- **Running state**: background tasks, scheduled wake-ups and heartbeats (`CronList`), the session-kit state file, dev servers and their ports, and usage (`get_usage`, when it's available).
- **Subagents** (multi-agent sessions): which agents are running, stopped or finished, on which branch and worktree, and what each one left undone.

## 3. Check facts against the code

Before any claim goes in the log, confirm it.

- When the plan says something is pending, check the git log: it may already be merged. When it says something was fixed, open the file and confirm.
- For every known bug, find the file and line, and say why it happens, not only what the user sees.
- Look for leftovers from recent changes. A change of a count, a name, a version or a default often misses a spot. Grep for the old value.
- Flag every stale doc or context file you notice (wrong counts, retired tools, old versions) under housekeeping.
- If something can't be checked, write "unverified" next to it rather than stating it as fact.

Findings from this step (bugs that weren't on the list, items already done, work at risk of loss) become tasks or notes in the log. Mention them in your reply to the user too.

## 4. Structure

Use these parts in this order. Start the file with one line naming the audience, the date and time, and who wrote it.

### Checklist at a glance

When the project keeps a task list (`.list.json`, see `session-kit:checklist`), build this checklist from it, after refreshing it. Whatever step 3 finds (an item already merged, a percent that's off, a task nobody listed) goes into `.list.json` as well, and `.list.md` is rendered again, so the list and this file agree when you're done.

The status checklist in three groups:
- **Done**: merged or shipped and verified, with commit ids where they exist.
- **In progress**: each item with its percentage and a text progress bar, such as `[██████░░░░] 60%`.
- **Not started**: in the order the next agent should take them, each marked with its blocker if it has one (paused until the user says go, needs the user present, waits on another task).

### Part A — Orientation

Everything a newcomer needs before touching code:
- what the project is
- the repo layout, with real paths
- how to build and test, and the current test count
- the standing rules most likely to be broken
- safety rules learned the hard way (crashes, data loss), with the reason behind each
- usage limits, pauses and wake-ups
- services that should be running and how to start them
- current branches and worktrees, and which ones must not be deleted

Note that scheduled jobs created in this session (crons and wake-ups) belong to this session only. A new session must create its own.

### Part B — The tasks

One section per open task, in the order to take them. Each section uses these headings, and leaves out a heading only when it truly doesn't apply:

- **Status**: not started, in progress (how far), paused (by whom, until what), approved (quote the approval).
- **Why it exists**: the user's request in their own words, with the date, and the problem behind it.
- **Where the code is**: files, functions and line numbers, the relevant tests, config files, and anything a previous attempt left behind (branch, worktree, uncommitted files).
- **What to build**: the approach, step by step, tests first. When choices are open, give a recommended default and the alternative.
- **How to run it**: single agent or how to split it across agents, branch and worktree names, port ranges, which files each agent owns, what can run in parallel, merge order.
- **Traps**: what went wrong before, version or protocol numbers that collide, load-flaky tests, limits that are close (budgets, quotas).
- **Done when**: the exact finish line, such as merged, suite green, released or posted.
- **Who decides**: anything that is the user's call. Don't decide it in the log.

These sections are long on purpose. A paragraph per heading is normal. A task the user put on hold still gets its full section, so it can resume without anyone re-reading old conversations.

### Housekeeping

Small chores that need no agent: stale context files, stale state files, old worktrees to keep or remove, and installs or updates only the user can do.

### Part C — Decisions waiting on the user

Every question asked and not answered, and every default an agent picked that the user should confirm. One line each, specific enough to answer quickly.

### Part D — Start-of-shift checklist

The first steps for the next agent, numbered:
1. Which files to read, in what order.
2. Usage checks.
3. The commit main should be at.
4. Services and scheduled jobs to start or check.
5. What to dispatch first, and how many at once.
6. What to do after each merge.
7. A short "never" list.

## 5. Writing rules

- Write plainly, with full sentences in the task sections. No internal shorthand without a gloss: if the plan calls a task "10oo", also give its plain name.
- Use real numbers: commit ids, test counts, versions, ports, percentages, dates.
- Never put secrets in the file: no API keys, tokens or passwords. Point to where they're stored instead.
- Follow the user's standing rules for prose (for example, running the unslop skill when the rules ask for it).
- Don't pad. Long means complete, not repetitive. Cut any sentence the next agent wouldn't miss.

## 6. Finish

1. Re-read the file once as the newcomer. Fix any place where you'd have to ask a question to proceed.
2. If the session keeps a plan file, add a line pointing to the handover file.
3. Send the file to the user with `SendUserFile` when the tool is available.
4. Reply in a few lines: where the file is, its rough size, what it covers, and anything found while checking facts (new bugs, items already done, work at risk). Don't paste the whole log into the reply.
