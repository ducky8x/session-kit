export type Status = 'in_progress' | 'queued' | 'waiting' | 'done'

export type Item = {
  status: Status
  id: string
  title: string
  /** A sentence or two on what the task is; empty when the file has none. */
  description: string
  /** Where it runs or what it waits for: a branch, a start time, a commit. */
  detail: string
  progress: number | null
  /** When it's expected to be finished: an ISO time or a short text; empty when there's none. */
  eta: string
}

export type SummaryPair = { label: string; value: string }

/** One day of the usage week. Percents are of the weekly limit. */
export type UsageDay = {
  date: string
  /** The weekly percent when the day began. */
  start: number | null
  /** The weekly percent when it ended, or now for today. */
  end: number | null
  /** The weekly percent to stop at that day. */
  cap: number | null
  planned: boolean
  note: string
}

export type Usage = {
  title: string
  /** When the weekly limit resets, as an ISO time; empty when unknown. */
  resets: string
  now: { date: string; weekly: number | null }
  days: UsageDay[]
}

export type Checklist = {
  project: string
  owner: string
  updated: string
  summary: SummaryPair[]
  items: Item[]
  /** The weekly usage block; null when the file has none. */
  usage: Usage | null
}

export type Loaded =
  | { kind: 'missing' }
  | { kind: 'invalid'; reason: string }
  | { kind: 'ok'; list: Checklist }

declare module 'claude-code' {
  interface PluginState {
    'checklist-pane': {
      loaded: Shaped<Loaded>
      isDoneOpen: boolean
      /** The open items' ETAs as last shown, so the pane redraws when one's text changes. */
      etas: string
    }
  }
}
