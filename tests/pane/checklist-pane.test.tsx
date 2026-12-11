import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'
import { describe, expect, mock, test } from 'claude-code/testing'

import { STATUS_SYMBOL, applyOperations, formatClock, formatUpdated, isoLocal, parseChecklist } from '../../hooks/pane/checklist'
import { etaLine, parseEta, showEta } from '../../hooks/pane/eta'
import { calendarWeeks, normalizeUsage, usageDays } from '../../hooks/pane/usage'

const ROOT = '/work/demo'
const FILE = `${ROOT}/.list.json`
const TOOL = 'mcp__session-kit__checklist_update'
// 2026-11-30 17:20 in the machine's own zone, so the tests hold in any zone.
const NOW = new Date(2026, 10, 30, 17, 20).getTime()

const FIXTURE = {
  version: 1,
  project: 'Demo',
  owner: 'sam',
  updated: isoLocal(new Date(NOW)),
  summary: [
    { label: 'main', value: 'abc1234' },
    { label: 'Next wake', value: '12:01 AM Tue Dec 1' },
  ],
  // Items 3 and the last have no description key, as in a file written
  // before the field existed.
  items: [
    { status: 'done', id: '1', title: 'Ship the login page', description: 'Email and password form with a reset link.', detail: 'abc1234', progress: 100 },
    { status: 'waiting', id: '5', title: 'Balance pass', description: 'Tune unit costs after the Friday playtest.', detail: 'your go', progress: null },
    { status: 'in_progress', id: '', title: 'Checklist pane', description: 'Show the project list as a table beside the chat, with a longer note for each task.', detail: 'on feat/pane', progress: 40 },
    { status: 'queued', id: '2', title: 'Fix the squad bug', description: 'Squads lose their leader after a reload.', detail: 'starts 12:01 AM Tue', progress: null },
    { status: 'queued', id: '3', title: 'Parties for 2v2', detail: '', progress: null },
    { status: 'done', id: '', title: 'Six signal buttons', detail: 'ed835a0', progress: 100 },
  ],
}

// A usage week from Sat Nov 28 to Sat Dec 5, today Wed Dec 2.
const USAGE = {
  title: 'Weekly usage',
  resets: isoLocal(new Date(2026, 11, 5, 22, 0)),
  now: { date: '2026-12-02', weekly: 68 },
  days: [
    { date: '2026-11-28', start: 0, end: 0, note: 'week starts 10 PM' },
    { date: '2026-11-29', start: 0, end: 26 },
    { date: '2026-11-30', start: 26, end: 40 },
    { date: '2026-12-01', start: 40, end: 56 },
    { date: '2026-12-02', start: 56, end: 68, cap: 60, note: 'cap 60, then Thursday’s share' },
    { date: '2026-12-03', cap: 80, planned: true },
    { date: '2026-12-04', cap: 89, planned: true },
    { date: '2026-12-05', cap: 98, planned: true, note: 'resets 10 PM' },
  ],
}

const WITH_USAGE = { ...FIXTURE, usage: USAGE }

const WIDE = 120
const NARROW = 60

