// The pane's drawing. Colors are the app's theme keys, so the pane follows
// the person's theme in light and dark: `claude` is the app's own accent.

import type { Color, ElementTable, RenderElement, RenderSurface } from 'claude-code'

import type { Checklist, Group, Item, Loaded, Status, Usage } from './checklist'
import { FILE_NAME, SHORT_LABEL, STATUS_LABEL, STATUS_SYMBOL, formatUpdated, groupItems } from './checklist'
import { etaLine, hasEta, showEta } from './eta'
import type { CalendarDay } from './usage'
import { WEEKDAYS, calendarWeeks, dayLabel, localDate, percent, plannedText, points, usageDays, usageFooter } from './usage'

export const HUE: Record<Status, Color> = {
  in_progress: 'claude',
  queued: 'warning',
  waiting: 'error',
  done: 'success',
}

export type PaneView = {
  el: ElementTable
  surface: RenderSurface
  placement: 'dock' | 'inline' | 'widget'
  columns: number
  now: Date
  isDoneOpen: boolean
  toggleDone: () => Promise<unknown>
}

// The table. The element set has no table, so each row is a Box of
// fixed-width cells, with the description cell taking what is left. Widths are
// in character cells, the unit `columns` counts in.
//
// Three layouts by width:
// - wide: Status, #, Task, Description, Where, Progress, ETA
// - medium: the Where text moves to a muted line under the description, and the
//   ETA goes under the progress bar
// - narrow: Status shows its symbol alone, and the task's title, description
//   and Where stack in one cell; the ETA is under the bar here too
//
// When no open item has an ETA, there's no ETA column.
export type Layout = 'wide' | 'medium' | 'narrow'

export const WIDE_FROM = 110
export const MEDIUM_FROM = 80

export const layoutFor = (columns: number): Layout =>
  columns >= WIDE_FROM ? 'wide' : columns >= MEDIUM_FROM ? 'medium' : 'narrow'

const STATUS_WIDTH = Math.max(...Object.values(SHORT_LABEL).map(label => label.length)) + 3
const TASK_WIDTH: Record<Layout, number> = { wide: 24, medium: 20, narrow: 0 }
const WHERE_WIDTH = 20
// With an ETA column, Task and Where give up some width to the description.
const TASK_WIDTH_WITH_ETA = 20
const WHERE_WIDTH_WITH_ETA = 18
// "Wed 12:30 PM".
const ETA_WIDTH = 12
const BAR_CELLS = 6
// The bar, a space and "100%".
const PROGRESS_WIDTH = BAR_CELLS + 6

type Columns = { layout: Layout; idWidth: number; hasEta: boolean; taskWidth: number; whereWidth: number }

const Cell = (view: PaneView, width: number, children: RenderElement | false | undefined): RenderElement => {
  const { Box } = view.el

  return (
    <Box width={width} flexShrink={0} flexDirection="column">
      {children}
    </Box>
  )
}

const Rule = (view: PaneView, color: Color): RenderElement => {
  const { Text } = view.el

  return (
    <Text mono color={color} wrap="clip">
      {'─'.repeat(Math.max(1, view.columns))}
    </Text>
  )
}

const StatusCell = (view: PaneView, status: Status, layout: Layout): RenderElement => {
  const { Text } = view.el
  const hue = HUE[status]

  if (layout === 'narrow') {
    return Cell(view, 2, <Text color={hue}>{STATUS_SYMBOL[status]}</Text>)
  }

  return Cell(
    view,
    STATUS_WIDTH,
    <Text color={hue}>
      {STATUS_SYMBOL[status]}{' '}
      <Text size="footnote" weight="medium">
        {SHORT_LABEL[status]}
      </Text>
    </Text>,
  )
}

const ProgressText = (view: PaneView, item: Item): RenderElement | false => {
  const { Text } = view.el

  if (item.status === 'done') {
    return (
      <Text dimColor size="footnote" tabular>
        100%
      </Text>
    )
  }

  if (item.status !== 'in_progress') {
    return false
  }

  const percent = item.progress ?? 0
  // Some fill once work has started, and a gap until it is finished.
  const filled = Math.min(BAR_CELLS - (percent < 100 ? 1 : 0), Math.max(percent > 0 ? 1 : 0, Math.round((percent / 100) * BAR_CELLS)))

  return (
    <Text>
      <Text mono color={HUE.in_progress}>
        {'━'.repeat(filled)}
      </Text>
      <Text mono color="subtle">
        {'━'.repeat(BAR_CELLS - filled)}
      </Text>{' '}
      <Text dimColor size="footnote" tabular>
        {`${percent}%`}
      </Text>
    </Text>
  )
}

