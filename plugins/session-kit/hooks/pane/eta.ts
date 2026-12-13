// An item's `eta`: when it's expected to be finished. In the file it's an ISO
// time with an offset, or a short text for an item that can't have a clock
// time yet, such as `2 h after your OK`. No engine calls here.

import type { Item } from '../../types'
import { MONTHS, formatClock, isoLocal, shortClock } from './time'
import { WEEKDAYS } from './usage'

export const MAX_ETA_TEXT = 24

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS

// ---------------------------------------------------------------- reading

const ISO = /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})?$/i

/** The ISO time's date, or null when it isn't one or names no real day. */
const isoDate = (value: string): { date: Date; hasOffset: boolean } | null => {
  const match = ISO.exec(value)
  if (match === null) {
    return null
  }

  const [, year, month, day, offset] = match
  const date = new Date(value)
  // Date rolls February 30 over into March, so check the day exists.
  const lastDay = new Date(Date.UTC(Number(year), Number(month), 0)).getUTCDate()

  return Number.isNaN(date.getTime()) || Number(day) > lastDay ? null : { date, hasOffset: offset !== undefined }
}

const DURATION = /^(?:(\d+)d)? ?(?:(\d+)h)? ?(?:(\d+)m)?$/i

// Text made only of these and numbers is a time someone meant to be read.
const TIME_WORD =
  /^(?:\d+|[tz]|am|pm|in|at|by|on|next|today|tonight|tomorrow|noon|midnight|s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|d|days?|w|weeks?|mon|monday|tue|tues|tuesday|wed|wednesday|thu|thurs|thursday|fri|friday|sat|saturday|sun|sunday|jan|january|feb|february|mar|march|apr|april|may|june?|july?|aug|august|sept?|september|oct|october|nov|november|dec|december)$/i

const looksLikeTime = (value: string): boolean => {
  if (/^\d{4}-\d/.test(value)) {
    return true
  }

  const words = value.match(/\p{L}+|\d+/gu) ?? []

  return words.length > 0 && words.every(word => TIME_WORD.test(word))
}

export class EtaError extends Error {}

/**
 * What the tool was given, as the file stores it: an ISO time as it is, a
 * duration as the ISO time that long after `now`, a short text, or null to
 * clear it.
 */
export const parseEta = (value: unknown, now: Date): string | null => {
  if (value === null) {
    return null
  }

  if (typeof value !== 'string') {
    throw new EtaError('"eta" must be an ISO time, a duration such as 45m, a short text, or null.')
  }

  const eta = value.replace(/\s+/g, ' ').trim()
  if (eta === '') {
    return null
  }

  if (isoDate(eta)?.hasOffset === true) {
    return eta
  }

  const duration = DURATION.exec(eta)
  if (duration !== null) {
    const [days, hours, minutes] = duration.slice(1).map(part => Number(part ?? 0)) as [number, number, number]
    const length = days * DAY_MS + hours * HOUR_MS + minutes * MINUTE_MS
    if (length === 0) {
      throw new EtaError(`"eta" ${JSON.stringify(eta)} must be longer than zero.`)
    }

    const date = new Date(now.getTime() + length)
    if (Number.isNaN(date.getTime()) || date.getFullYear() > 9999) {
      throw new EtaError(`"eta" ${JSON.stringify(eta)} is too far away.`)
    }

    return isoLocal(date)
  }

  if (looksLikeTime(eta)) {
    throw new EtaError(
      `"eta" ${JSON.stringify(eta)} can’t be read as a time. Use an ISO time with its offset (2026-12-01T14:00:00-08:00), a duration from now (45m, 2h, 1h30m, 2d), or a text that says what it waits for (2 h after your OK).`,
    )
  }

  if ([...eta].length > MAX_ETA_TEXT) {
    throw new EtaError(`"eta" text can have ${MAX_ETA_TEXT} characters at most; ${JSON.stringify(eta)} has ${[...eta].length}.`)
  }

  return eta
}

// ---------------------------------------------------------------- showing

/** `note` is the muted part: the time left, or for a late item when it was due. */
export type ShownEta =
  | { kind: 'none' }
  | { kind: 'text'; text: string }
  | { kind: 'time'; text: string; note: string; isLate: boolean }

const dayNumber = (date: Date) => Math.round(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS)

/** `10:45 AM` today, `Wed 2 PM` less than a week away, `Dec 19` beyond that. */
const formatWhen = (date: Date, now: Date): string => {
  const days = Math.abs(dayNumber(date) - dayNumber(now))
  if (days === 0) {
    return formatClock(date)
  }

  return days < 7 ? `${WEEKDAYS[date.getDay()]} ${shortClock(date)}` : `${MONTHS[date.getMonth()]} ${date.getDate()}`
}

/** `in 40 min`, `in 1.5 h`, `in 5 h`, `in 2 days`. */
const formatLeft = (ms: number): string => {
  const minutes = Math.max(1, Math.round(ms / MINUTE_MS))
  if (minutes < 60) {
    return `in ${minutes} min`
  }

  const hours = minutes / 60
  if (hours < 36) {
    return `in ${hours < 3 ? Math.round(hours * 2) / 2 : Math.round(hours)} h`
  }

  return `in ${Math.round(hours / 24)} days`
}

/** An open item's eta as the pane shows it at `now`. */
export const showEta = (eta: string, now: Date): ShownEta => {
  const value = eta.trim()
  if (value === '') {
    return { kind: 'none' }
  }

  const date = isoDate(value)?.date
  if (date === undefined) {
    return { kind: 'text', text: value }
  }

  const left = date.getTime() - now.getTime()
  const when = formatWhen(date, now)

  return left <= 0
    ? { kind: 'time', text: 'late', note: `was ${when}`, isLate: true }
    : { kind: 'time', text: when, note: formatLeft(left), isLate: false }
}

/** The eta on one line: `10:45 AM (in 40 min)`, `late (was 9:10 AM)`, or its text. */
export const etaLine = (shown: ShownEta): string =>
  shown.kind === 'none' ? '' : shown.kind === 'text' ? shown.text : `${shown.text} (${shown.note})`

/** Whether any row shows an ETA; done items show none. */
export const hasEta = (items: readonly Item[]): boolean => items.some(item => item.status !== 'done' && item.eta !== '')

/** Every ETA on show, as one string: it changes when one of them reads differently. */
export const etaTexts = (items: readonly Item[], now: Date): string =>
  items
    .filter(item => item.status !== 'done')
    .map(item => etaLine(showEta(item.eta, now)))
    .join('\n')
