// The weekly usage block: parsing, the day math and the `usage` edit. No
// engine calls, like checklist.ts.

import type { Usage, UsageDay } from '../types'

type Json = Record<string, unknown>

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const text = (value: unknown): string =>
  typeof value === 'string' ? value : typeof value === 'number' ? String(value) : ''

const num = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null

const DATE = /^\d{4}-\d{2}-\d{2}$/

export const DEFAULT_TITLE = 'Weekly usage'

/** Why the file's `usage` can't be used, or undefined when it can (or is absent). */
export const checkUsage = (value: unknown): string | undefined => {
  if (value === undefined || value === null) {
    return undefined
  }

  if (!isObject(value)) {
    return '"usage" must be an object.'
  }

  if (value.days !== undefined && !Array.isArray(value.days)) {
    return '"usage.days" must be a list.'
  }

  if (value.now !== undefined && value.now !== null && !isObject(value.now)) {
    return '"usage.now" must be an object.'
  }

  return undefined
}

/** The pane's view of `usage`: null when the file has none. Days without a date are dropped. */
export const normalizeUsage = (value: unknown): Usage | null => {
  if (!isObject(value)) {
    return null
  }

  const now = isObject(value.now) ? value.now : {}
  const days: UsageDay[] = ((Array.isArray(value.days) ? value.days : []) as unknown[])
    .filter(isObject)
    .filter(day => DATE.test(text(day.date)))
    .map(day => ({
      date: text(day.date),
      start: num(day.start),
      end: num(day.end),
      cap: num(day.cap),
      planned: day.planned === true,
      note: text(day.note).trim(),
    }))
    .sort((a, b) => a.date.localeCompare(b.date))

  return {
    title: text(value.title).trim() || DEFAULT_TITLE,
    resets: text(value.resets),
    now: { date: DATE.test(text(now.date)) ? text(now.date) : '', weekly: num(now.weekly) },
    days,
  }
}

// ---------------------------------------------------------------- the days

export type DayKind = 'past' | 'today' | 'planned'