const PANE = {
  plugin: 'session-kit',
  component: 'Pane',
  requestId: 'checklist',
  props: {
    title: 'Checklist',
    isFocused: false,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

const RUN = {
  command: 'checklist',
  args: '',
  origin: { kind: 'composer' },
  presentation: { isFullscreen: false, columns: 100 },
} as const

type World = {
  files: Map<string, string>
  mtime: number
  isPlaced: boolean
  toolSchema: unknown
  toolDescription: string
  tools: string[]
  commands: string[]
}

// The engine beneath the mod: a folder in memory, a clock, and a surface.
// `taken` lists command names another plugin already owns.
const world = (on: On, files: Record<string, string>, isPlaced = true, taken: string[] = []) => {
  const state: World = {
    files: new Map(Object.entries(files)),
    mtime: 1,
    isPlaced,
    toolSchema: undefined,
    toolDescription: '',
    tools: [],
    commands: [],
  }
  const clock = mock.clock(on, { now: NOW })
  on('session.cwd', () => ({ value: ROOT }))
  on('session.surfaces', () => ({ value: ['desktop'] }))
  on('command.register', (_, e) => {
    if (taken.includes(e.name)) {
      throw new Error(`$.command.register: "/${e.name}" refused: it is the plugin's /other:${e.name}.`)
    }

    state.commands.push(e.name)

    return { value: { command: e.name } }
  })
  on('tool.register', (_, e) => {
    state.toolSchema = e.inputSchema
    state.toolDescription = e.description
    state.tools.push(e.name)

    return { value: { tool: TOOL } }
  })
  on('ui.open', () => ({ value: state.isPlaced ? { isPlaced: true } : { isPlaced: false, reason: 'no-surface' } }))
  on('fs.stat', (_, e) => {
    const text = state.files.get(e.path)
    if (text === undefined) {
      throw new Error(`ENOENT: ${e.path}`)
    }

    return { value: { kind: 'file', size: text.length, mtimeMs: state.mtime, isLink: false } }
  })
  on('fs.read', (_, e) => {
    const text = state.files.get(e.path)
    if (text === undefined) {
      throw new Error(`ENOENT: ${e.path}`)
    }

    return { value: text }
  })
  on('fs.write', (_, e) => {
    state.files.set(e.path, e.text)
    state.mtime += 1

    return { value: undefined }
  })
  on('process.run', (_, e) => {
    const [command, , from, to] = e.argv
    if (command === '/bin/mv' && from !== undefined && to !== undefined) {
      state.files.set(to, state.files.get(from) ?? '')
      state.files.delete(from)
      state.mtime += 1
    }

    return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  return { state, clock }
}

const start = ($: Engine) =>
  $.session.start({ cwd: ROOT, surface: 'desktop', isInteractive: true })

const texts = async (ui: { findAll: (q: { type: string }) => Promise<{ text: string }[]> }) =>
  (await ui.findAll({ type: 'Text' })).map(found => found.text)

const mount = ($: Engine, surface: 'terminal' | 'desktop' | 'vscode' | 'mobile', columns: number) =>
  $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: columns }, surface })

const rowText = async (ui: { find: (q: { key: string }) => Promise<{ text: string } | undefined> }, key: string) =>
  (await ui.find({ key }))?.text ?? ''

// The open or folded Done group is session state, so it outlives a mount.
const openDone = async (ui: {
  find: (q: { key: string }) => Promise<{ text: string } | undefined>
  press: (q: { key: string }) => Promise<unknown>
}) => {
  if (/Show/.test((await ui.find({ key: 'toggle-done' }))?.text ?? '')) {
    await ui.press({ key: 'toggle-done' })
  }
}

describe('pane', () => {
  test('groups are header rows in order, with counts, on every surface', async ($, on) => {
    world(on, { [FILE]: JSON.stringify(FIXTURE) })
    await start($)

    for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
      for (const columns of [WIDE, NARROW]) {
        const ui = await mount($, surface, columns)
        const shown = await texts(ui)

        expect(shown).toContain('Demo')
        expect(shown).toContain('Updated 5:20 PM')
        const order = ['In progress', 'Queued', 'Waiting on sam'].map(label => shown.indexOf(label))
        expect(order.every(index => index >= 0)).toBe(true)
        expect([...order].sort((a, b) => a - b)).toEqual(order)
        expect(await rowText(ui, 'group-in_progress')).toMatch(/In progress\s*1/)
        expect(await rowText(ui, 'group-queued')).toMatch(/Queued\s*2\s*starts on its own, in order/)

        // Done is folded away until pressed.
        const toggle = await ui.find({ type: 'Button', key: 'toggle-done' })
        expect(toggle?.text).toMatch(/Done\s+2\s+Show/)
        expect(shown).not.toContain('Ship the login page')
        await ui.unmount()
      }
    }
  })

  test('a wide pane draws one table: status, id, task, description, where, progress', async ($, on) => {
    world(on, { [FILE]: JSON.stringify(FIXTURE) })
    await start($)
    const ui = await mount($, 'desktop', WIDE)

    const head = await rowText(ui, 'table-head')
    expect(head).toMatch(/Status.*#.*Task.*Description.*Where.*Progress/)

    const row = await rowText(ui, 'row-in_progress-0')
    expect(row).toMatch(/◐.*Working.*Checklist pane.*Show the project list as a table.*on feat\/pane.*40%/)
    expect(await rowText(ui, 'row-queued-0')).toMatch(/○.*Queued.*2.*Fix the squad bug.*Squads lose their leader.*starts 12:01 AM Tue/)
    expect(await rowText(ui, 'row-waiting-0')).toMatch(/◆.*Waiting.*5.*Balance pass.*Tune unit costs.*your go/)
    await ui.unmount()
  })

  test('each status has its own shape, not only its own color', async ($, on) => {
    world(on, { [FILE]: JSON.stringify(FIXTURE) })
    await start($)

    for (const columns of [WIDE, NARROW]) {
      const ui = await mount($, 'desktop', columns)
      await openDone(ui)
      for (const [key, symbol] of [
        ['row-in_progress-0', '◐'],
        ['row-queued-0', '○'],
        ['row-waiting-0', '◆'],
        ['row-done-0', '✓'],
      ] as const) {
        expect((await rowText(ui, key)).trim().startsWith(symbol)).toBe(true)
      }

      await ui.unmount()
    }
  })

  test('a medium pane keeps the columns but moves Where under the description', async ($, on) => {
    world(on, { [FILE]: JSON.stringify(FIXTURE) })
    await start($)
    const ui = await mount($, 'desktop', 92)

    const head = await rowText(ui, 'table-head')
    expect(head).toMatch(/Status.*#.*Task.*Description.*Progress/)
    expect(head).not.toMatch(/Where/)
    expect(await rowText(ui, 'row-in_progress-0')).toMatch(/Working.*Checklist pane.*Show the project list.*on feat\/pane.*40%/)
    await ui.unmount()
  })

  test('a narrow pane drops the Where column into a line under the description', async ($, on) => {
    world(on, { [FILE]: JSON.stringify(FIXTURE) })
    await start($)
    const ui = await mount($, 'desktop', NARROW)

    const head = await rowText(ui, 'table-head')
    expect(head).toMatch(/Task/)
    expect(head).not.toMatch(/Where/)

    const row = await rowText(ui, 'row-queued-0')
    expect(row).toMatch(/Fix the squad bug.*Squads lose their leader.*starts 12:01 AM Tue/)
    await ui.unmount()
  })

  test('progress: a compact bar and percent while in progress, 100% when done, blank otherwise', async ($, on) => {
    world(on, { [FILE]: JSON.stringify(FIXTURE) })
    await start($)

    for (const surface of ['desktop', 'mobile', 'terminal'] as const) {
      for (const columns of [WIDE, NARROW]) {
        const ui = await mount($, surface, columns)
        await openDone(ui)

        expect(await rowText(ui, 'row-in_progress-0')).toMatch(/━.*40%/)
        expect(await rowText(ui, 'row-done-0')).toMatch(/100%/)
        expect(await rowText(ui, 'row-queued-0')).not.toMatch(/%/)
        expect(await rowText(ui, 'row-waiting-0')).not.toMatch(/%/)
        await ui.unmount()
      }
    }
  })

  test('a row without a description draws its title alone', async ($, on) => {
    world(on, { [FILE]: JSON.stringify(FIXTURE) })
    await start($)
    const ui = await mount($, 'desktop', WIDE)

    expect(await rowText(ui, 'row-queued-1')).toMatch(/○.*Queued.*3.*Parties for 2v2/)
    await ui.unmount()
  })

  test('the done group opens and closes', async ($, on) => {
    world(on, { [FILE]: JSON.stringify(FIXTURE) })
    await start($)
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })

    await ui.press({ key: 'toggle-done' })
    expect(await texts(ui)).toContain('Ship the login page')
    expect((await ui.find({ type: 'Button', key: 'toggle-done' }))?.text).toMatch(/Hide/)

    await ui.press({ key: 'toggle-done' })
    expect(await texts(ui)).not.toContain('Ship the login page')
    await ui.unmount()
  })

  test('a missing file draws the empty state', async ($, on) => {
    world(on, {})
    await start($)

    for (const surface of ['terminal', 'desktop'] as const) {
      const ui = await $.ui.mount({ ...PANE, surface })
      const shown = await texts(ui)
      expect(shown).toContain('No checklist yet')
      expect(shown.join(' ')).toMatch(/Create that file/)
      await ui.unmount()
    }
  })

  test('a malformed file draws why, and no crash', async ($, on) => {
    world(on, { [FILE]: '{ "version": 1, "items": [ ' })
    await start($)
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })

    const shown = await texts(ui)
    expect(shown).toContain('Can’t read .list.json')
    expect(shown.join(' ')).toMatch(/doesn’t parse/)
    await ui.unmount()
  })

  test('a file changed on disk is picked up by the next poll', async ($, on) => {
    const { state, clock } = world(on, { [FILE]: JSON.stringify(FIXTURE) })
    await start($)
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })

    const changed = { ...FIXTURE, items: [{ status: 'queued', id: '9', title: 'Release check', detail: '', progress: null }] }
    state.files.set(FILE, JSON.stringify(changed))
    state.mtime += 1
    await clock.advance(3000)

    expect(await texts(ui)).toContain('Release check')
    await ui.unmount()
  })

  test('the widget draws a glance', async ($, on) => {
    world(on, { [FILE]: JSON.stringify(FIXTURE) })
    await start($)
    const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, placement: 'widget' }, surface: 'desktop' })

    const shown = await texts(ui)
    expect(shown).toContain('1 in progress, 2 queued, 1 waiting, 2 done')
    expect(shown).not.toContain('Description')
    await ui.unmount()

    // Mobile is handed the Progress element itself; the others its Box and Text.
    const phone = await $.ui.mount({ ...PANE, props: { ...PANE.props, placement: 'widget' }, surface: 'mobile' })
    const bar = await phone.find({ type: 'Progress' })
    expect(bar?.props.value).toBe(0.4)
    expect(bar?.props.valueText).toBe('40%')
    expect(bar?.props.label).toBe('Checklist pane')
    await phone.unmount()
  })
})

