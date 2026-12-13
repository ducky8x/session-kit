// The checklist file: parsing, edits and formatting. No engine calls here, so
// the tests and the hooks module share one copy of the rules.

import type { Checklist, Item, Loaded, Status } from '../../types'
import type { UsageOperation } from './usage'
import { EtaError, etaLine, parseEta, showEta } from './eta'
import { MONTHS, formatClock } from './time'
import { UsageError, applyUsage, checkUsage, localDate, normalizeUsage, usageText } from './usage'

export type { Checklist, Item, Loaded, Status, SummaryPair, Usage, UsageDay } from '../../types'

export { formatClock, isoLocal } from './time'

export const FILE_NAME = '.list.json'

export const STATUSES: readonly Status[] = ['in_progress', 'queued', 'waiting', 'done']

type Json = Record<string, unknown>

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isStatus = (value: unknown): value is Status =>
  typeof value === 'string' && (STATUSES as readonly string[]).includes(value)

const text = (value: unknown): string =>
  typeof value === 'string' ? value : typeof value === 'number' ? String(value) : ''

export const clampProgress = (value: unknown): number | null => {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return null
  }

  return Math.min(100, Math.max(0, Math.round(value)))
}

/** Checks the file's shape and returns the raw object, or why it can't be used. */
export const checkRaw = (raw: unknown): { raw: Json } | { reason: string } => {
  if (!isObject(raw)) {
    return { reason: 'The file holds no JSON object.' }
  }

  if (raw.version !== undefined && raw.version !== 1) {
    return { reason: `Version ${String(raw.version)} isn’t supported; this pane reads version 1.` }
  }

  if (raw.items !== undefined && !Array.isArray(raw.items)) {
    return { reason: '"items" must be a list.' }
  }

  if (raw.summary !== undefined && !Array.isArray(raw.summary)) {
    return { reason: '"summary" must be a list.' }
  }

  const usage = checkUsage(raw.usage)
  if (usage !== undefined) {
    return { reason: usage }
  }

  const items = (raw.items ?? []) as unknown[]
  for (const [index, item] of items.entries()) {
    if (!isObject(item)) {
      return { reason: `Item ${index + 1} isn’t an object.` }
    }

    if (!isStatus(item.status)) {
      return {
        reason: `Item ${index + 1} has status ${JSON.stringify(item.status)}; use in_progress, queued, waiting or done.`,
      }
    }
  }

  return { raw }
}

/** Reads the file's text into the pane's view of it. */
export const parseChecklist = (source: string): Loaded => {
  if (source.trim() === '') {
    return { kind: 'missing' }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(source)
  } catch (error) {
    return { kind: 'invalid', reason: `The JSON doesn’t parse: ${error instanceof Error ? error.message : String(error)}` }
  }

  const checked = checkRaw(parsed)
  if ('reason' in checked) {
    return { kind: 'invalid', reason: checked.reason }
  }

  return { kind: 'ok', list: normalize(checked.raw) }
}

export const normalize = (raw: Json): Checklist => ({
  project: text(raw.project),
  owner: text(raw.owner),
  updated: text(raw.updated),
  summary: ((raw.summary ?? []) as unknown[]).filter(isObject).map(pair => ({
    label: text(pair.label),
    value: text(pair.value),
  })),
  items: ((raw.items ?? []) as Json[]).map(item => ({
    status: item.status as Status,
    id: text(item.id),
    title: text(item.title),
    description: text(item.description),
    detail: text(item.detail),
    progress: clampProgress(item.progress),
    eta: typeof item.eta === 'string' ? item.eta.trim() : '',
  })),
  usage: normalizeUsage(raw.usage),
})

// ---------------------------------------------------------------- grouping

export type Group = {
  status: Status
  label: string
  note: string
  items: Item[]
}

export const groupItems = (list: Checklist): Group[] => {
  const of = (status: Status) => list.items.filter(item => item.status === status)
  const owner = list.owner.trim()

  return [
    { status: 'in_progress', label: 'In progress', note: '', items: of('in_progress') },
    { status: 'queued', label: 'Queued', note: 'starts on its own, in order', items: of('queued') },
    { status: 'waiting', label: owner === '' ? 'Waiting on you' : `Waiting on ${owner}`, note: '', items: of('waiting') },
    { status: 'done', label: 'Done', note: '', items: of('done') },
  ]
}

export const STATUS_LABEL: Record<Status, string> = {
  in_progress: 'In progress',
  queued: 'Queued',
  waiting: 'Waiting',
  done: 'Done',
}

/** The word beside the symbol in the table's Status column. */
export const SHORT_LABEL: Record<Status, string> = {
  in_progress: 'Working',
  queued: 'Queued',
  waiting: 'Waiting',
  done: 'Done',
}

// One shape per status, so the four tell apart without color. All four are
// geometric or dingbat glyphs with no emoji form, so macOS draws them as text.
export const STATUS_SYMBOL: Record<Status, string> = {
  in_progress: '◐',
  queued: '○',
  waiting: '◆',
  done: '✓',
}

// ---------------------------------------------------------------- time

const isSameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()

