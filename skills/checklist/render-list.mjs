#!/usr/bin/env node
// Renders a project's checklist: reads .list.json and writes .list.md next
// to it.
//
// Usage: node render-list.mjs [project folder]
//
// The folder defaults to the current one. .list.md gets a title, a bold
// summary line, and the items in a column-aligned text table inside a
// ```diff block, where diff highlighting colors each row by its mark:
// "!" in progress, "@@ ... @@" queued, "-" waiting on the owner, "+" done.
// The time in `updated` is shown in 12-hour local time (the TZ variable
// picks the zone).
//
// When an open item has an "eta", an ETA column follows PROGRESS: "10:45 AM"
// today, "Wed 2 PM" less than a week away, "Dec 19" beyond that, "late" for
// a time that has passed, or the item's text. It leaves out the time left,
// which would be wrong as soon as the file is read later.
//
// Done items finished on an earlier day than today move from "items" into
// "archive", one entry per day, newest first, and .list.json is saved with
// the move. A done item without a "doneAt" time gets the current one, so it
// is archived the next day. The archive is listed under the table, by day.
// SK_LIST_NOW sets the current time, for tests.
//
// A top-level "usage" object adds a "Weekly usage" block at the very
// bottom: the usage week as a Sunday-to-Saturday calendar table, each day's
// notes, and the current weekly percent with the reset time.
//
// Needs only Node. On bad input it prints why to stderr, exits 1, and
// leaves .list.md as it was.

import { readFileSync, writeFileSync, renameSync } from "node:fs";
import { join, resolve } from "node:path";

const GROUPS = [
  { status: "in_progress", mark: "!  ", label: () => "IN PROGRESS" },
  { status: "queued", mark: "@@ ", label: () => "QUEUED" },
  { status: "waiting", mark: "-  ", label: (owner) => `WAITING ON ${owner.toUpperCase()}` },
  { status: "done", mark: "+  ", label: () => "DONE" },
];
const HEADERS = ["STATUS", "#", "TASK", "WHERE / WAITS FOR", "PROGRESS"];
const ETA_HEADER = "ETA";
const GAP = 2;

class InputError extends Error {}

// One line of plain text: no line breaks, no runs of spaces at the ends.
const text = (v) => (v == null ? "" : String(v)).replace(/\s+/g, " ").trim();
// Width in characters, not UTF-16 units.
const width = (s) => [...s].length;
const pad = (s, w) => s + " ".repeat(Math.max(0, w - width(s)));
// The most characters a task, its detail or an ETA's text may show, so each row fits on one line. Longer text is cut and ends
// in "…".
const MAX_TITLE = 32;
const MAX_DETAIL = 40;
const MAX_ETA = 24;
const cut = (s, max) => (width(s) <= max ? s : [...s].slice(0, max - 1).join("").trimEnd() + "…");

// bar(60) is "██████░░░░ 60%": ten cells, one filled per 10%, rounded down.
function bar(progress) {
  const p = Math.max(0, Math.min(100, Math.round(Number(progress) || 0)));
  const full = Math.floor(p / 10);
  return "█".repeat(full) + "░".repeat(10 - full) + ` ${p}%`;
}

// "2026-11-30": the calendar day of a time in the local time zone.
function localDay(d) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { year: "numeric", month: "2-digit", day: "2-digit" })
      .formatToParts(d).map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day}`;
}

// The current time as an ISO 8601 timestamp with the local offset.
function isoLocal(d) {
  const off = -d.getTimezoneOffset();
  const two = (n) => String(Math.floor(Math.abs(n))).padStart(2, "0");
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
    }).formatToParts(d).map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}` +
    `${off < 0 ? "-" : "+"}${two(off / 60)}:${two(off % 60)}`;
}

// Moves done items finished before today into list.archive. Returns true
// when the list changed.
function archiveDone(list, now) {
  let changed = false;
  const today = localDay(now);
  const keep = [];
  for (const item of list.items ?? []) {
    if (item?.status !== "done") { keep.push(item); continue; }
    let at = new Date(item.doneAt);
    if (!item.doneAt || Number.isNaN(at.getTime())) {
      item.doneAt = isoLocal(now);
      at = now;
      changed = true;
    }
    const day = localDay(at);
    if (day >= today) { keep.push(item); continue; }
    list.archive ??= [];
    let entry = list.archive.find((e) => e?.date === day);
    if (!entry) {
      entry = { date: day, items: [] };
      list.archive.push(entry);
      list.archive.sort((a, b) => String(b?.date).localeCompare(String(a?.date)));
    }
    (entry.items ??= []).push(item);
    changed = true;
  }
  if (changed) list.items = keep;
  return changed;
}

