import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Loaded } from '../types'
import type { Operation } from './checklist'
import {
  EditError,
  FILE_NAME,
  applyOperations,
  checkRaw,
  emptyRaw,
  isoLocal,
  parseChecklist,
  serialize,
  summaryText,
} from './checklist'
import { etaTexts } from './eta'
import { drawPane } from './view'

const PANE = 'checklist'
const TITLE = 'Checklist'
const TOOL = 'checklist_update'
const POLL_MS = 2500

// Bump the tag when Loaded's fields change: a value an older version stored
// outlives a reload, and the tag makes the new code read it as the initial.
const loaded = atom({ plugin: 'checklist-pane', key: 'loaded' } as const, { kind: 'missing' } as Loaded, {
  shape: 'loaded-4',
})
const isDoneOpen = atom({ plugin: 'checklist-pane', key: 'isDoneOpen' } as const, false)
const etas = atom({ plugin: 'checklist-pane', key: 'etas' } as const, '')

const TOOL_DESCRIPTION = [
  `Updates the project's task checklist, ${FILE_NAME} in the session's working directory, which the Checklist pane shows live. Use it instead of editing the file by hand.`,
  'Each operation is one of:',
  '- set: change the item found by `match` (its id, else its title, else a unique part of its title): status, progress, eta, title, description, detail or id.',
  '- add: a new item; `title` is required, `status` defaults to queued, and `description`, `detail`, `id`, `progress` and `eta` are optional. It goes at the end of its status group (a done item goes to the top of the done group).',
  '- remove: delete the item found by `match`.',
  '- summary: set a header value by `label`; an empty or null `value` removes it.',
  '- usage: set the weekly usage block shown as a calendar under the table. `day` (YYYY-MM-DD) creates or updates that day with `start` and `end` (the weekly percent when the day began and when it ended, or now), `cap` (the weekly percent to stop at that day), `note` and `planned` (true for a future day that has only a cap). A number set to null clears it; giving start or end drops `planned`. `now` ({ weekly, date }) sets the current weekly percent and today\'s date, `resets` the ISO time the weekly limit resets, `title` the block\'s heading.',
  'The pane shows `description` as the main column: a sentence or two on what the task is and why, in plain words. Keep `detail` short: where it runs or what it waits for.',
  'Statuses: in_progress, queued (starts on its own, in order), waiting (on the owner), done. Marking an item done sets progress to 100 unless you give one, and records `doneAt`, the time it finished.',
  '`eta` is when an open item is expected to be finished: an ISO time with its offset, a duration from now (45m, 2h, 1h30m, 2d), which is stored as the ISO time, or a text of 24 characters at most for an item that waits on the owner (2 h after your OK). Null or empty clears it. Anything else that looks like a time is refused. Marking an item done clears its `eta`, and a done item can’t be given one.',
  'Every change bumps `updated`. With an empty operations list it returns the current list.',
].join('\n')

