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
const GAP = 2;

class InputError extends Error {}

// One line of plain text: no line breaks, no runs of spaces at the ends.
const text = (v) => (v == null ? "" : String(v)).replace(/\s+/g, " ").trim();
// Width in characters, not UTF-16 units.
const width = (s) => [...s].length;
const pad = (s, w) => s + " ".repeat(Math.max(0, w - width(s)));
// The most characters a task or its detail may show, so each row fits on one line. Longer text is cut and ends
// in "…".
const MAX_TITLE = 32;
const MAX_DETAIL = 40;
const cut = (s, max) => (width(s) <= max ? s : [...s].slice(0, max - 1).join("").trimEnd() + "…");

// bar(60) is "██████░░░░ 60%": ten cells, one filled per 10%, rounded down.
function bar(progress) {
  const p = Math.max(0, Math.min(100, Math.round(Number(progress) || 0)));
  const full = Math.floor(p / 10);
  return "█".repeat(full) + "░".repeat(10 - full) + ` ${p}%`;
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

// A summary value that looks like a commit id goes in code; others in bold.
function summaryPart({ label, value }) {
  const l = text(label);
  const v = text(value);
  if (!v) return l;
  const shown = /^[0-9a-f]{7,40}$/.test(v) ? `\`${v}\`` : `**${v}**`;
  return l ? `${l} ${shown}` : shown;
}

function render(list) {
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
      });
    }
  }

  const widths = HEADERS.map((h, c) => Math.max(width(h), ...rows.map((r) => width(r.cells[c]))));
  const last = HEADERS.length - 1;
  const line = (mark, cells) =>
    mark + cells.map((cell, c) => (c < last ? pad(cell, widths[c] + GAP) : cell)).join("");
  const full = 3 + widths.reduce((a, w) => a + w, 0) + GAP * last;

  const out = [];
  out.push(`# ${text(list.project) || "Project"} progress`, "");
  const head = [`**Updated ${formatUpdated(list.updated)}**`, ...summary.map(summaryPart).filter(Boolean)];
  out.push(head.join(" · "), "");
  out.push("```diff");
  out.push(line("   ", HEADERS).trimEnd());
  out.push(line("   ", widths.map((w) => "-".repeat(w))).trimEnd());
  for (const r of rows) {
    const s = line(r.mark, r.cells);
    out.push(r.queued ? `${pad(s, full)} @@` : s.trimEnd());
  }
  out.push("```", "");
  out.push(`Key: \`!\` in progress · \`@@\` queued (starts on its own) · \`-\` waiting on ${owner} · \`+\` done`);
  return out.join("\n") + "\n";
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
  const md = render(list);
  // Write a temporary file and rename it, so a reader never sees half a file.
  const tmp = `${dest}.${process.pid}.tmp`;
  writeFileSync(tmp, md);
  renameSync(tmp, dest);
}

try {
  main();
} catch (e) {
  process.stderr.write(`render-list: ${e instanceof InputError ? e.message : e.stack}\n`);
  process.exit(1);
}