export type CalendarDay = {
  date: string
  /** Day of the month, 1 to 31. */
  day: number
  /** 0 for January. */
  month: number
  /** 0 for Sunday. */
  weekday: number
  kind: DayKind
  /** Points used that day: end minus start. */
  used: number | null
  /** The weekly percent at the day's end, or now for today. */
  weekly: number | null
  /** The weekly percent to stop at that day. */
  cap: number | null
  /** Points the day may use: its cap minus where it, or the day before, stood. */
  budget: number | null
  note: string
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
export const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

/** `2026-12-02` for the machine's local day. */
export const localDate = (date: Date): string =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`

const parts = (date: string) => {
  const at = new Date(`${date}T12:00:00Z`)

  return { day: at.getUTCDate(), month: at.getUTCMonth(), weekday: at.getUTCDay(), time: at.getTime() }
}

const round = (value: number) => Math.round(value * 10) / 10

/** Points as `+16`, one decimal at most. */
export const points = (value: number): string => `${value < 0 ? '−' : '+'}${round(Math.abs(value))}`

/** A percent, one decimal at most. */
export const percent = (value: number): string => `${round(value)}%`

/** `Dec 2`, or `2` when `isShort`. */
export const dayLabel = (day: CalendarDay, isShort = false): string =>
  isShort ? String(day.day) : `${MONTHS[day.month]} ${day.day}`

/**
 * The usage days with their kind and points worked out. `today` is the
 * usage's own `now.date`, else the local day.
 */
export const usageDays = (usage: Usage, today: string): CalendarDay[] => {
  const days: CalendarDay[] = []

  for (const day of usage.days) {
    const kind: DayKind =
      day.date === today ? 'today' : day.planned || (day.date > today && day.end === null) ? 'planned' : 'past'
    const prev = days[days.length - 1]
    const used = kind !== 'planned' && day.start !== null && day.end !== null ? day.end - day.start : null

    // Where the day starts from, for its budget: its own start once it has
    // one; for a planned day, the day before's cap if planned, else its end,
    // raised to its cap while that day is still running.
    let base: number | null = kind === 'planned' ? null : day.start
    if (base === null && prev !== undefined) {
      base =
        prev.kind === 'planned'
          ? prev.cap
          : prev.kind === 'today' && prev.cap !== null && prev.weekly !== null
            ? Math.max(prev.cap, prev.weekly)
            : (prev.weekly ?? prev.cap)
    }

    const budget = day.cap === null ? null : Math.max(0, day.cap - (base ?? 0))
    const { day: date, month, weekday } = parts(day.date)
    days.push({
      date: day.date,
      day: date,
      month,
      weekday,
      kind,
      used,
      weekly: day.end,
      cap: day.cap,
      budget,
      note: day.note,
    })
  }

  return days
}

/** The days in Sunday-to-Saturday rows, with null where the week has no data. */
export const calendarWeeks = (days: readonly CalendarDay[]): (CalendarDay | null)[][] => {
  const first = days[0]
  if (first === undefined) {
    return []
  }

  const byDate = new Map(days.map(day => [day.date, day]))
  const last = days[days.length - 1] as CalendarDay
  const DAY_MS = 86_400_000
  const startMs = parts(first.date).time - first.weekday * DAY_MS
  const endMs = parts(last.date).time + (6 - last.weekday) * DAY_MS
  const weeks: (CalendarDay | null)[][] = []

  for (let ms = startMs; ms <= endMs; ms += 7 * DAY_MS) {
    const week: (CalendarDay | null)[] = []
    for (let offset = 0; offset < 7; offset += 1) {
      const date = new Date(ms + offset * DAY_MS).toISOString().slice(0, 10)
      week.push(byDate.get(date) ?? null)
    }

    weeks.push(week)
  }

  return weeks
}

const clock = (date: Date): string => {
  const hours = date.getHours()
  const minutes = date.getMinutes()
  const hour12 = hours % 12 === 0 ? 12 : hours % 12

  return `${hour12}${minutes === 0 ? '' : `:${String(minutes).padStart(2, '0')}`} ${hours < 12 ? 'AM' : 'PM'}`
}

/** `Now 68% · resets Sat 10 PM`, with either part left out when the file lacks it. */
export const usageFooter = (usage: Usage): string => {
  const reset = new Date(usage.resets)
  const shown = [
    usage.now.weekly === null ? '' : `Now ${percent(usage.now.weekly)}`,
    usage.resets === '' || Number.isNaN(reset.getTime()) ? '' : `resets ${WEEKDAYS[reset.getDay()]} ${clock(reset)}`,
  ].filter(Boolean)

  return shown.join(' · ')
}

/** What a planned day shows: `budget +12, stop at 80%`. */
export const plannedText = (day: CalendarDay): string =>
  [day.budget === null ? '' : `budget ${points(day.budget)}`, day.cap === null ? '' : `stop at ${percent(day.cap)}`]
    .filter(Boolean)
    .join(', ') || 'planned'

/** The usage block as text lines, for the /checklist reply. */
export const usageText = (usage: Usage, today: string): string[] => {
  const lines = [usage.title]
  for (const day of usageDays(usage, today)) {
    const name = `${WEEKDAYS[day.weekday]} ${dayLabel(day)}`
    const body =
      day.kind === 'planned'
        ? plannedText(day)
        : [day.used === null ? '' : points(day.used), day.weekly === null ? '' : `to ${percent(day.weekly)}`, day.cap === null ? '' : `cap ${percent(day.cap)}`]
            .filter(Boolean)
            .join(', ')
    const note = day.note === '' ? '' : ` (${day.note})`
    lines.push(`- ${name}${day.kind === 'today' ? ', today' : ''}: ${body || 'no data'}${note}`)
  }

  const footer = usageFooter(usage)
  if (footer !== '') {
    lines.push(footer)
  }

  return lines
}

// ---------------------------------------------------------------- the edit

export class UsageError extends Error {}

export type UsageOperation = {
  day?: string
  start?: number | null
  end?: number | null
  cap?: number | null
  note?: string | null
  planned?: boolean | null
  now?: { weekly?: number | null; date?: string | null } | null
  resets?: string | null
  title?: string | null
}

const numberOrNull = (name: string, value: unknown): number | null => {
  if (value === null) {
    return null
  }

  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new UsageError(`"${name}" must be a number (a weekly percent), or null to clear it.`)
  }

  return value
}

/**
 * Applies one `usage` operation to the raw file object in place and returns
 * a line per change. Keys it doesn't touch stay as they are.
 */
export const applyUsage = (raw: Json, operation: UsageOperation): string[] => {
  const changes: string[] = []
  const dayFields = (['start', 'end', 'cap', 'note', 'planned'] as const).filter(key => operation[key] !== undefined)
  const hasDay = operation.day !== undefined && operation.day !== ''
  if (!hasDay && dayFields.length > 0) {
    throw new UsageError(`"day" (YYYY-MM-DD) is required to set ${dayFields.join(', ')}.`)
  }

  if (!hasDay && operation.now === undefined && operation.resets === undefined && operation.title === undefined) {
    throw new UsageError('A usage operation needs "day", "now", "resets" or "title".')
  }

  if (hasDay && !DATE.test(operation.day ?? '')) {
    throw new UsageError(`"day" must be a date like 2026-12-02, not ${JSON.stringify(operation.day)}.`)
  }

  if (operation.now?.date !== undefined && operation.now.date !== null && operation.now.date !== '' && !DATE.test(operation.now.date)) {
    throw new UsageError(`"now.date" must be a date like 2026-12-02, not ${JSON.stringify(operation.now.date)}.`)
  }

  if (typeof operation.resets === 'string' && operation.resets !== '' && Number.isNaN(new Date(operation.resets).getTime())) {
    throw new UsageError(`"resets" must be an ISO time, such as 2026-12-05T22:00:00-08:00.`)
  }

  const usage: Json = isObject(raw.usage) ? raw.usage : { title: DEFAULT_TITLE }
  raw.usage = usage

  if (operation.title !== undefined) {
    usage.title = (operation.title ?? '').trim() || DEFAULT_TITLE
    changes.push(`Set the usage title to "${String(usage.title)}".`)
  }

  if (operation.resets !== undefined) {
    if (operation.resets === null || operation.resets === '') {
      delete usage.resets
      changes.push('Cleared the usage reset time.')
    } else {
      usage.resets = operation.resets
      changes.push(`Set the usage reset time to ${operation.resets}.`)
    }
  }

  if (operation.now !== undefined && operation.now !== null) {
    const now: Json = isObject(usage.now) ? usage.now : {}
    usage.now = now
    if (operation.now.date !== undefined) {
      if (operation.now.date === null || operation.now.date === '') {
        delete now.date
      } else {
        now.date = operation.now.date
      }
    }

    if (operation.now.weekly !== undefined) {
      const weekly = numberOrNull('now.weekly', operation.now.weekly)
      if (weekly === null) {
        delete now.weekly
      } else {
        now.weekly = weekly
      }
    }

    changes.push(`Set usage now to ${[text(now.date), now.weekly === undefined ? '' : `${String(now.weekly)}%`].filter(Boolean).join(', ') || 'nothing'}.`)
  }

  if (hasDay) {
    const date = operation.day as string
    const days = (Array.isArray(usage.days) ? usage.days : []) as Json[]
    usage.days = days
    let entry = days.find(day => isObject(day) && day.date === date)
    const isNew = entry === undefined
    if (entry === undefined) {
      entry = { date }
      const place = days.findIndex(day => isObject(day) && text(day.date) > date)
      days.splice(place < 0 ? days.length : place, 0, entry)
    }

    for (const key of ['start', 'end', 'cap'] as const) {
      if (operation[key] !== undefined) {
        const value = numberOrNull(key, operation[key])
        if (value === null) {
          delete entry[key]
        } else {
          entry[key] = value
        }
      }
    }

    if (operation.planned !== undefined) {
      if (operation.planned === true) {
        entry.planned = true
      } else {
        delete entry.planned
      }
    } else if (operation.start !== undefined || operation.end !== undefined) {
      // A planned day that gets real numbers isn't planned any more.
      delete entry.planned
    }

    if (operation.note !== undefined) {
      const note = (operation.note ?? '').trim()
      if (note === '') {
        delete entry.note
      } else {
        entry.note = note
      }
    }

    changes.push(`${isNew ? 'Added' : 'Updated'} usage for ${date}.`)
  }

  return changes
}