describe('command', () => {
  test('/checklist opens the pane', async ($, on) => {
    world(on, { [FILE]: JSON.stringify(FIXTURE) })
    await start($)

    const ran = await $.command.run(RUN)
    expect(ran).toMatchObject({ text: 'Checklist pane opened.' })
  })

  test('/checklist answers in text where no pane can be placed', async ($, on) => {
    world(on, { [FILE]: JSON.stringify(FIXTURE) }, false)
    await start($)

    const ran = (await $.command.run(RUN)) as { text?: string }
    expect(ran.text).toMatch(/^Demo, Updated 5:20 PM/)
    expect(ran.text).toContain('◐ In progress (1)')
    expect(ran.text).toContain(
      '- Checklist pane: on feat/pane, 40%\n  Show the project list as a table beside the chat, with a longer note for each task.',
    )
    expect(ran.text).toContain('- 3. Parties for 2v2\n')
    expect(ran.text).toContain('◆ Waiting on sam (1)')
    expect(ran.text).toContain('✓ Done (2)')
  })
})

describe('checklist_update tool', () => {
  test('sets an item by title and bumps updated', async ($, on) => {
    const { state, clock } = world(on, { [FILE]: JSON.stringify({ ...FIXTURE, updated: '2026-11-29T09:00:00-08:00' }) })
    await start($)
    await clock.advance(60_000)

    const ran = await $.tool.call({
      tool: TOOL,
      operations: [{ op: 'set', match: 'checklist pane', progress: 75, detail: 'tests passing', description: 'A table now.' }],
    })
    expect(ran.isError).toBeUndefined()
    expect(String(ran.result)).toContain('Updated "Checklist pane"')
    expect(String(ran.result)).toContain('  A table now.')

    const written = JSON.parse(state.files.get(FILE) ?? '{}')
    const item = written.items.find((one: { title: string }) => one.title === 'Checklist pane')
    expect(item).toEqual({
      status: 'in_progress',
      id: '',
      title: 'Checklist pane',
      description: 'A table now.',
      detail: 'tests passing',
      progress: 75,
    })
    expect(written.updated).toBe(isoLocal(new Date(NOW + 60_000)))
    expect(written.owner).toBe('sam')
    expect([...state.files.keys()]).toEqual([FILE])
  })

  test('marks an item done by id and moves it to the top of done', async ($, on) => {
    const { state } = world(on, { [FILE]: JSON.stringify(FIXTURE) })
    await start($)

    await $.tool.call({ tool: TOOL, operations: [{ op: 'set', match: '2', status: 'done' }] })

    const written = JSON.parse(state.files.get(FILE) ?? '{}')
    const titles = written.items.map((one: { title: string }) => one.title)
    expect(titles.indexOf('Fix the squad bug')).toBeLessThan(titles.indexOf('Ship the login page'))
    expect(written.items.find((one: { id: string }) => one.id === '2').progress).toBe(100)
  })

  test('refuses a malformed file and leaves it alone', async ($, on) => {
    const broken = '{ "items": [ '
    const { state } = world(on, { [FILE]: broken })
    await start($)

    const ran = await $.tool.call({ tool: TOOL, operations: [{ op: 'add', title: 'New' }] })
    expect(ran.isError).toBe(true)
    expect(state.files.get(FILE)).toBe(broken)
  })

  test('creates the file when it is missing', async ($, on) => {
    const { state } = world(on, {})
    await start($)

    await $.tool.call({ tool: TOOL, operations: [{ op: 'add', title: 'First task', status: 'in_progress' }] })

    const written = JSON.parse(state.files.get(FILE) ?? '{}')
    expect(written.version).toBe(1)
    expect(written.project).toBe('demo')
    expect(written.items).toEqual([
      { status: 'in_progress', id: '', title: 'First task', description: '', detail: '', progress: 0 },
    ])
  })

  test('adds an item with a description', async ($, on) => {
    const { state } = world(on, { [FILE]: JSON.stringify(FIXTURE) })
    await start($)

    const ran = await $.tool.call({
      tool: TOOL,
      operations: [{ op: 'add', id: '4', title: 'Map editor', description: 'Paint tiles and save maps to JSON.' }],
    })
    expect(ran.isError).toBeUndefined()

    const written = JSON.parse(state.files.get(FILE) ?? '{}')
    expect(written.items.find((one: { id: string }) => one.id === '4')).toEqual({
      status: 'queued',
      id: '4',
      title: 'Map editor',
      description: 'Paint tiles and save maps to JSON.',
      detail: '',
      progress: null,
    })
  })

  test('the tool offers description on set and add', async ($, on) => {
    const { state } = world(on, { [FILE]: JSON.stringify(FIXTURE) })
    await start($)

    const schema = state.toolSchema as { properties: { operations: { items: { properties: Record<string, { type: string }> } } } }
    expect(schema.properties.operations.items.properties.description?.type).toBe('string')
    expect(state.toolDescription).toMatch(/set:.*description/)
    expect(state.toolDescription).toMatch(/add:.*description/)
  })

  test('an unknown match changes nothing', async ($, on) => {
    const { state } = world(on, { [FILE]: JSON.stringify(FIXTURE) })
    await start($)
    const before = state.files.get(FILE)

    const ran = await $.tool.call({ tool: TOOL, operations: [{ op: 'remove', match: 'no such task' }] })
    expect(ran.isError).toBe(true)
    expect(state.files.get(FILE)).toBe(before)
  })
})