// The time with what's left of it in muted text below, `late` with when it was
// due, or the text as it is.
const EtaText = (view: PaneView, item: Item): RenderElement | false => {
  const { Box, Text } = view.el
  const shown = item.status === 'done' ? { kind: 'none' as const } : showEta(item.eta, view.now)

  if (shown.kind === 'none') {
    return false
  }

  if (shown.kind === 'text') {
    return <Text size="footnote">{shown.text}</Text>
  }

  return (
    <Box flexDirection="column">
      <Text size="footnote" tabular color={shown.isLate ? 'warning' : undefined} weight={shown.isLate ? 'semibold' : undefined}>
        {shown.text}
      </Text>
      <Text dimColor size="caption" tabular>
        {shown.note}
      </Text>
    </Box>
  )
}

const Row = (view: PaneView, item: Item, key: string, columns: Columns): RenderElement => {
  const { Box, Text } = view.el
  const { layout, idWidth, taskWidth, whereWidth } = columns
  const isDone = item.status === 'done'
  const description = item.description.trim()

  const title = (
    <Text weight="semibold" dimColor={isDone}>
      {item.title}
    </Text>
  )
  const about = description !== '' && <Text dimColor={isDone}>{description}</Text>
  const where = item.detail !== '' && (
    <Text dimColor size="footnote">
      {item.detail}
    </Text>
  )

  return (
    <Box key={key} flexDirection="row" columnGap="md" alignItems="flex-start">
      {StatusCell(view, item.status, layout)}
      {idWidth > 0 &&
        Cell(
          view,
          idWidth,
          <Text dimColor mono tabular>
            {item.id}
          </Text>,
        )}
      {layout !== 'narrow' && Cell(view, taskWidth, title)}
      <Box flexDirection="column" flexGrow={1} flexShrink={1} minWidth={0} rowGap="xs">
        {layout === 'narrow' && title}
        {about}
        {layout !== 'wide' && where}
      </Box>
      {layout === 'wide' && Cell(view, whereWidth, where)}
      <Box key={`progress-eta-${key}`} width={PROGRESS_WIDTH} flexShrink={0} flexDirection="column">
        {ProgressText(view, item)}
        {layout !== 'wide' && EtaText(view, item)}
      </Box>
      {layout === 'wide' && columns.hasEta && Cell(view, ETA_WIDTH, EtaText(view, item))}
    </Box>
  )
}

const HeadRow = (view: PaneView, columns: Columns): RenderElement => {
  const { Box, Text } = view.el
  const { layout, idWidth, taskWidth, whereWidth } = columns
  const label = (words: string) => (
    <Text dimColor size="caption" weight="medium">
      {words}
    </Text>
  )

  return (
    <Box key="table-head" flexDirection="row" columnGap="md">
      {Cell(view, layout === 'narrow' ? 2 : STATUS_WIDTH, layout !== 'narrow' && label('Status'))}
      {idWidth > 0 && Cell(view, idWidth, label('#'))}
      {layout !== 'narrow' && Cell(view, taskWidth, label('Task'))}
      <Box flexGrow={1} flexShrink={1} minWidth={0}>
        {label(layout === 'narrow' ? 'Task' : 'Description')}
      </Box>
      {layout === 'wide' && Cell(view, whereWidth, label('Where / waits for'))}
      {Cell(view, PROGRESS_WIDTH, label(columns.hasEta && layout !== 'wide' ? 'Progress/ETA' : 'Progress'))}
      {layout === 'wide' && columns.hasEta && Cell(view, ETA_WIDTH, label('ETA'))}
    </Box>
  )
}