const TOOL_SCHEMA = {
  type: 'object',
  properties: {
    operations: {
      type: 'array',
      description: 'Changes to apply in order, all or none.',
      items: {
        type: 'object',
        properties: {
          op: { type: 'string', enum: ['set', 'add', 'remove', 'summary', 'usage'] },
          match: { type: 'string', description: 'set, remove: the item’s id or title.' },
          status: { type: 'string', enum: ['in_progress', 'queued', 'waiting', 'done'] },
          progress: { type: ['number', 'null'], minimum: 0, maximum: 100, description: 'Percent done.' },
          eta: {
            type: ['string', 'null'],
            description:
              'set, add: when it should be finished. An ISO time with its offset, a duration from now (45m, 2h, 1h30m, 2d), or a text of 24 characters at most (2 h after your OK). Null or empty clears it.',
          },
          detail: { type: 'string', description: 'Short muted note: where it runs or what it waits for (branch, start time, commit).' },
          title: { type: 'string', description: 'The task’s name, a few words; for usage, the block’s heading.' },
          description: {
            type: 'string',
            description: 'set, add: a sentence or two on what the task is and why; the pane wraps it. Empty clears it.',
          },
          id: { type: 'string', description: 'Short id shown before the title; may be empty.' },
          label: { type: 'string', description: 'summary: the header label.' },
          value: { type: ['string', 'null'], description: 'summary: the header value; empty removes it.' },
          day: { type: 'string', description: 'usage: the day to create or update, YYYY-MM-DD.' },
          start: { type: ['number', 'null'], description: 'usage: the weekly percent when the day began.' },
          end: { type: ['number', 'null'], description: 'usage: the weekly percent when the day ended, or now for today.' },
          cap: { type: ['number', 'null'], description: 'usage: the weekly percent to stop at that day.' },
          note: { type: ['string', 'null'], description: 'usage: a short note on the day; empty removes it.' },
          planned: { type: ['boolean', 'null'], description: 'usage: true for a future day with only a cap.' },
          now: {
            type: 'object',
            description: 'usage: the current weekly percent and today’s date.',
            properties: { weekly: { type: ['number', 'null'] }, date: { type: ['string', 'null'] } },
            additionalProperties: false,
          },
          resets: { type: ['string', 'null'], description: 'usage: when the weekly limit resets, an ISO time.' },
        },
        required: ['op'],
        additionalProperties: false,
      },
    },
  },
  required: ['operations'],
  additionalProperties: false,
}

type $ = EngineInterface

const listPath = async ($: $) => {
  const cwd = (await $.session.cwd()).replace(/[\\/]+$/, '')

  return `${cwd}/${FILE_NAME}`
}

const readText = async ($: $, path: string): Promise<string | undefined> => {
  const stat = await $.fs.stat(path).catch(() => undefined)
  if (stat === undefined || stat.kind !== 'file') {
    return undefined
  }

  return String(await $.fs.read(path))
}

// Writes beside the file, then renames over it, so a reader never sees half a
// file. Where the rename can't run, it writes the file in place.
const writeAtomic = async ($: $, path: string, text: string) => {
  const temp = `${path}.tmp-${Math.random().toString(36).slice(2, 10)}`
  await $.fs.write(temp, text)
  const moved = await $.process.run(['/bin/mv', '-f', temp, path]).catch(() => undefined)
  if (moved?.exitCode === 0) {
    return
  }

  await $.fs.write(path, text)
  await $.process.run(['/bin/rm', '-f', temp]).catch(() => undefined)
}

// What the last poll saw: path, mtime and size. A reload starts it over,
// which costs one extra read.
let seen = ''

const store = async ($: $, next: Loaded) => {
  const current = await read($, loaded)
  if (JSON.stringify(current) !== JSON.stringify(next)) {
    await update($, loaded, () => next)
  }
}

const refresh = async ($: $, isForced = false) => {
  const path = await listPath($)
  const stat = await $.fs.stat(path).catch(() => undefined)
  if (stat === undefined || stat.kind !== 'file') {
    seen = `${path}|missing`
    await store($, { kind: 'missing' })

    return
  }

  const key = `${path}|${stat.mtimeMs}|${stat.size}`
  if (!isForced && key === seen) {
    return
  }

  seen = key
  const source = await readText($, path)
  await store($, source === undefined ? { kind: 'missing' } : parseChecklist(source))
}

// The time left in an ETA changes while the file doesn't. The pane reads this
// value while it draws, so writing it only when a shown text changes redraws
// once a minute at most for each item due within the hour, and rarely for others.
const refreshEtas = async ($: $) => {
  const current = await read($, loaded)
  const next = current.kind === 'ok' ? etaTexts(current.list.items, new Date(await $.clock.now())) : ''
  if ((await read($, etas)) !== next) {
    await update($, etas, () => next)
  }
}

// Another plugin may already own /checklist (session-kit's skill does). The
// engine refuses the name then, so fall back to /checklist-pane, and if that
// is refused too, go on without a command: the pane and the tool still load.
const COMMANDS = ['checklist', 'checklist-pane'] as const

const registerCommand = async ($: $): Promise<string | undefined> => {
  for (const name of COMMANDS) {
    try {
      await $.command.register({ name, description: `Show the project checklist (${FILE_NAME}) in a pane` })

      return name
    } catch {
      // Taken; try the next name.
    }
  }

  return undefined
}