// "Mon Nov 30 2026" for a "2026-11-30" day.
function formatDay(day) {
  const d = new Date(`${day}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return text(day);
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC",
    }).formatToParts(d).map((x) => [x.type, x.value]),
  );
  return `${p.weekday} ${p.month} ${p.day} ${p.year}`;
}

// "5:20 PM PST, Mon Nov 30 2026" in the local time zone.
function formatUpdated(value) {
  const d = value ? new Date(value) : new Date();
  if (Number.isNaN(d.getTime())) return text(value);
  const time = new Intl.DateTimeFormat("en-US", {
    hour: "numeric", minute: "2-digit", hour12: true, timeZoneName: "short",
  }).format(d);
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      weekday: "short", month: "short", day: "numeric", year: "numeric",
    }).formatToParts(d).map((p) => [p.type, p.value]),
  );
  return `${time}, ${parts.weekday} ${parts.month} ${parts.day} ${parts.year}`;
}

// "Sat 10 PM" or "Sat 10:30 PM" in the local time zone.
function weekdayClock(d) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { weekday: "short", hour: "numeric", minute: "2-digit", hour12: true })
      .formatToParts(d).map((x) => [x.type, x.value]),
  );
  return `${p.weekday} ${p.hour}${p.minute === "00" ? "" : `:${p.minute}`} ${p.dayPeriod}`;
}

// An open item's ETA: a time in the formats named at the top, or its text.
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
function formatEta(value, now) {
  const eta = typeof value === "string" ? text(value) : "";
  const d = ISO_TIME.test(eta) ? new Date(eta) : null;
  if (!d || Number.isNaN(d.getTime())) return cut(eta, MAX_ETA);
  const [day, today] = [localDay(d), localDay(now)];
  const days = Math.abs(noon(day) - noon(today)) / DAY_MS;
  const when = days === 0 ? new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", hour12: true }).format(d)
    : days < 7 ? weekdayClock(d)
    : `${MONTHS[d.getMonth()]} ${d.getDate()}`;
  return (d <= now ? `late (was ${when})` : when).replace(/\s/g, " ");
}

// A summary value that looks like a commit id goes in code; others in bold.
function summaryPart({ label, value }) {
  const l = text(label);
  const v = text(value);
  if (!v) return l;
  const shown = /^[0-9a-f]{7,40}$/.test(v) ? `\`${v}\`` : `**${v}**`;
  return l ? `${l} ${shown}` : shown;
}

// ---------------------------------------------------------------- weekly usage

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
// One decimal at most.
const round = (v) => Math.round(v * 10) / 10;
const points = (v) => `${v < 0 ? "−" : "+"}${round(Math.abs(v))}`;
const percent = (v) => `${round(v)}%`;
const noon = (date) => new Date(`${date}T12:00:00Z`);

function checkUsage(usage) {
  if (usage === undefined || usage === null) return;
  if (typeof usage !== "object" || Array.isArray(usage)) throw new InputError('"usage" isn\'t an object');
  if (usage.days !== undefined && !Array.isArray(usage.days)) throw new InputError('"usage.days" isn\'t a list');
}

// The usage days in date order, each with its kind (past, today, planned),
// the points it used (end - start) and its budget: its cap minus its start,
// or for a planned day minus where the day before stops (that day's cap if
// planned, its end otherwise, or the higher of end and cap for today).
function usageDays(usage, today) {
  const raw = (usage.days ?? [])
    .filter((d) => d && typeof d === "object" && DATE.test(String(d.date)))
    .sort((a, b) => String(a.date).localeCompare(String(b.date)));
  const days = [];
  for (const d of raw) {
    const start = num(d.start);
    const end = num(d.end);
    const cap = num(d.cap);
    const kind = d.date === today ? "today" : d.planned === true || (d.date > today && end === null) ? "planned" : "past";
    const prev = days[days.length - 1];
    let base = kind === "planned" ? null : start;
    if (base === null && prev) {
      base = prev.kind === "planned" ? prev.cap
        : prev.kind === "today" && prev.cap !== null && prev.end !== null ? Math.max(prev.cap, prev.end)
        : (prev.end ?? prev.cap);
    }
    const at = noon(d.date);
    days.push({
      date: d.date, day: at.getUTCDate(), month: at.getUTCMonth(), weekday: at.getUTCDay(),
      kind, end, cap,
      used: kind !== "planned" && start !== null && end !== null ? end - start : null,
      budget: cap === null ? null : Math.max(0, cap - (base ?? 0)),
      note: text(d.note),
    });
  }
  return days;
}

// "Sat 10 PM" in the local time zone, minutes only when not on the hour.
function formatReset(value) {
  const d = new Date(value);
  return !value || Number.isNaN(d.getTime()) ? "" : weekdayClock(d);
}

function usageCell(day, isFirst) {
  const name = isFirst || day.day === 1 ? `${MONTHS[day.month]} ${day.day}` : String(day.day);
  if (day.kind === "planned") {
    const plan = [day.budget === null ? "" : `budget ${points(day.budget)}`, day.cap === null ? "" : `stop at ${percent(day.cap)}`]
      .filter(Boolean).join(", ") || "planned";
    return `_${name} · ${plan}_`;
  }
  const parts = [name];
  if (day.kind === "today") parts.push("today");
  if (day.used !== null || day.end !== null) {
    parts.push([day.used === null ? "" : points(day.used), day.end === null ? "" : `→ ${percent(day.end)}`].filter(Boolean).join(" "));
  }
  if (day.cap !== null && day.used !== null && day.budget !== null) {
    parts.push(`${day.used > day.budget ? "over " : ""}cap ${percent(day.cap)}`);
  }
  const cell = parts.join(" · ");
  return day.kind === "today" ? `**${cell}**` : cell;
}

function renderUsage(usage, now) {
  const today = DATE.test(String(usage.now?.date)) ? usage.now.date : localDay(now);
  const days = usageDays(usage, today);
  const out = ["", `## ${text(usage.title) || "Weekly usage"}`, ""];
  if (days.length === 0) {
    out.push("No days yet.");
  } else {
    const byDate = new Map(days.map((d) => [d.date, d]));
    const first = days[0];
    const last = days[days.length - 1];
    out.push(`| ${WEEKDAYS.join(" | ")} |`, `|${" :-- |".repeat(7)}`);
    const from = noon(first.date).getTime() - first.weekday * DAY_MS;
    const to = noon(last.date).getTime() + (6 - last.weekday) * DAY_MS;
    for (let ms = from; ms <= to; ms += 7 * DAY_MS) {
      const cells = [];
      for (let i = 0; i < 7; i += 1) {
        const day = byDate.get(new Date(ms + i * DAY_MS).toISOString().slice(0, 10));
        cells.push(day ? usageCell(day, day === first) : "");
      }
      out.push(`| ${cells.join(" | ")} |`);
    }
    const notes = days.filter((d) => d.note);
    if (notes.length > 0) out.push("");
    for (const d of notes) out.push(`- ${WEEKDAYS[d.weekday]} ${MONTHS[d.month]} ${d.day}: ${d.note}`);
  }
  const weekly = num(usage.now?.weekly);
  const reset = formatReset(usage.resets);
  const footer = [weekly === null ? "" : `Now **${percent(weekly)}**`, reset ? `resets ${reset}` : ""].filter(Boolean).join(" · ");
  if (footer) out.push("", footer);
  return out;
}

function render(list, now = new Date()) {
  if (!list || typeof list !== "object" || Array.isArray(list)) {
    throw new InputError("the file doesn't hold a JSON object");
  }
  if (list.version !== 1) {
    throw new InputError(`unsupported version ${JSON.stringify(list.version)} (this renderer reads version 1)`);
  }
  const items = list.items ?? [];
  if (!Array.isArray(items)) throw new InputError('"items" isn\'t a list');
  const summary = list.summary ?? [];
  if (!Array.isArray(summary)) throw new InputError('"summary" isn\'t a list');
  const archive = list.archive ?? [];
  if (!Array.isArray(archive)) throw new InputError('"archive" isn\'t a list');
  checkUsage(list.usage);
  const owner = text(list.owner) || "you";
  items.forEach((item, i) => {
    if (!GROUPS.some((g) => g.status === item?.status)) {
      throw new InputError(`item ${i + 1} has an unknown status ${JSON.stringify(item?.status)}`);
    }
  });

  const rows = [];
  for (const group of GROUPS) {
    for (const item of items) {
      if (item?.status !== group.status) continue;
      const progress =
        group.status === "in_progress" ? bar(item.progress)
        : group.status === "done" ? "100%"
        : "";
      rows.push({
        mark: group.mark,
        queued: group.status === "queued",
        cells: [group.label(owner), text(item.id), cut(text(item.title), MAX_TITLE), cut(text(item.detail), MAX_DETAIL), progress],
        eta: group.status === "done" ? "" : formatEta(item.eta, now),
      });
    }
  }

  const headers = [...HEADERS];
  if (rows.some((r) => r.eta)) {
    headers.push(ETA_HEADER);
    for (const r of rows) r.cells.push(r.eta);
  }
  const widths = headers.map((h, c) => Math.max(width(h), ...rows.map((r) => width(r.cells[c]))));
  const last = headers.length - 1;
  const line = (mark, cells) =>
    mark + cells.map((cell, c) => (c < last ? pad(cell, widths[c] + GAP) : cell)).join("");
  const full = 3 + widths.reduce((a, w) => a + w, 0) + GAP * last;

  const out = [];
  out.push(`# ${text(list.project) || "Project"} progress`, "");
  const head = [`**Updated ${formatUpdated(list.updated)}**`, ...summary.map(summaryPart).filter(Boolean)];
  out.push(head.join(" · "), "");
  out.push("```diff");
  out.push(line("   ", headers).trimEnd());
  out.push(line("   ", widths.map((w) => "-".repeat(w))).trimEnd());
  for (const r of rows) {
    const s = line(r.mark, r.cells);
    out.push(r.queued ? `${pad(s, full)} @@` : s.trimEnd());
  }
  out.push("```", "");
  out.push(`Key: \`!\` in progress · \`@@\` queued (starts on its own) · \`-\` waiting on ${owner} · \`+\` done`);

  const days = archive.filter((e) => Array.isArray(e?.items) && e.items.length > 0);
  if (days.length > 0) out.push("", "## Archive");
  for (const entry of days) {
    const cells = entry.items.map((i) => [text(i?.id), cut(text(i?.title), MAX_TITLE), cut(text(i?.detail), MAX_DETAIL)]);
    const w = [0, 1].map((c) => Math.max(...cells.map((r) => width(r[c]))));
    out.push("", `**${formatDay(entry.date)}**`, "", "```diff");
    for (const r of cells) out.push(("+  " + pad(r[0], w[0] + GAP) + pad(r[1], w[1] + GAP) + r[2]).trimEnd());
    out.push("```");
  }
  if (list.usage !== undefined && list.usage !== null) out.push(...renderUsage(list.usage, now));
  return out.join("\n") + "\n";
}

// Write a temporary file and rename it, so a reader never sees half a file.
function save(path, data) {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, data);
  renameSync(tmp, path);
}

function main() {
  const dir = resolve(process.argv[2] ?? ".");
  const src = join(dir, ".list.json");
  const dest = join(dir, ".list.md");
  let list;
  try {
    list = JSON.parse(readFileSync(src, "utf8"));
  } catch (e) {
    throw new InputError(e.code === "ENOENT" ? `no .list.json in ${dir}` : `can't read ${src}: ${e.message}`);
  }
  const now = process.env.SK_LIST_NOW ? new Date(process.env.SK_LIST_NOW) : new Date();
  if (Number.isNaN(now.getTime())) throw new InputError(`SK_LIST_NOW isn't a time: ${process.env.SK_LIST_NOW}`);
  render(list, now); // checks the input before anything moves
  const changed = archiveDone(list, now);
  const md = render(list, now);
  if (changed) save(src, JSON.stringify(list, null, 2) + "\n");
  save(dest, md);
}

try {
  main();
} catch (e) {
  process.stderr.write(`render-list: ${e instanceof InputError ? e.message : e.stack}\n`);
  process.exit(1);
}