// A group's header row: its symbol, name and count, with room above it to set
// it off from the group before.
const GroupRow = (view: PaneView, group: Group, isFirst: boolean): RenderElement => {
  const { Box, Button, Text } = view.el
  const hue = HUE[group.status]
  const count = String(group.items.length)
  const symbol = <Text color={hue}>{STATUS_SYMBOL[group.status]}</Text>
  const above = isFirst ? 'xs' : 'md'

  if (group.status === 'done') {
    return (
      <Box flexDirection="row" paddingTop={above}>
        <Button key="toggle-done" plain onPress={view.toggleDone}>
          {symbol}{' '}
          <Text weight="semibold" size="footnote" color={hue}>
            {group.label}
          </Text>{' '}
          <Text dimColor size="footnote" tabular>
            {count}
          </Text>{' '}
          <Text dimColor size="footnote">
            {view.isDoneOpen ? 'Hide' : 'Show'}
          </Text>
        </Button>
      </Box>
    )
  }

  return (
    <Box key={`group-${group.status}`} flexDirection="row" columnGap="xs" flexWrap="wrap" paddingTop={above}>
      {symbol}
      <Text weight="semibold" size="footnote" color={hue}>
        {group.label}
      </Text>
      <Text dimColor size="footnote" tabular>
        {count}
      </Text>
      {group.note !== '' && (
        <Text dimColor size="footnote">
          {group.note}
        </Text>
      )}
    </Box>
  )
}

const Table = (view: PaneView, list: Checklist, groups: Group[]): RenderElement => {
  const { Box } = view.el
  const layout = layoutFor(view.columns)
  const longestId = Math.max(0, ...list.items.map(item => item.id.length))
  const isWithEta = hasEta(list.items)
  const isSqueezed = isWithEta && layout === 'wide'
  const columns: Columns = {
    layout,
    idWidth: longestId === 0 ? 0 : Math.max(2, longestId + 1),
    hasEta: isWithEta,
    taskWidth: isSqueezed ? TASK_WIDTH_WITH_ETA : TASK_WIDTH[layout],
    whereWidth: isSqueezed ? WHERE_WIDTH_WITH_ETA : WHERE_WIDTH,
  }

  return (
    <Box flexDirection="column">
      {HeadRow(view, columns)}
      {Rule(view, 'inactive')}
      {groups.map((group, index) => (
        <Box key={`block-${group.status}`} flexDirection="column" rowGap="xs">
          {GroupRow(view, group, index === 0)}
          {(group.status !== 'done' || view.isDoneOpen) &&
            group.items.flatMap((item, index) => [
              Rule(view, 'subtle'),
              Row(view, item, `row-${group.status}-${index}`, columns),
            ])}
        </Box>
      ))}
    </Box>
  )
}

const Header = (view: PaneView, list: Checklist): RenderElement => {
  const { Box, Text } = view.el
  const updated = formatUpdated(list.updated, view.now)

  return (
    <Box flexDirection="column" rowGap="xs">
      <Box flexDirection="row" justifyContent="space-between" alignItems="flex-end" columnGap="sm" flexWrap="wrap">
        <Text size="heading" weight="semibold">
          {list.project === '' ? 'Checklist' : list.project}
        </Text>
        {updated !== '' && (
          <Text key="updated" dimColor size="caption" tabular>
            {updated}
          </Text>
        )}
      </Box>
      {list.summary.length > 0 && (
        <Box flexDirection="row" flexWrap="wrap" columnGap="md" rowGap="xs">
          {list.summary.map(pair => (
            <Text size="caption">
              <Text dimColor>{pair.label}</Text> {pair.value}
            </Text>
          ))}
        </Box>
      )}
    </Box>
  )
}

// ---------------------------------------------------------------- weekly usage

// The usage week as a calendar: Sun to Sat columns, one row per week, a
// cell per day the file has. Below the medium width, a list of days.
const DAY_GAP = 1

// Used against the day's budget: the accent while within it, red past it.
const BudgetBar = (view: PaneView, day: CalendarDay): RenderElement | false => {
  const { Text } = view.el
  if (day.budget === null || day.used === null) {
    return false
  }

  const isOver = day.used > day.budget
  const filled =
    day.budget <= 0 ? BAR_CELLS : Math.min(BAR_CELLS, Math.max(day.used > 0 ? 1 : 0, Math.round((day.used / day.budget) * BAR_CELLS)))

  return (
    <Text>
      <Text mono color={isOver ? 'error' : HUE.in_progress}>
        {'━'.repeat(filled)}
      </Text>
      <Text mono color="subtle">
        {'━'.repeat(BAR_CELLS - filled)}
      </Text>
    </Text>
  )
}