const runCommand = async ($: $) => {
  await refresh($, true).catch(() => undefined)
  const opened = await $.ui.open({ id: PANE, title: TITLE, focus: true })
  if (opened.isPlaced) {
    return { text: 'Checklist pane opened.' }
  }

  const now = new Date(await $.clock.now())

  return { text: summaryText(await read($, loaded), now) }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await registerCommand($)
    await $.tool.register({
      name: TOOL,
      description: TOOL_DESCRIPTION,
      inputSchema: TOOL_SCHEMA,
      isDeferred: false,
    })
    await refresh($, true).catch(() => undefined)
    await refreshEtas($).catch(() => undefined)
    $.clock.every(POLL_MS, () => {
      void refresh($)
        .catch(() => undefined)
        .then(() => refreshEtas($))
        .catch(() => undefined)
    })

    // Open the pane unasked only in a project that has a checklist, and only
    // where an app draws it beside the chat.
    const surfaces = await $.session.surfaces()
    const hasList = (await read($, loaded)).kind !== 'missing'
    if (hasList && surfaces.some(surface => surface === 'desktop')) {
      void $.ui.open({ id: PANE, title: TITLE })
    }

    return next(e)
  })

  for (const command of COMMANDS) {
    on('command.run', { command }, runCommand).catch(() => ({
      text: `The checklist couldn’t be shown. Check ${FILE_NAME} in the project folder.`,
    }))
  }

  on('tool.run', { tool: 'mcp__checklist-pane__checklist_update' }, async ($, e) => {
    const operations = (e as { operations?: unknown }).operations
    if (!Array.isArray(operations)) {
      return { deny: '"operations" must be a list (it may be empty).' }
    }

    const path = await listPath($)

    // Read, apply, then check nobody wrote the file meanwhile; try again if so.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const source = await readText($, path)
      let raw: Record<string, unknown>
      const now = new Date(await $.clock.now())
      const updated = isoLocal(now)

      if (source === undefined || source.trim() === '') {
        const cwd = path.slice(0, -FILE_NAME.length - 1)
        raw = emptyRaw(cwd.split(/[\\/]/).pop() ?? '', updated)
      } else {
        let parsed: unknown
        try {
          parsed = JSON.parse(source)
        } catch (error) {
          return { deny: `${FILE_NAME} isn’t valid JSON, so it was left alone: ${String(error)}` }
        }

        const checked = checkRaw(parsed)
        if ('reason' in checked) {
          return { deny: `${FILE_NAME} was left alone: ${checked.reason}` }
        }

        raw = checked.raw
      }

      if (operations.length === 0) {
        return { result: summaryText(parseChecklist(serialize(raw)), now) }
      }

      let applied: ReturnType<typeof applyOperations>
      try {
        applied = applyOperations(raw, operations as Operation[], updated)
      } catch (error) {
        if (error instanceof EditError) {
          return { deny: `Nothing was changed. ${error.message}` }
        }

        throw error
      }

      if ((await readText($, path)) !== source) {
        continue
      }

      const text = serialize(applied.raw)
      await writeAtomic($, path, text)
      await refresh($, true).catch(() => undefined)

      return { result: `${applied.changes.join('\n')}\n\n${summaryText(parseChecklist(text), now)}` }
    }

    return { deny: `${FILE_NAME} kept changing while this update ran; nothing was written. Try again.` }
  }).catch(() => ({ deny: `The checklist update failed partway; read ${FILE_NAME} before trying again.` }))

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const placement = e.props.placement === 'widget' || e.props.placement === 'inline' ? e.props.placement : 'dock'
    await read($, etas)

    return drawPane(
      {
        el: $.ui.resolve(e),
        surface: e.surface,
        placement,
        columns: e.props.bodyColumns,
        now: new Date(await $.clock.now()),
        isDoneOpen: await read($, isDoneOpen),
        toggleDone: () => update($, isDoneOpen, open => !open),
      },
      await read($, loaded),
    )
  })
}