describe('weekly usage', () => {
  test('parses usage: kinds, points used, budgets and the two calendar rows', () => {
    const loaded = parseChecklist(JSON.stringify(WITH_USAGE))
    expect(loaded.kind).toBe('ok')
    if (loaded.kind !== 'ok' || loaded.list.usage === null) {
      throw new Error('no usage')
    }

    const { usage } = loaded.list
    expect(usage.title).toBe('Weekly usage')
    expect(usage.now).toEqual({ date: '2026-12-02', weekly: 68 })
    expect(usage.days).toHaveLength(8)
    expect(usage.days[5]).toEqual({ date: '2026-12-03', start: null, end: null, cap: 80, planned: true, note: '' })

    const days = usageDays(usage, usage.now.date)
    expect(days.map(day => day.kind)).toEqual(['past', 'past', 'past', 'past', 'today', 'planned', 'planned', 'planned'])
    expect(days.map(day => day.used)).toEqual([0, 26, 14, 16, 12, null, null, null])
    // Today may use 60 − 56; Thursday starts where today already is (68),
    // then each planned day from the cap before it.
    expect(days.map(day => day.budget)).toEqual([null, null, null, null, 4, 12, 9, 9])

    const weeks = calendarWeeks(days)
    expect(weeks).toHaveLength(2)
    expect(weeks[0]?.map(day => day?.date ?? null)).toEqual([null, null, null, null, null, null, '2026-11-28'])
    expect(weeks[1]?.map(day => day?.date)).toEqual([
      '2026-11-29',
      '2026-11-30',
      '2026-12-01',
      '2026-12-02',
      '2026-12-03',
      '2026-12-04',
      '2026-12-05',
    ])
  })

  test('a file without usage has none, and a usage that is not an object reads as malformed', () => {
    const plain = parseChecklist(JSON.stringify(FIXTURE))
    expect(plain.kind === 'ok' && plain.list.usage).toBeNull()
    expect(normalizeUsage(undefined)).toBeNull()

    const bad = parseChecklist(JSON.stringify({ ...FIXTURE, usage: 'lots' }))
    expect(bad.kind).toBe('invalid')
    const badDays = parseChecklist(JSON.stringify({ ...FIXTURE, usage: { days: {} } }))
    expect(badDays.kind === 'invalid' && badDays.reason).toMatch(/usage\.days/)
  })

  test('the usage op creates a day in date order and keeps the rest', () => {
    const source = { ...WITH_USAGE, usage: { ...USAGE, days: USAGE.days.filter(day => day.date !== '2026-12-01') } }
    const { raw, changes } = applyOperations(source, [{ op: 'usage', day: '2026-12-01', start: 40, end: 56, note: 'long run' }], 'T')
    const usage = raw.usage as typeof USAGE
    expect(usage.days.map(day => day.date)).toEqual(USAGE.days.map(day => day.date))
    expect(usage.days[3]).toEqual({ date: '2026-12-01', start: 40, end: 56, note: 'long run' })
    expect(usage.resets).toBe(USAGE.resets)
    expect(raw.items).toEqual(FIXTURE.items)
    expect(raw.summary).toEqual(FIXTURE.summary)
    expect(raw.updated).toBe('T')
    expect(changes).toEqual(['Added usage for 2026-12-01.'])
  })

  test('the usage op updates a day, now and resets; real numbers end a planned day', () => {
    const { raw } = applyOperations(
      WITH_USAGE,
      [
        { op: 'usage', day: '2026-12-03', start: 68, end: 74 },
        { op: 'usage', day: '2026-12-02', note: '' },
        { op: 'usage', now: { weekly: 74, date: '2026-12-03' }, resets: '2026-12-05T22:30:00-08:00' },
      ],
      'T',
    )
    const usage = raw.usage as { now: unknown; resets: string; days: Record<string, unknown>[] }
    expect(usage.days[5]).toEqual({ date: '2026-12-03', cap: 80, start: 68, end: 74 })
    expect(usage.days[4]).toEqual({ date: '2026-12-02', start: 56, end: 68, cap: 60 })
    expect(usage.now).toEqual({ date: '2026-12-03', weekly: 74 })
    expect(usage.resets).toBe('2026-12-05T22:30:00-08:00')
  })

  test('the usage op makes the block when the file has none, and refuses day fields without a day', () => {
    const { raw } = applyOperations(FIXTURE, [{ op: 'usage', day: '2026-12-02', start: 50, end: 61, cap: 60 }], 'T')
    expect(raw.usage).toEqual({ title: 'Weekly usage', days: [{ date: '2026-12-02', start: 50, end: 61, cap: 60 }] })

    expect(() => applyOperations(FIXTURE, [{ op: 'usage', end: 70 }], 'T')).toThrow(/"day"/)
    expect(() => applyOperations(FIXTURE, [{ op: 'usage', day: 'Dec 2', end: 70 }], 'T')).toThrow(/date like/)
    expect(() => applyOperations(FIXTURE, [{ op: 'usage' }], 'T')).toThrow(/needs/)
  })

  test('the tool writes a usage change and leaves an unparseable file alone', async ($, on) => {
    const { state } = world(on, { [FILE]: JSON.stringify(WITH_USAGE) })
    await start($)

    const ran = await $.tool.call({ tool: TOOL, operations: [{ op: 'usage', day: '2026-12-02', end: 71, now: { weekly: 71 } }] })
    expect(ran.isError).toBeUndefined()
    expect(String(ran.result)).toContain('Updated usage for 2026-12-02.')
    expect(String(ran.result)).toContain('- Wed Dec 2, today: +15, to 71%, cap 60%')
    const written = JSON.parse(state.files.get(FILE) ?? '{}')
    expect(written.usage.days[4]).toEqual({ date: '2026-12-02', start: 56, end: 71, cap: 60, note: 'cap 60, then Thursday’s share' })
    expect(written.usage.now).toEqual({ date: '2026-12-02', weekly: 71 })
    expect(written.items).toEqual(FIXTURE.items)
    expect([...state.files.keys()]).toEqual([FILE])

    const broken = '{ "usage": { '
    state.files.set(FILE, broken)
    const refused = await $.tool.call({ tool: TOOL, operations: [{ op: 'usage', day: '2026-12-02', end: 72 }] })
    expect(refused.isError).toBe(true)
    expect(state.files.get(FILE)).toBe(broken)
  })

  test('the tool offers the usage op', async ($, on) => {
    const { state } = world(on, { [FILE]: JSON.stringify(FIXTURE) })
    await start($)

    const schema = state.toolSchema as { properties: { operations: { items: { properties: Record<string, { enum?: string[] }> } } } }
    const props = schema.properties.operations.items.properties
    expect(props.op?.enum).toContain('usage')
    for (const key of ['day', 'start', 'end', 'cap', 'note', 'planned', 'now', 'resets']) {
      expect(props[key]).toBeDefined()
    }

    expect(state.toolDescription).toMatch(/usage:.*`day`/)
  })

  test('a wide pane draws the week as a calendar under the table', async ($, on) => {
    world(on, { [FILE]: JSON.stringify(WITH_USAGE) })
    await start($)

    for (const surface of ['desktop', 'terminal', 'mobile'] as const) {
      for (const columns of [WIDE, 92]) {
        const ui = await mount($, surface, columns)
        const shown = await texts(ui)

        // The section comes after the table.
        expect(shown.indexOf('Weekly usage')).toBeGreaterThan(shown.indexOf('In progress'))
        expect(await ui.find({ key: 'usage-grid' })).toBeDefined()
        expect(await ui.find({ key: 'usage-list' })).toBeUndefined()
        expect(await rowText(ui, 'usage-weekdays')).toMatch(/Sun.*Mon.*Tue.*Wed.*Thu.*Fri.*Sat/)

        // The first row is blank until Saturday.
        expect(await ui.find({ key: 'usage-blank-0' })).toBeDefined()
        expect(await ui.find({ key: 'usage-blank-5' })).toBeDefined()

        // Past days: the day, points used, the weekly percent at its end.
        expect(await rowText(ui, 'usage-day-2026-11-28')).toMatch(/Nov 28.*\+0.*0%.*week starts 10 PM/)
        expect(await rowText(ui, 'usage-day-2026-11-29')).toMatch(/^\s*29.*\+26.*26%/)
        expect(await rowText(ui, 'usage-day-2026-12-01')).toMatch(/Dec 1.*\+16.*56%/)

        // Today: outlined in the accent, past its cap.
        const today = await ui.find({ key: 'usage-day-2026-12-02' })
        expect(today?.text).toMatch(/2 today.*\+12.*68%.*━.*over cap 60%/)
        expect(today?.props.borderStyle).toBe('round')
        expect(today?.props.borderColor).toBe('claude')
        expect((await ui.find({ key: 'usage-day-2026-12-01' }))?.props.borderColor).not.toBe('claude')

        // Planned days: the budget and where to stop.
        expect(await rowText(ui, 'usage-day-2026-12-03')).toMatch(/3.*budget \+12, stop at 80%/)
        expect(await rowText(ui, 'usage-day-2026-12-05')).toMatch(/5.*budget \+9, stop at 98%.*resets 10 PM/)
        expect(await rowText(ui, 'usage-day-2026-12-03')).not.toMatch(/━/)

        expect(await rowText(ui, 'usage-now')).toBe('Now 68% · resets Sat 10 PM')
        await ui.unmount()
      }
    }
  })

  test('a narrow pane lists the days instead', async ($, on) => {
    world(on, { [FILE]: JSON.stringify(WITH_USAGE) })
    await start($)
    const ui = await mount($, 'desktop', NARROW)

    expect(await ui.find({ key: 'usage-grid' })).toBeUndefined()
    expect(await ui.find({ key: 'usage-list' })).toBeDefined()
    expect(await rowText(ui, 'usage-row-2026-11-29')).toMatch(/Sun Nov 29.*\+26.*26%/)
    const today = await ui.find({ key: 'usage-row-2026-12-02' })
    expect(today?.text).toMatch(/Wed Dec 2.*\+12.*68%.*over cap 60%/)
    expect(today?.props.borderStyle).toBe('round')
    expect(await rowText(ui, 'usage-row-2026-12-04')).toMatch(/Fri Dec 4.*budget \+9, stop at 89%/)
    expect(await rowText(ui, 'usage-now')).toBe('Now 68% · resets Sat 10 PM')
    await ui.unmount()
  })

  test('no usage in the file, no section', async ($, on) => {
    world(on, { [FILE]: JSON.stringify(FIXTURE) })
    await start($)

    for (const columns of [WIDE, NARROW]) {
      const ui = await mount($, 'desktop', columns)
      expect(await ui.find({ key: 'usage' })).toBeUndefined()
      expect(await texts(ui)).not.toContain('Weekly usage')
      await ui.unmount()
    }

    const ran = (await $.command.run(RUN)) as { text?: string }
    expect(ran.text).toBe('Checklist pane opened.')
  })

  test('/checklist text includes the usage days', async ($, on) => {
    world(on, { [FILE]: JSON.stringify(WITH_USAGE) }, false)
    await start($)

    const ran = (await $.command.run(RUN)) as { text?: string }
    expect(ran.text).toContain('Weekly usage\n- Sat Nov 28: +0, to 0%')
    expect(ran.text).toContain('- Thu Dec 3: budget +12, stop at 80%')
    expect(ran.text).toContain('Now 68% · resets Sat 10 PM')
  })
})