/** `Updated 5:20 PM` today, `Updated Nov 29, 5:20 PM` on another day, empty when unreadable. */
export const formatUpdated = (updated: string, now: Date): string => {
  const date = new Date(updated)
  if (updated === '' || Number.isNaN(date.getTime())) {
    return ''
  }

  const day = isSameDay(date, now) ? '' : `${MONTHS[date.getMonth()]} ${date.getDate()}, `

  return `Updated ${day}${formatClock(date)}`
}

// ---------------------------------------------------------------- text summary

export const summaryText = (loaded: Loaded, now: Date): string => {
  if (loaded.kind === 'missing') {
    return `No ${FILE_NAME} in this project yet.`
  }

  if (loaded.kind === 'invalid') {
    return `Can’t read ${FILE_NAME}: ${loaded.reason}`
  }

  const { list } = loaded
  const updated = formatUpdated(list.updated, now)
  const lines = [[list.project || 'Checklist', updated].filter(Boolean).join(', ')]
  if (list.summary.length > 0) {
    lines.push(list.summary.map(pair => `${pair.label}: ${pair.value}`).join(' | '))
  }

  for (const group of groupItems(list)) {
    if (group.items.length === 0) {
      continue
    }

    lines.push('', `${STATUS_SYMBOL[group.status]} ${group.label} (${group.items.length})`)
    if (group.status === 'done') {
      continue
    }

    for (const item of group.items) {
      const id = item.id === '' ? '' : `${item.id}. `
      const progress = item.status === 'in_progress' && item.progress !== null ? `, ${item.progress}%` : ''
      const detail = item.detail === '' ? '' : `: ${item.detail}`
      const eta = etaLine(showEta(item.eta, now))
      lines.push(`- ${id}${item.title}${detail}${progress}${eta === '' ? '' : `, ETA ${eta}`}`)
      if (item.description.trim() !== '') {
        lines.push(`  ${item.description.trim().replace(/\s*\n\s*/g, ' ')}`)
      }
    }
  }

  if (list.usage !== null) {
    lines.push('', ...usageText(list.usage, list.usage.now.date || localDate(now)))
  }

  return lines.join('\n')
}

// ---------------------------------------------------------------- edits

export type Operation = UsageOperation & {
  op: 'set' | 'add' | 'remove' | 'summary' | 'usage'
  match?: string
  status?: string
  progress?: number | null
  eta?: string | null
  detail?: string
  description?: string
  title?: string
  id?: string
  label?: string
  value?: string | null
}

export class EditError extends Error {}

const findItem = (items: Json[], match: string | undefined): number => {
  const wanted = (match ?? '').trim()
  if (wanted === '') {
    throw new EditError('"match" is required: the item’s id or title.')
  }

  const byId = items.findIndex(item => text(item.id) !== '' && text(item.id) === wanted)
  if (byId >= 0) {
    return byId
  }

  const lower = wanted.toLowerCase()
  const exact = items.flatMap((item, index) => (text(item.title).trim().toLowerCase() === lower ? [index] : []))
  if (exact.length === 1) {
    return exact[0] as number
  }

  const partial =
    exact.length > 1
      ? exact
      : items.flatMap((item, index) => (text(item.title).toLowerCase().includes(lower) ? [index] : []))
  if (partial.length === 1) {
    return partial[0] as number
  }

  if (partial.length === 0) {
    throw new EditError(`No item matches "${wanted}".`)
  }

  const names = partial.map(index => `"${text(items[index]?.title)}"`).join(', ')
  throw new EditError(`"${wanted}" matches more than one item: ${names}. Use the id or the full title.`)
}

// Where an item of `status` goes so the file stays grouped: a new done item at
// the top of the done block (newest first), anything else after the last item
// of its own status, or before the first item of a later group.
const placeFor = (items: Json[], status: Status): number => {
  if (status === 'done') {
    const firstDone = items.findIndex(item => item.status === 'done')

    return firstDone < 0 ? items.length : firstDone
  }

  const rank = STATUSES.indexOf(status)
  let place = -1
  for (const [index, item] of items.entries()) {
    const itemRank = STATUSES.indexOf(item.status as Status)
    if (itemRank <= rank) {
      place = index
    }
  }

  if (place >= 0) {
    return place + 1
  }

  const later = items.findIndex(item => STATUSES.indexOf(item.status as Status) > rank)

  return later < 0 ? items.length : later
}

const statusOf = (value: string | undefined): Status => {
  if (!isStatus(value)) {
    throw new EditError(`Status ${JSON.stringify(value)} isn’t one of in_progress, queued, waiting, done.`)
  }

  return value
}

const progressOf = (value: unknown): number | null => {
  if (value === null) {
    return null
  }

  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new EditError('"progress" must be a number from 0 to 100, or null.')
  }

  return clampProgress(value)
}

// Sets or clears the item's eta. A done item has none: `doneAt` says when it
// finished, so marking one done clears it.
const setEta = (item: Json, operation: Operation, updated: string) => {
  let eta: string | null = null
  if (operation.eta !== undefined) {
    try {
      eta = parseEta(operation.eta, new Date(updated))
    } catch (error) {
      throw error instanceof EtaError ? new EditError(error.message) : error
    }
  }

  if (eta !== null && item.status === 'done') {
    throw new EditError(`"${text(item.title)}" is done, so it can’t have an "eta".`)
  }

  if (eta !== null) {
    item.eta = eta
  } else if (operation.eta !== undefined || operation.status === 'done') {
    delete item.eta
  }
}