const capText = (day: CalendarDay): string | false =>
  day.cap !== null && day.budget !== null && day.used !== null && `${day.used > day.budget ? 'over ' : ''}cap ${percent(day.cap)}`

const DayBody = (view: PaneView, day: CalendarDay): RenderElement[] => {
  const { Text } = view.el
  const note = day.note !== '' && (
    <Text dimColor size="caption">
      {day.note}
    </Text>
  )

  if (day.kind === 'planned') {
    return [
      <Text dimColor size="footnote">
        {plannedText(day)}
      </Text>,
      note,
    ].filter(Boolean) as RenderElement[]
  }

  const isOver = day.used !== null && day.budget !== null && day.used > day.budget
  const cap = capText(day)

  return [
    <Text>
      <Text weight="semibold" tabular color={day.kind === 'today' ? HUE.in_progress : undefined}>
        {day.used === null ? '–' : points(day.used)}
      </Text>
      {day.weekly !== null && (
        <Text dimColor size="footnote" tabular>
          {` → ${percent(day.weekly)}`}
        </Text>
      )}
    </Text>,
    BudgetBar(view, day),
    cap !== false && (
      <Text size="caption" color={isOver ? 'error' : undefined} dimColor={!isOver}>
        {cap}
      </Text>
    ),
    note,
  ].filter(Boolean) as RenderElement[]
}

const DayCell = (view: PaneView, day: CalendarDay | null, width: number, index: number, isFirst: boolean): RenderElement => {
  const { Box, Text } = view.el
  if (day === null) {
    return <Box key={`usage-blank-${index}`} width={width} flexShrink={0} />
  }

  const isToday = day.kind === 'today'

  return (
    <Box
      key={`usage-day-${day.date}`}
      width={width}
      flexShrink={0}
      flexDirection="column"
      borderStyle="round"
      borderColor={isToday ? HUE.in_progress : 'subtle'}
      borderDimColor={day.kind === 'planned'}
    >
      <Text size="footnote" tabular weight={isToday ? 'semibold' : 'regular'} color={isToday ? HUE.in_progress : undefined} dimColor={!isToday}>
        {dayLabel(day, !(isFirst || day.day === 1))}
        {isToday ? ' today' : ''}
      </Text>
      {DayBody(view, day)}
    </Box>
  )
}

const UsageGrid = (view: PaneView, days: CalendarDay[]): RenderElement => {
  const { Box, Text } = view.el
  const width = Math.max(6, Math.floor((view.columns - DAY_GAP * 6) / 7))
  const weeks = calendarWeeks(days)
  const first = days[0]?.date

  return (
    <Box key="usage-grid" flexDirection="column" rowGap="xs">
      <Box key="usage-weekdays" flexDirection="row" columnGap={DAY_GAP}>
        {WEEKDAYS.map(name => (
          <Box width={width} flexShrink={0}>
            <Text dimColor size="caption" weight="medium">
              {name}
            </Text>
          </Box>
        ))}
      </Box>
      {weeks.map((week, row) => (
        <Box key={`usage-week-${row}`} flexDirection="row" columnGap={DAY_GAP} alignItems="stretch">
          {week.map((day, column) => DayCell(view, day, width, row * 7 + column, day?.date === first))}
        </Box>
      ))}
    </Box>
  )
}