describe('loading beside another /checklist', () => {
  test('a refused /checklist falls back to /checklist-pane, and the tool and pane still load', async ($, on) => {
    const { state } = world(on, { [FILE]: JSON.stringify(FIXTURE) }, true, ['checklist'])
    await start($)

    expect(state.commands).toEqual(['checklist-pane'])
    expect(state.tools).toEqual(['checklist_update'])

    const ran = await $.command.run({ ...RUN, command: 'checklist-pane' })
    expect(ran).toMatchObject({ text: 'Checklist pane opened.' })

    const edited = await $.tool.call({ tool: TOOL, operations: [{ op: 'summary', label: 'main', value: 'fff0000' }] })
    expect(edited.isError).toBeUndefined()
  })

  test('with both names taken it loads without a command', async ($, on) => {
    const { state } = world(on, { [FILE]: JSON.stringify(FIXTURE) }, true, ['checklist', 'checklist-pane'])
    await start($)

    expect(state.commands).toEqual([])
    expect(state.tools).toEqual(['checklist_update'])
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    expect(await texts(ui)).toContain('Demo')
    await ui.unmount()
  })
})

describe('rules', () => {
  test('times are 12-hour', () => {
    expect(formatClock(new Date(2026, 10, 30, 17, 20))).toBe('5:20 PM')
    expect(formatClock(new Date(2026, 10, 30, 0, 5))).toBe('12:05 AM')
    expect(formatClock(new Date(2026, 10, 30, 12, 0))).toBe('12:00 PM')
    expect(formatClock(new Date(2026, 10, 30, 9, 7))).toBe('9:07 AM')
  })

  test('an update from another day names the day', () => {
    const now = new Date(2026, 10, 30, 9, 0)
    expect(formatUpdated(isoLocal(new Date(2026, 10, 29, 23, 45)), now)).toBe('Updated Nov 29, 11:45 PM')
    expect(formatUpdated('not a time', now)).toBe('')
  })

  test('edits keep keys they do not touch', () => {
    const source = { ...FIXTURE, extra: { kept: true } }
    const { raw } = applyOperations(source, [{ op: 'summary', label: 'main', value: 'def5678' }], 'T')
    expect(raw.extra).toEqual({ kept: true })
    expect(raw.summary).toEqual([
      { label: 'main', value: 'def5678' },
      { label: 'Next wake', value: '12:01 AM Tue Dec 1' },
    ])
    expect(raw.updated).toBe('T')
  })

  test('a summary value set empty is removed', () => {
    const { raw } = applyOperations(FIXTURE, [{ op: 'summary', label: 'next wake', value: '' }], 'T')
    expect(raw.summary).toEqual([{ label: 'main', value: 'abc1234' }])
  })

  test('a new queued item goes to the end of the queue', () => {
    const { raw } = applyOperations(FIXTURE, [{ op: 'add', title: 'Later', id: '4' }], 'T')
    const items = raw.items as { title: string }[]
    expect(items.map(item => item.title).indexOf('Later')).toBe(5)
  })

  test('an ambiguous title is refused', () => {
    expect(() => applyOperations(FIXTURE, [{ op: 'remove', match: 'the' }], 'T')).toThrow(/more than one/)
  })

  test('an older file without descriptions still loads', () => {
    const loaded = parseChecklist(JSON.stringify({ version: 1, items: [{ status: 'queued', title: 'x' }] }))
    expect(loaded.kind).toBe('ok')
    if (loaded.kind === 'ok') {
      expect(loaded.list.items[0]?.description).toBe('')
    }

    const withOne = parseChecklist(JSON.stringify({ version: 1, items: [{ status: 'queued', title: 'x', description: 'Why.' }] }))
    expect(withOne.kind === 'ok' && withOne.list.items[0]?.description).toBe('Why.')
  })

  test('a set keeps the item keys it does not touch, and adds no description unasked', () => {
    const source = { ...FIXTURE, items: [{ status: 'queued', id: '7', title: 'Old', detail: '', progress: null, note: 'kept' }] }
    const { raw } = applyOperations(source, [{ op: 'set', match: '7', progress: 10 }], 'T')
    expect((raw.items as unknown[])[0]).toEqual({ status: 'queued', id: '7', title: 'Old', detail: '', progress: 10, note: 'kept' })
  })

  // session-kit's checklist renderer archives done items by their doneAt day.
  test('marking an item done records doneAt, the time of the write', () => {
    const { raw } = applyOperations(FIXTURE, [{ op: 'set', match: '2', status: 'done' }], 'T')
    const item = (raw.items as { id: string; doneAt?: string }[]).find(entry => entry.id === '2')
    expect(item?.doneAt).toBe('T')
  })

  test('an item added as done records doneAt', () => {
    const { raw } = applyOperations(FIXTURE, [{ op: 'add', title: 'Hotfix', status: 'done' }], 'T')
    const item = (raw.items as { title: string; doneAt?: string }[]).find(entry => entry.title === 'Hotfix')
    expect(item?.doneAt).toBe('T')
  })

  test('a done item keeps its doneAt through later edits, and loses it when reopened', () => {
    const source = { ...FIXTURE, items: [{ status: 'done', id: '1', title: 'Old', detail: '', progress: 100, doneAt: 'D' }] }
    const kept = applyOperations(source, [{ op: 'set', match: '1', detail: 'v1.0', status: 'done' }], 'T')
    expect((kept.raw.items as { doneAt?: string }[])[0]?.doneAt).toBe('D')

    const reopened = applyOperations(source, [{ op: 'set', match: '1', status: 'in_progress' }], 'T')
    expect((reopened.raw.items as Record<string, unknown>[])[0]).not.toHaveProperty('doneAt')
  })

  test('edits keep the archive the checklist renderer writes', () => {
    const archive = [{ date: '2026-11-29', items: [{ status: 'done', id: '9', title: 'Earlier', detail: '', progress: 100, doneAt: 'D' }] }]
    const { raw } = applyOperations({ ...FIXTURE, archive }, [{ op: 'set', match: '2', status: 'done' }], 'T')
    expect(raw.archive).toEqual(archive)
  })

  test('status symbols are four different text glyphs, none an emoji', () => {
    const symbols = Object.values(STATUS_SYMBOL)
    expect(symbols).toEqual(['◐', '○', '◆', '✓'])
    expect(new Set(symbols).size).toBe(4)
    for (const symbol of symbols) {
      expect([...symbol]).toHaveLength(1)
      expect(/\p{Emoji}|\p{Extended_Pictographic}/u.test(symbol)).toBe(false)
    }
  })

  test('an unknown status reads as malformed', () => {
    const loaded = parseChecklist(JSON.stringify({ version: 1, items: [{ status: 'later', title: 'x' }] }))
    expect(loaded.kind).toBe('invalid')
  })
})