/**
 * Applies the operations to a copy of the raw file object, keeping every key
 * the operations don't touch, and returns it with one line per change. An item
 * that becomes done gets `doneAt`, the time of this write, and loses it when
 * it's reopened: session-kit's checklist renderer files done items by that day.
 */
export const applyOperations = (
  source: Json,
  operations: readonly Operation[],
  updated: string,
): { raw: Json; changes: string[] } => {
  const raw: Json = JSON.parse(JSON.stringify(source))
  const items = (Array.isArray(raw.items) ? raw.items : []) as Json[]
  const summary = (Array.isArray(raw.summary) ? raw.summary : []) as Json[]
  const changes: string[] = []

  for (const operation of operations) {
    switch (operation.op) {
      case 'set': {
        const index = findItem(items, operation.match)
        const item = items[index] as Json
        const oldStatus = item.status
        const wasDone = oldStatus === 'done'
        if (operation.status !== undefined) {
          item.status = statusOf(operation.status)
        }

        if (operation.progress !== undefined) {
          item.progress = progressOf(operation.progress)
        } else if (item.status === 'done' && !wasDone) {
          item.progress = 100
        }

        if (operation.detail !== undefined) {
          item.detail = operation.detail
        }

        if (operation.title !== undefined) {
          item.title = operation.title
        }

        if (operation.description !== undefined) {
          item.description = operation.description
        }

        if (operation.id !== undefined) {
          item.id = operation.id
        }

        setEta(item, operation, updated)

        if (item.status === 'done' && !wasDone) {
          item.doneAt = updated
        } else if (item.status !== 'done') {
          delete item.doneAt
        }

        if (item.status !== oldStatus) {
          // A status change moves the item into its group's block.
          items.splice(index, 1)
          items.splice(placeFor(items, item.status as Status), 0, item)
        }

        changes.push(`Updated "${text(item.title)}" (${String(item.status)}).`)
        break
      }

      case 'add': {
        const title = (operation.title ?? '').trim()
        if (title === '') {
          throw new EditError('"title" is required to add an item.')
        }

        const status = statusOf(operation.status ?? 'queued')
        const progress =
          operation.progress !== undefined ? progressOf(operation.progress) : status === 'done' ? 100 : status === 'in_progress' ? 0 : null
        const item: Json = {
          status,
          id: operation.id ?? '',
          title,
          description: operation.description ?? '',
          detail: operation.detail ?? '',
          progress,
        }
        setEta(item, operation, updated)
        if (status === 'done') {
          item.doneAt = updated
        }

        items.splice(placeFor(items, status), 0, item)
        changes.push(`Added "${title}" (${status}).`)
        break
      }

      case 'remove': {
        const index = findItem(items, operation.match)
        const [item] = items.splice(index, 1)
        changes.push(`Removed "${text(item?.title)}".`)
        break
      }

      case 'summary': {
        const label = (operation.label ?? '').trim()
        if (label === '') {
          throw new EditError('"label" is required for a summary value.')
        }

        const index = summary.findIndex(pair => text(pair.label).toLowerCase() === label.toLowerCase())
        if (operation.value === null || operation.value === undefined || operation.value === '') {
          if (index >= 0) {
            summary.splice(index, 1)
            changes.push(`Removed summary "${label}".`)
          }
        } else if (index >= 0) {
          ;(summary[index] as Json).value = operation.value
          changes.push(`Set summary "${label}" to "${operation.value}".`)
        } else {
          summary.push({ label, value: operation.value })
          changes.push(`Added summary "${label}": "${operation.value}".`)
        }

        break
      }

      case 'usage': {
        try {
          changes.push(...applyUsage(raw, operation))
        } catch (error) {
          throw error instanceof UsageError ? new EditError(error.message) : error
        }

        break
      }

      default:
        throw new EditError(`Unknown op ${JSON.stringify((operation as { op?: unknown }).op)}; use set, add, remove, summary or usage.`)
    }
  }

  raw.items = items
  raw.summary = summary
  if (changes.length > 0) {
    raw.updated = updated
  }

  return { raw, changes }
}

/** A new file's object, keys in the schema's order. */
export const emptyRaw = (project: string, updated: string): Json => ({
  version: 1,
  project,
  owner: '',
  updated,
  summary: [],
  items: [],
})

/** Writes the object with the schema's key order first, two-space indent. */
export const serialize = (raw: Json): string => {
  const order = ['version', 'project', 'owner', 'updated', 'summary', 'items']
  const ordered: Json = {}
  for (const key of order) {
    if (key in raw) {
      ordered[key] = raw[key]
    }
  }

  for (const [key, value] of Object.entries(raw)) {
    if (!(key in ordered)) {
      ordered[key] = value
    }
  }

  return `${JSON.stringify(ordered, null, 2)}\n`
}