const UsageList = (view: PaneView, days: CalendarDay[]): RenderElement => {
  const { Box, Text } = view.el

  return (
    <Box key="usage-list" flexDirection="column" rowGap="xs">
      {days.map(day => {
        const isToday = day.kind === 'today'

        return (
          <Box
            key={`usage-row-${day.date}`}
            flexDirection="row"
            columnGap="md"
            alignItems="flex-start"
            borderStyle={isToday ? 'round' : undefined}
            borderColor={isToday ? HUE.in_progress : undefined}
            paddingX={isToday ? 0 : 1}
          >
            <Box width={11} flexShrink={0}>
              <Text size="footnote" tabular weight={isToday ? 'semibold' : 'regular'} color={isToday ? HUE.in_progress : undefined} dimColor={!isToday}>
                {`${WEEKDAYS[day.weekday]} ${dayLabel(day)}`}
              </Text>
            </Box>
            <Box flexDirection="column" flexGrow={1} flexShrink={1} minWidth={0}>
              {day.kind === 'planned' ? (
                DayBody(view, day)
              ) : (
                <Box flexDirection="row" columnGap="sm" flexWrap="wrap">
                  {DayBody(view, day)}
                </Box>
              )}
            </Box>
          </Box>
        )
      })}
    </Box>
  )
}

const UsageSection = (view: PaneView, usage: Usage): RenderElement => {
  const { Box, Text } = view.el
  const days = usageDays(usage, usage.now.date || localDate(view.now))
  const footer = usageFooter(usage)

  return (
    <Box key="usage" flexDirection="column" rowGap="xs">
      {Rule(view, 'inactive')}
      <Text weight="semibold" size="footnote">
        {usage.title}
      </Text>
      {days.length === 0 ? (
        <Text dimColor>No days yet.</Text>
      ) : layoutFor(view.columns) === 'narrow' ? (
        UsageList(view, days)
      ) : (
        UsageGrid(view, days)
      )}
      {footer !== '' && (
        <Box key="usage-now" flexDirection="row">
          <Text dimColor size="caption" tabular>
            {footer}
          </Text>
        </Box>
      )}
    </Box>
  )
}

const Glance = (view: PaneView, list: Checklist): RenderElement => {
  const { Box, Text, Progress } = view.el
  const groups = groupItems(list).filter(group => group.items.length > 0)
  const counts = groups.map(group => `${group.items.length} ${STATUS_LABEL[group.status].toLowerCase()}`).join(', ')
  const current = list.items.find(item => item.status === 'in_progress')
  const eta = showEta(current?.eta ?? '', view.now)
  const isLate = eta.kind === 'time' && eta.isLate

  return (
    <Box flexDirection="column" rowGap="xs">
      <Text weight="semibold">{list.project === '' ? 'Checklist' : list.project}</Text>
      <Text dimColor size="caption">
        {counts === '' ? 'Nothing on the list' : counts}
      </Text>
      {current !== undefined && (
        <Progress
          label={current.title}
          value={current.progress ?? 0}
          max={100}
          valueText={`${current.progress ?? 0}%`}
          color={HUE.in_progress}
        />
      )}
      {eta.kind !== 'none' && (
        <Box key="glance-eta" flexDirection="row">
          <Text size="caption" tabular dimColor={!isLate} color={isLate ? 'warning' : undefined}>
            {`ETA ${etaLine(eta)}`}
          </Text>
        </Box>
      )}
    </Box>
  )
}

const Message = (view: PaneView, title: string, lines: string[]): RenderElement => {
  const { Box, Text } = view.el

  return (
    <Box flexDirection="column" rowGap="xs">
      <Text weight="semibold">{title}</Text>
      {lines.map(line => (
        <Text dimColor>{line}</Text>
      ))}
    </Box>
  )
}

export const drawPane = (view: PaneView, loaded: Loaded): RenderElement => {
  if (loaded.kind === 'missing') {
    return Message(view, 'No checklist yet', [
      `This pane shows ${FILE_NAME} from the project folder.`,
      `Create that file (version 1), or add items with the checklist_update tool.`,
    ])
  }

  if (loaded.kind === 'invalid') {
    return Message(view, `Can’t read ${FILE_NAME}`, [
      loaded.reason,
      'Fix the file and the pane picks it up within a few seconds.',
    ])
  }

  const { list } = loaded
  if (view.placement === 'widget') {
    return Glance(view, list)
  }

  const { Box, Text } = view.el
  const groups = groupItems(list).filter(group => group.items.length > 0)

  return (
    <Box flexDirection="column" rowGap="md">
      {Header(view, list)}
      {groups.length === 0 ? <Text dimColor>The list is empty.</Text> : Table(view, list, groups)}
      {list.usage !== null && UsageSection(view, list.usage)}
    </Box>
  )
}