// Local times from the fixed clock, Mon Nov 30 2026 5:20 PM, so each expected
// text holds in any zone.
const at = (month: number, day: number, hours: number, minutes = 0) => isoLocal(new Date(2026, month - 1, day, hours, minutes))
const eta = (value: string, now = new Date(NOW)) => etaLine(showEta(value, now))

describe('eta', () => {
  test('the tool’s forms: an ISO time, a duration from now, a short text, or nothing', () => {
    const now = new Date(NOW)
    expect(parseEta('2026-12-01T14:00:00-08:00', now)).toBe('2026-12-01T14:00:00-08:00')
    expect(parseEta(' 2026-12-01T22:00Z ', now)).toBe('2026-12-01T22:00Z')
    expect(parseEta('45m', now)).toBe(at(11, 30, 18, 5))
    expect(parseEta('2h', now)).toBe(at(11, 30, 19, 20))
    expect(parseEta('1h30m', now)).toBe(at(11, 30, 18, 50))
    expect(parseEta('1h 30m', now)).toBe(at(11, 30, 18, 50))
    expect(parseEta('2d', now)).toBe(at(12, 2, 17, 20))
    expect(parseEta('2 h after your OK', now)).toBe('2 h after your OK')
    expect(parseEta('a day  after your OK', now)).toBe('a day after your OK')
    expect(parseEta('x'.repeat(24), now)).toBe('x'.repeat(24))
    for (const empty of [null, '', '  ']) {
      expect(parseEta(empty, now)).toBeNull()
    }
  })

  test('what looks like a time but can’t be read is refused, and so is long text', () => {
    const now = new Date(NOW)
    for (const bad of [
      '2026-12-01', '2026-12-01T14:00:00', '2026-13-01T14:00:00Z', '2026-02-30T14:00:00Z', '2026-12-01T25:00:00Z', '2026-12-01 2 PM',
      '3 PM', '17:30', 'Wed 2 PM', 'Dec 19', 'tomorrow', 'in 2 hours', '2 h', '1.5h', '90s', '2w', '-30m', '30m2h', '45',
    ]) {
      expect(() => parseEta(bad, now)).toThrow(/can’t be read as a time/)
    }

    expect(() => parseEta('0m', now)).toThrow(/longer than zero/)
    expect(() => parseEta('99999999999d', now)).toThrow(/too far/)
    expect(() => parseEta('x'.repeat(25), now)).toThrow(/24 characters/)
    expect(() => parseEta(45, now)).toThrow(/must be/)
  })

  test('clock formats: today, another day within a week, later', () => {
    expect(eta(at(11, 30, 22, 45))).toBe('10:45 PM (in 5 h)')
    expect(eta(at(11, 30, 18, 0))).toBe('6:00 PM (in 40 min)')
    expect(eta(at(12, 1, 0, 0))).toBe('Tue 12 AM (in 7 h)')
    expect(eta(at(12, 2, 14))).toBe('Wed 2 PM (in 2 days)')
    expect(eta(at(12, 2, 14, 30))).toBe('Wed 2:30 PM (in 2 days)')
    expect(eta(at(12, 6, 9))).toBe('Sun 9 AM (in 6 days)')
    // A week on, the weekday would read as today.
    expect(eta(at(12, 7, 9))).toBe('Dec 7 (in 7 days)')
    expect(eta(at(12, 19, 9))).toBe('Dec 19 (in 19 days)')
    // The same moment written in another zone shows as the local clock.
    expect(eta(new Date(2026, 11, 2, 14).toISOString())).toBe('Wed 2 PM (in 2 days)')
  })

  test('the time left: minutes, then half hours to 3, then hours, then days', () => {
    const left = (minutes: number) => {
      const shown = showEta(isoLocal(new Date(NOW + minutes * 60_000)), new Date(NOW))

      return shown.kind === 'time' ? shown.note : ''
    }
    expect([0.5, 1, 59, 60, 80, 90, 150, 175, 200, 35 * 60, 36 * 60, 49 * 60].map(left)).toEqual([
      'in 1 min', 'in 1 min', 'in 59 min', 'in 1 h', 'in 1.5 h', 'in 1.5 h', 'in 2.5 h', 'in 3 h', 'in 3 h', 'in 35 h', 'in 2 days', 'in 2 days',
    ])
  })

  test('a passed time is late, a text shows as it is, nothing shows nothing', () => {
    expect(eta(at(11, 30, 16, 10))).toBe('late (was 4:10 PM)')
    expect(eta(at(11, 30, 17, 20))).toBe('late (was 5:20 PM)')
    expect(eta(at(11, 29, 14))).toBe('late (was Sun 2 PM)')
    expect(eta(at(11, 20, 14))).toBe('late (was Nov 20)')
    expect(eta('2 h after your OK')).toBe('2 h after your OK')
    expect(eta('')).toBe('')
  })

  test('a file’s eta loads; missing, null and wrong types load as none', () => {
    const loaded = parseChecklist(
      JSON.stringify({
        version: 1,
        items: [undefined, null, 5, {}, '', '2 h after your OK', at(12, 1, 9)].map(value => ({ status: 'queued', title: 'x', eta: value })),
      }),
    )
    expect(loaded.kind === 'ok' && loaded.list.items.map(item => item.eta)).toEqual(['', '', '', '', '', '2 h after your OK', at(12, 1, 9)])
  })

  test('set and add take an eta; null or empty removes the key', () => {
    const updated = isoLocal(new Date(NOW))
    const itemOf = (raw: Record<string, unknown>, id: string) =>
      (raw.items as Record<string, unknown>[]).find(item => item.id === id) as Record<string, unknown>

    const { raw } = applyOperations(
      FIXTURE,
      [
        { op: 'set', match: '2', eta: '45m' },
        { op: 'set', match: '5', eta: '2 h after your OK' },
        { op: 'add', id: '8', title: 'Later', eta: '1h30m' },
      ],
      updated,
    )
    expect(itemOf(raw, '2').eta).toBe(at(11, 30, 18, 5))
    expect(itemOf(raw, '5').eta).toBe('2 h after your OK')
    expect(itemOf(raw, '8').eta).toBe(at(11, 30, 18, 50))
    expect(itemOf(raw, '3')).not.toHaveProperty('eta')

    const kept = applyOperations(raw, [{ op: 'set', match: '2', progress: 5 }], updated)
    expect(itemOf(kept.raw, '2').eta).toBe(at(11, 30, 18, 5))
    for (const empty of [null, '']) {
      const cleared = applyOperations(raw, [{ op: 'set', match: '2', eta: empty }], updated)
      expect(itemOf(cleared.raw, '2')).not.toHaveProperty('eta')
    }

    expect(() => applyOperations(FIXTURE, [{ op: 'set', match: '2', eta: '3 PM' }], updated)).toThrow(/can’t be read as a time/)
  })

  test('marking an item done clears its eta, and a done item takes none', () => {
    const updated = isoLocal(new Date(NOW))
    const archive = [{ date: '2026-11-29', items: [{ status: 'done', id: '9', title: 'Earlier', eta: 'kept' }] }]
    const source = { ...FIXTURE, archive, items: FIXTURE.items.map(item => (item.id === '2' ? { ...item, eta: at(12, 1, 9) } : item)) }
    const { raw } = applyOperations(source, [{ op: 'set', match: '2', status: 'done' }], updated)
    const item = (raw.items as Record<string, unknown>[]).find(entry => entry.id === '2')
    expect(item).not.toHaveProperty('eta')
    expect(item?.doneAt).toBe(updated)
    expect(raw.archive).toEqual(archive)

    applyOperations(source, [{ op: 'set', match: '2', status: 'done', eta: null }], updated)
    expect(() => applyOperations(source, [{ op: 'set', match: '1', eta: '2h' }], updated)).toThrow(/done/)
    expect(() => applyOperations(source, [{ op: 'add', title: 'x', status: 'done', eta: '2h' }], updated)).toThrow(/done/)
  })

  test('the tool writes the eta, returns it in its text, and refuses a bad one', async ($, on) => {
    const { state } = world(on, { [FILE]: JSON.stringify(FIXTURE) })
    await start($)

    const ran = await $.tool.call({
      tool: TOOL,
      operations: [
        { op: 'set', match: 'checklist pane', eta: '40m' },
        { op: 'set', match: '2', eta: at(12, 2, 14) },
        { op: 'set', match: '5', eta: '2 h after your OK' },
      ],
    })
    expect(ran.isError).toBeUndefined()
    expect(String(ran.result)).toContain('- Checklist pane: on feat/pane, 40%, ETA 6:00 PM (in 40 min)\n')
    expect(String(ran.result)).toContain('- 2. Fix the squad bug: starts 12:01 AM Tue, ETA Wed 2 PM (in 2 days)\n')
    expect(String(ran.result)).toContain('- 3. Parties for 2v2\n')
    expect(String(ran.result)).toContain('- 5. Balance pass: your go, ETA 2 h after your OK\n')

    const before = state.files.get(FILE)
    const refused = await $.tool.call({ tool: TOOL, operations: [{ op: 'set', match: '2', eta: 'Wed 2 PM' }] })
    expect(refused.isError).toBe(true)
    expect(state.files.get(FILE)).toBe(before)

    const schema = state.toolSchema as { properties: { operations: { items: { properties: Record<string, { type: unknown }> } } } }
    expect(schema.properties.operations.items.properties.eta?.type).toEqual(['string', 'null'])
    expect(state.toolDescription).toMatch(/set:.*\beta\b/)
    expect(state.toolDescription).toMatch(/add:.*`eta`/)
  })

  const WITH_ETA = {
    ...FIXTURE,
    items: FIXTURE.items.map(item => {
      const etas: Record<string, string> = {
        'Checklist pane': at(11, 30, 18, 0),
        'Fix the squad bug': at(11, 30, 16, 10),
        'Parties for 2v2': at(12, 2, 14),
        'Balance pass': '2 h after your OK',
        'Ship the login page': at(12, 19, 9),
      }

      return item.title in etas ? { ...item, eta: etas[item.title] } : item
    }),
  }

  test('a wide pane has an ETA column after Progress', async ($, on) => {
    world(on, { [FILE]: JSON.stringify(WITH_ETA) })
    await start($)

    for (const surface of ['desktop', 'terminal', 'mobile'] as const) {
      for (const columns of [110, WIDE]) {
        const ui = await mount($, surface, columns)
        await openDone(ui)
        expect(await rowText(ui, 'table-head')).toMatch(/Where.*Progress\s*ETA$/)
        expect(await rowText(ui, 'row-in_progress-0')).toMatch(/on feat\/pane.*40%\s*6:00 PM\s*in 40 min$/)
        expect(await rowText(ui, 'row-queued-0')).toMatch(/late\s*was 4:10 PM$/)
        expect(await rowText(ui, 'row-queued-1')).toMatch(/Wed 2 PM\s*in 2 days$/)
        expect(await rowText(ui, 'row-waiting-0')).toMatch(/your go\s*2 h after your OK$/)
        expect(await rowText(ui, 'row-done-0')).toMatch(/100%\s*$/)
        await ui.unmount()
      }
    }
  })

  test('medium and narrow panes put the ETA under the progress bar', async ($, on) => {
    world(on, { [FILE]: JSON.stringify(WITH_ETA) })
    await start($)

    for (const columns of [80, 109, 79, NARROW]) {
      const ui = await mount($, 'desktop', columns)
      await openDone(ui)
      expect(await rowText(ui, 'table-head')).toMatch(/Progress\/ETA$/)
      const cell = await ui.find({ key: 'progress-eta-row-in_progress-0' })
      expect(cell?.text).toMatch(/40%\s*6:00 PM\s*in 40 min$/)
      expect(cell?.props.width).toBe(12)
      expect(await rowText(ui, 'row-queued-0')).toMatch(/late\s*was 4:10 PM$/)
      expect(await rowText(ui, 'row-waiting-0')).toMatch(/2 h after your OK$/)
      expect(await rowText(ui, 'row-done-0')).toMatch(/100%\s*$/)
      await ui.unmount()
    }
  })

  test('late is in the warning color, other times are not', async ($, on) => {
    world(on, { [FILE]: JSON.stringify(WITH_ETA) })
    await start($)

    for (const columns of [WIDE, 92, NARROW]) {
      const ui = await mount($, 'desktop', columns)
      const found = await ui.findAll({ type: 'Text' })
      expect(found.find(one => one.text === 'late')?.props.color).toBe('warning')
      expect(found.find(one => one.text === '6:00 PM')?.props.color).toBeUndefined()
      await ui.unmount()
    }
  })

  test('without an open item’s ETA there is no ETA column', async ($, on) => {
    const doneOnly = { ...FIXTURE, items: FIXTURE.items.map(item => (item.status === 'done' ? { ...item, eta: at(12, 1, 9) } : item)) }
    const { state, clock } = world(on, { [FILE]: JSON.stringify(FIXTURE) })
    await start($)

    for (const list of [FIXTURE, doneOnly]) {
      state.files.set(FILE, JSON.stringify(list))
      state.mtime += 1
      await clock.advance(3000)
      for (const columns of [WIDE, 92, NARROW]) {
        const ui = await mount($, 'desktop', columns)
        expect(await rowText(ui, 'table-head')).toMatch(/Progress$/)
        expect((await texts(ui)).join(' ')).not.toMatch(/ETA/)
        await ui.unmount()
      }
    }
  })

  test('the widget shows the current task’s ETA', async ($, on) => {
    const { clock } = world(on, { [FILE]: JSON.stringify(WITH_ETA) })
    await start($)
    const widget = { ...PANE, props: { ...PANE.props, placement: 'widget' as const }, surface: 'desktop' as const }
    const ui = await $.ui.mount(widget)
    expect(await rowText(ui, 'glance-eta')).toBe('ETA 6:00 PM (in 40 min)')

    await clock.advance(41 * 60_000)
    expect(await rowText(ui, 'glance-eta')).toBe('ETA late (was 6:00 PM)')
    const late = (await ui.findAll({ type: 'Text' })).find(one => one.text.startsWith('ETA late'))
    expect(late?.props.color).toBe('warning')
    await ui.unmount()
  })

  test('an open pane keeps the time left current, and writes nothing until a shown text changes', async ($, on) => {
    const { clock } = world(on, { [FILE]: JSON.stringify(WITH_ETA) })
    const writes: string[] = []
    on('state.set', (_, e, next) => {
      writes.push(String(e.key))

      return next(e)
    })
    await start($)
    const ui = await mount($, 'desktop', WIDE)
    expect(await rowText(ui, 'row-in_progress-0')).toMatch(/in 40 min$/)

    writes.length = 0
    await clock.advance(25_000)
    expect(writes).toEqual([])

    await clock.advance(10_000)
    expect(await rowText(ui, 'row-in_progress-0')).toMatch(/in 39 min$/)
    expect(writes).toEqual(['etas'])

    await clock.advance(40 * 60_000)
    expect(await rowText(ui, 'row-in_progress-0')).toMatch(/late\s*was 6:00 PM$/)
    await ui.unmount()
  })
})
