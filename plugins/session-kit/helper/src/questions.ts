import type { TimerHandle } from "./clock.ts";
import type { Daemon, DiscordMessage } from "./daemon.ts";
import type { DefaultAnswer, ListenerEvent, ParsedAnswer } from "./events.ts";
import type { Inbound } from "./inbound.ts";
import { readTailLines } from "./names.ts";
import { NO_MENTIONS, type OutboxEntry } from "./outbound.ts";
import { RequestError } from "./server.ts";
import type { SessionEntry } from "./state.ts";
import { WAKE_PROMPT_START } from "./wake.ts";

const MINUTE = 60_000;

/**
 * When a question's steps come. The question goes to Discord as soon as it's asked (with `holdWhileAtComputer`
 * on, the first time the user has been away `awayMinutes` while it's still open); the reminder and the defaults
 * count from then.
 */
export interface QuestionTiming {
  /** No answer this long after the question went to Discord: remind the user. */
  remindAfterMs: number;
  /** No answer this long after the question went to Discord: take the defaults and work autonomously. */
  autonomousAfterMs: number;
  /** Check-ins after going autonomous, until `send --done`. */
  checkinEveryMs: number;
  /** A run that never says `--done` stops getting check-ins after this many. */
  maxCheckins: number;
}

export const QUESTION_TIMING: QuestionTiming = {
  remindAfterMs: 30 * MINUTE,
  autonomousAfterMs: 60 * MINUTE,
  checkinEveryMs: 60 * MINUTE,
  maxCheckins: 24,
};

export const ANSWERED_AT_KEYBOARD = "Answered at the keyboard.";
export const AUTONOMOUS_POST = "No answer after an hour: took the defaults and working autonomously.";
export const REMINDER_POST = "Reminder: this session is still waiting for your answer to the question above.";
export const REPLY_HINT = "Reply like `1a 2b`, or in your own words.";

export interface AskOption {
  label: string;
  description: string;
}

/** One question from AskUserQuestion's `tool_input.questions`. */
export interface AskItem {
  question: string;
  header?: string;
  options: AskOption[];
  multiSelect?: boolean;
}

/** A session's open question (or the last one), kept in `sessions.json`. */
export interface QuestionRecord {
  id: string;
  toolUseId: string | null;
  /** The session's transcript, read before each step to see whether the user closed the dialog. */
  transcriptPath?: string | null;
  items: AskItem[];
  askedAt: number;
  status: "open" | "answered" | "defaulted";
  /** When the question was let go to Discord. Until then it waits in the outbox for the user to be away. */
  postedAt: number | null;
  /** When the reminder was queued. It too waits for the user to be away. */
  remindedAt: number | null;
  closedAt: number | null;
  source: "discord" | "keyboard" | null;
  /** The Discord messages the question went out as, so a keyboard answer can edit them. */
  posts: { channelId: string; messageId: string }[];
  /** When the defaults were taken; check-ins count from here. */
  autonomousAt: number | null;
  checkins: number;
  checkinsDone: boolean;
  /** A reply came after the defaults were taken (only the first counts). */
  lateAnswered: boolean;
}

function letter(index: number): string {
  return String.fromCharCode(97 + index);
}

/** The post: numbered questions, lettered options with their descriptions, and how to reply. */
export function formatQuestions(items: readonly AskItem[]): string {
  const lines = ["This session is waiting for an answer:"];
  items.forEach((item, i) => {
    lines.push(`${i + 1}. ${item.question}`);
    item.options.forEach((option, j) => {
      lines.push(`${letter(j)}) ${option.label}${option.description ? `: ${option.description}` : ""}`);
    });
  });
  lines.push(REPLY_HINT);
  return lines.join("\n");
}

/** Each question's default: the option whose label ends in "(Default)" or "(Recommended)", else the first. */
export function takeDefaults(items: readonly AskItem[]): DefaultAnswer[] {
  return items.map((item, i) => {
    const marked = item.options.find((o) => /\((default|recommended)\)\s*$/i.test(o.label));
    return { number: i + 1, question: item.question, answer: (marked ?? item.options[0])?.label ?? null };
  });
}

export interface ParsedReply {
  answers: ParsedAnswer[];
  raw: string;
  missing: number[];
}

/**
 * Read a reply such as `1a 2b` (or a bare letter when there is one question; `1ac` for a multi-select one).
 * Anything else (words, a number or letter that does not exist, a question answered twice) passes through
 * as `raw` with no answers, for the session to read.
 */
export function parseReply(text: string, items: readonly AskItem[]): ParsedReply {
  const raw: ParsedReply = { answers: [], raw: text, missing: [] };
  const trimmed = text.trim();
  const pairs: [number, string][] = [];
  if (items.length === 1 && /^[a-z]$/i.test(trimmed)) {
    pairs.push([1, trimmed.toLowerCase()]);
  } else if (/^(?:\d+\s*[a-z]+[\s,;]*)+$/i.test(trimmed)) {
    for (const m of trimmed.matchAll(/(\d+)\s*([a-z]+)/gi)) pairs.push([Number(m[1]), m[2]!.toLowerCase()]);
  } else {
    return raw;
  }
  const answers: ParsedAnswer[] = [];
  const seen = new Set<number>();
  for (const [number, letters] of pairs) {
    const item = items[number - 1];
    if (!item || seen.has(number)) return raw;
    if (letters.length > 1 && item.multiSelect !== true) return raw;
    seen.add(number);
    for (const l of letters) {
      const option = item.options[l.charCodeAt(0) - 97];
      if (!option) return raw;
      answers.push({ number, letter: l, option: option.label });
    }
  }
  return { answers, raw: text, missing: items.map((_, i) => i + 1).filter((n) => !seen.has(n)) };
}

/** Words in a tool result that mean the dialog closed without an answer (the idle timeout). */
const UNANSWERED_WORDS =
  /away from (?:the |their |your )?keyboard|no response after|did not (?:answer|respond)|didn't (?:answer|respond)|no answer|not answered|without an answer|timed out|auto-continue/i;

/** Fields of a result that hold the questions or the user's own words. Their text never decides the outcome. */
const USER_FIELDS = new Set(["questions", "answers", "annotations", "response"]);

function textOf(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(textOf).join("\n");
  if (value && typeof value === "object") return Object.values(value as Record<string, unknown>).map(textOf).join("\n");
  return "";
}

function filled(value: unknown): boolean {
  return textOf(value).trim() !== "";
}

/** Notes the user typed on any question (`annotations: { [question]: { notes } }`). */
function hasNotes(annotations: unknown): boolean {
  if (!annotations || typeof annotations !== "object") return false;
  return Object.values(annotations as Record<string, unknown>).some(
    (a) => a !== null && typeof a === "object" && filled((a as Record<string, unknown>).notes),
  );
}

/**
 * Did the user answer the dialog? `tool_response` is the tool's result: `questions`, `answers` (question text
 * to the chosen label, or a list for a multi-select question) and, from the terminal, `annotations`.
 *
 * When `askUserQuestionTimeout` closes the dialog, PostToolUse still runs. The result then carries
 * `afkTimeoutMs`, and `answers` holds only what was picked before the user went idle, so the result counts as
 * unanswered. A typed `response`, a `followUp` request or notes mean the user is there. Otherwise answered
 * takes at least one non-empty answer. A text result counts as answered unless it reads like the timeout;
 * quoted questions and answers are left out of that check.
 */
export function classifyAskResponse(response: unknown): "answered" | "unanswered" {
  if (response === null || response === undefined) return "unanswered";
  if (typeof response !== "object" || Array.isArray(response)) {
    const words = textOf(response);
    return words.trim() === "" || UNANSWERED_WORDS.test(words.replace(/"[^"]*"/g, '""')) ? "unanswered" : "answered";
  }
  const r = response as Record<string, unknown>;
  if (r.afkTimeoutMs !== undefined && r.afkTimeoutMs !== null) return "unanswered";
  const other = Object.entries(r)
    .filter(([key]) => !USER_FIELDS.has(key))
    .map(([, value]) => textOf(value))
    .join("\n");
  if (UNANSWERED_WORDS.test(other)) return "unanswered";
  if (r.followUp === true || filled(r.response) || hasNotes(r.annotations)) return "answered";
  if (!("answers" in r)) return other.trim() === "" ? "unanswered" : "answered";
  const answers = r.answers;
  if (!answers || typeof answers !== "object") return "unanswered";
  return Object.values(answers as Record<string, unknown>).some(filled) ? "answered" : "unanswered";
}

/** Read `tool_input.questions` (or a request's `questions`) into items. Null when it is not a question list. */
export function readAskItems(value: unknown): AskItem[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const items: AskItem[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object") return null;
    const q = raw as Record<string, unknown>;
    if (typeof q.question !== "string" || !Array.isArray(q.options)) return null;
    const options: AskOption[] = [];
    for (const o of q.options) {
      if (!o || typeof o !== "object" || typeof (o as Record<string, unknown>).label !== "string") return null;
      const option = o as Record<string, unknown>;
      options.push({ label: option.label as string, description: typeof option.description === "string" ? option.description : "" });
    }
    items.push({
      question: q.question,
      options,
      ...(typeof q.header === "string" ? { header: q.header } : {}),
      ...(q.multiSelect === true ? { multiSelect: true } : {}),
    });
  }
  return items;
}

/**
 * Did the user type this prompt? UserPromptSubmit also runs for prompts that come from elsewhere: background
 * task notifications (the Discord listener's events among them), messages from other sessions and system
 * notes, which all start with a tag such as `<task-notification>`, and the prompt that wakes a session from
 * Discord. None of those means the user is at the keyboard.
 */
export function typedByUser(prompt: string): boolean {
  const text = prompt.trimStart();
  if (text === "" || text.startsWith(WAKE_PROMPT_START)) return false;
  return !/^<[a-z][\w-]*[\s>/]/i.test(text);
}

/** How the result of a call the user rejected in its dialog begins (Esc, or a reply such as "clarify"). */
const REJECTED_BY_USER = "The user doesn't want to proceed with this tool use.";

/**
 * Did the user close this AskUserQuestion dialog with Esc or "clarify"? Claude Code denies the call then, runs
 * no hook for it, and writes its result to the transcript as an error that opens with a fixed sentence. Only
 * the end of the transcript is read; false when the result isn't there or the file can't be read.
 */
export async function dismissedInTranscript(path: string, toolUseId: string): Promise<boolean> {
  const lines = (await readTailLines(path)) ?? [];
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (!line.includes(toolUseId) || !line.includes('"tool_result"')) continue;
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      continue; // a torn line
    }
    const content = (record as { message?: { content?: unknown } }).message?.content;
    if (!Array.isArray(content)) continue;
    for (const block of content as Record<string, unknown>[]) {
      if (block?.type !== "tool_result" || block.tool_use_id !== toolUseId) continue;
      return block.is_error === true && resultText(block.content).trimStart().startsWith(REJECTED_BY_USER);
    }
  }
  return false;
}

/** A tool result's text: a string, or the text of its text blocks. */
function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((b) => (b && typeof b === "object" && typeof (b as { text?: unknown }).text === "string" ? (b as { text: string }).text : ""))
    .join("\n");
}

function describeAnswer(event: Extract<ListenerEvent, { type: "answer" }>): string {
  const chosen = event.answers.map((a) => `${a.number}) ${a.option}`).join(", ");
  return `answer to your open question${event.late ? " (after the defaults were taken)" : ""}: ${chosen || event.raw}`;
}

/** The open item a question's posts stand for in the outbox. */
function questionKey(id: string): string {
  return `question:${id}`;
}

/**
 * Questions asked with AskUserQuestion, on Discord: recorded by the pre-ask hook and posted at once; a reminder
 * 30 minutes after the post; the defaults and an `autonomous` event 60 minutes after the post; then a check-in
 * every hour until `send --done`. With `holdWhileAtComputer` on, the question and the reminder wait until the
 * user has been away `awayMinutes` (5), and check-ins are skipped while the user is at the computer. The first
 * answer wins: a Discord reply becomes an `answer` event, and a keyboard answer edits the post to say so. A reply
 * after the defaults were taken is `late`.
 */
export class Questions {
  private readonly timers = new Map<string, TimerHandle[]>();
  private nextId = 1;

  constructor(
    private readonly daemon: Daemon,
    private readonly inbound: Inbound,
    private readonly timing: QuestionTiming = QUESTION_TIMING,
  ) {}

  install(): void {
    this.inbound.addInterceptor((session, text, message) => this.intercept(session, text, message));
    this.daemon.onSend((event) => {
      if (event.done) this.stopCheckins(event.sessionId);
    });
    // Steps skipped while Discord was off: the latest one that is due runs when it comes back on.
    this.daemon.onConfigChange((config, before) => {
      if (config.enabled && !before.enabled) this.resumeAll();
    });
    this.daemon.onOpenCheck("question", (entry) => this.isOpen(entry));
    this.daemon.onReleased((event) => {
      if (event.tag?.startsWith("question:")) this.markPosted(event.target, event.tag.slice("question:".length));
      else if (event.tag?.startsWith("reminder:")) this.reminderSent(event.target, event.tag.slice("reminder:".length));
    });
    this.daemon.onPosted((event) => {
      if (event.tag === null || !event.tag.startsWith("question:")) return;
      const id = event.tag.slice("question:".length);
      const q = this.question(event.target);
      if (!q || q.id !== id) return;
      this.save(event.target, (r) => {
        r.posts.push({ channelId: event.channelId, messageId: event.messageId });
      });
      if (q.status !== "open" && q.source === "keyboard") void this.markAnswered([{ channelId: event.channelId, messageId: event.messageId }]);
    });
    this.daemon.handlers
      .add("ask", async (req) => {
        const sessionId = typeof req.sessionId === "string" ? req.sessionId : "";
        const items = readAskItems(req.questions);
        if (sessionId === "" || items === null) throw new RequestError("invalid", "The request needs a session id and questions.");
        if (!this.daemon.currentConfig().enabled) throw new RequestError("off", "Discord is off (/discord on to turn it on)");
        const entrypoint = typeof req.entrypoint === "string" ? req.entrypoint : null;
        const cwd = typeof req.cwd === "string" ? req.cwd : null;
        if (!(await this.daemon.adopt(sessionId, entrypoint, cwd))) return { opened: false };
        const toolUseId = typeof req.toolUseId === "string" ? req.toolUseId : null;
        const transcriptPath = typeof req.transcriptPath === "string" && req.transcriptPath !== "" ? req.transcriptPath : null;
        return { opened: true, id: this.open(sessionId, toolUseId, items, transcriptPath) };
      })
      .add("answer", (req) => {
        const sessionId = typeof req.sessionId === "string" ? req.sessionId : "";
        const toolUseId = typeof req.toolUseId === "string" ? req.toolUseId : null;
        return { closed: this.answeredAtKeyboard(sessionId, toolUseId) };
      })
      // The user typed a prompt, so they are at the keyboard: an open question is settled there. This covers
      // a dialog closed with Esc or "clarify", where Claude Code denies the tool and PostToolUse never runs.
      .add("present", (req) => {
        const sessionId = typeof req.sessionId === "string" ? req.sessionId : "";
        // A prompt also means the session's chat is under way, so it gets its channel if it has none.
        if (this.daemon.currentConfig().enabled) this.daemon.channels.activate(sessionId);
        this.daemon.settlePrompts(sessionId);
        return { closed: this.answeredAtKeyboard(sessionId, null) };
      });
    this.resumeAll();
  }

  private question(sessionId: string): QuestionRecord | null {
    return (this.daemon.sessions.get(sessionId)?.question as QuestionRecord | null | undefined) ?? null;
  }

  private save(sessionId: string, mutate: (q: QuestionRecord) => void): void {
    this.daemon.sessions.update(sessionId, (e) => {
      if (e.question) mutate(e.question as unknown as QuestionRecord);
    });
  }

  private clearTimers(sessionId: string): void {
    for (const t of this.timers.get(sessionId) ?? []) this.daemon.deps.clock.clearTimeout(t);
    this.timers.delete(sessionId);
  }

  private at(sessionId: string, delay: number, fn: () => void): void {
    const handle = this.daemon.deps.clock.setTimeout(() => {
      this.timers.set(sessionId, (this.timers.get(sessionId) ?? []).filter((t) => t !== handle));
      fn();
    }, Math.max(0, delay));
    this.timers.set(sessionId, [...(this.timers.get(sessionId) ?? []), handle]);
  }

  /** Drop the session's held question posts and reminders, which wait for the user to be away. */
  private discardHeld(sessionId: string): void {
    this.daemon.outbox.discardHeld((e) => e.target === sessionId && e.open?.startsWith("question:") === true);
  }

  /**
   * Record a new question for the session (replacing any open one) and queue it (held until the user is away
   * only with `holdWhileAtComputer` on).
   */
  open(sessionId: string, toolUseId: string | null, items: AskItem[], transcriptPath: string | null = null): string {
    const now = this.daemon.deps.clock.now();
    this.discardHeld(sessionId);
    // The session got as far as asking, so a permission prompt still held for it was answered.
    this.daemon.settlePrompts(sessionId);
    const id = `q${now.toString(36)}${this.nextId++}`;
    const record: QuestionRecord = {
      id,
      toolUseId,
      transcriptPath,
      items,
      askedAt: now,
      status: "open",
      postedAt: null,
      remindedAt: null,
      closedAt: null,
      source: null,
      posts: [],
      autonomousAt: null,
      checkins: 0,
      checkinsDone: false,
      lateAnswered: false,
    };
    this.daemon.sessions.update(sessionId, (e) => {
      e.question = record as unknown as Record<string, unknown>;
    });
    this.arm(sessionId);
    return id;
  }

  /** Start the timers again for every session's question (at start, after a restart). */
  resumeAll(): void {
    for (const entry of this.daemon.sessions.all()) if (entry.question) this.arm(entry.sessionId);
  }

  /**
   * Queue the session's question if it hasn't gone to Discord and isn't waiting in the outbox, or set the timers
   * for its later steps from its record. After a long gap (the helper was down) only the latest overdue step runs.
   */
  private arm(sessionId: string): void {
    this.clearTimers(sessionId);
    const q = this.question(sessionId);
    if (!q) return;
    const now = this.daemon.deps.clock.now();
    if (q.status === "open") {
      if (q.postedAt === null) {
        if (!this.daemon.outbox.has((e) => e.tag === questionKey(q.id))) this.postQuestion(sessionId);
        return;
      }
      const t = this.timing;
      const steps = [
        { run: () => this.remind(sessionId), due: q.postedAt + t.remindAfterMs, done: q.remindedAt !== null },
        { run: () => this.goAutonomous(sessionId), due: q.postedAt + t.autonomousAfterMs, done: false },
      ].filter((s) => !s.done);
      const overdue = steps.filter((s) => s.due <= now);
      const last = overdue.at(-1);
      if (last) this.at(sessionId, 0, () => this.unlessDismissed(sessionId, last.run));
      for (const step of steps.filter((s) => s.due > now)) this.at(sessionId, step.due - now, () => this.unlessDismissed(sessionId, step.run));
      return;
    }
    if (q.status === "defaulted") this.armCheckin(sessionId);
  }

  /**
   * Run a step of the open question, unless its transcript shows the user closed the dialog with Esc or
   * "clarify": then the question is settled at the keyboard instead.
   */
  private unlessDismissed(sessionId: string, run: () => void): void {
    const q = this.stillOpen(sessionId);
    if (!q || q.toolUseId === null || !q.transcriptPath) {
      run();
      return;
    }
    const { id, toolUseId } = q;
    const settle = (dismissed: boolean) => {
      if (this.question(sessionId)?.id !== id) return; // a newer question took its place meanwhile
      if (dismissed) this.answeredAtKeyboard(sessionId, toolUseId);
      else run();
    };
    void dismissedInTranscript(q.transcriptPath, toolUseId).then(settle, () => settle(false));
  }

  private armCheckin(sessionId: string): void {
    const q = this.question(sessionId);
    if (!q || q.autonomousAt === null || q.checkinsDone) return;
    const next = q.checkins + 1;
    const due = q.autonomousAt + next * this.timing.checkinEveryMs;
    this.at(sessionId, due - this.daemon.deps.clock.now(), () => this.checkin(sessionId, next));
  }

  /** The session's question while it is open and Discord is on (with Discord off, its steps are skipped). */
  private stillOpen(sessionId: string): QuestionRecord | null {
    if (!this.daemon.currentConfig().enabled) return null;
    const q = this.question(sessionId);
    return q && q.status === "open" ? q : null;
  }

  /** Queue the question. It goes out at once, unless `holdWhileAtComputer` holds it until the user is away. */
  private postQuestion(sessionId: string): void {
    const q = this.stillOpen(sessionId);
    if (!q || q.postedAt !== null) return;
    const key = questionKey(q.id);
    const posted = this.daemon.post(sessionId, formatQuestions(q.items), { tag: key, open: key });
    if (!posted.held) this.markPosted(sessionId, q.id);
  }

  /** The question went to Discord: the reminder and the defaults count from now. */
  private markPosted(sessionId: string, id: string): void {
    const q = this.stillOpen(sessionId);
    if (!q || q.id !== id || q.postedAt !== null) return;
    this.save(sessionId, (r) => {
      r.postedAt = this.daemon.deps.clock.now();
    });
    this.arm(sessionId);
  }

  /**
   * Is the question a held post stands for still open? Asked when the user is away, before it goes out. A dialog
   * the transcript shows was closed with Esc or "clarify" is settled at the keyboard instead.
   */
  private async isOpen(entry: OutboxEntry): Promise<boolean> {
    const id = (entry.open ?? "").slice("question:".length);
    const q = this.stillOpen(entry.target);
    if (!q || q.id !== id) return false;
    if (q.toolUseId === null || !q.transcriptPath) return true;
    const dismissed = await dismissedInTranscript(q.transcriptPath, q.toolUseId).catch(() => false);
    if (!dismissed) return true;
    if (this.question(entry.target)?.id === id) this.answeredAtKeyboard(entry.target, q.toolUseId);
    return false;
  }

  /** Queue the reminder. Like the question, it waits for the user to be away only with `holdWhileAtComputer` on. */
  private remind(sessionId: string): void {
    const q = this.stillOpen(sessionId);
    if (!q) return;
    this.save(sessionId, (r) => {
      r.remindedAt = this.daemon.deps.clock.now();
    });
    const posted = this.daemon.post(sessionId, REMINDER_POST, { tag: `reminder:${q.id}`, open: questionKey(q.id) });
    if (!posted.held) this.reminderSent(sessionId, q.id);
  }

  /** The reminder went to Discord: tell the session. */
  private reminderSent(sessionId: string, id: string): void {
    const q = this.stillOpen(sessionId);
    if (!q || q.id !== id) return;
    void this.inbound.route(sessionId, { type: "reminder", id }, {});
  }

  private goAutonomous(sessionId: string): void {
    const q = this.stillOpen(sessionId);
    if (!q) return;
    const now = this.daemon.deps.clock.now();
    const defaults = takeDefaults(q.items);
    this.save(sessionId, (r) => {
      r.status = "defaulted";
      r.closedAt = now;
      r.autonomousAt = now;
      r.checkins = 0;
      r.checkinsDone = false;
    });
    // A reminder still waiting for the user to be away is moot now.
    this.discardHeld(sessionId);
    const lines = defaults.map((d) => `${d.number}. ${d.question} ${d.answer ?? "(no default: its own call)"}`);
    this.daemon.post(sessionId, [AUTONOMOUS_POST, ...lines].join("\n"));
    void this.inbound.route(sessionId, { type: "autonomous", id: q.id, defaults }, {});
    this.armCheckin(sessionId);
  }

  /**
   * The hour for check-in `count` came. It goes out, unless `holdWhileAtComputer` is on and the user is at the
   * computer (and not in a conversation in the channel): then it's skipped, as it is with Discord off. Either way
   * the next one comes an hour later.
   */
  private checkin(sessionId: string, count: number): void {
    const entry = this.daemon.sessions.get(sessionId);
    const q = this.question(sessionId);
    if (!entry || !q || q.status !== "defaulted" || q.checkinsDone || q.autonomousAt === null) return;
    if (entry.doneAt !== null && entry.doneAt >= q.autonomousAt) {
      this.stopCheckins(sessionId);
      return;
    }
    const last = count >= this.timing.maxCheckins;
    this.save(sessionId, (r) => {
      r.checkins = count;
      if (last) r.checkinsDone = true;
    });
    if (!last) this.armCheckin(sessionId);
    if (!this.daemon.currentConfig().enabled) return;
    this.daemon.track(this.checkinIfAway(sessionId, q.id, count, last));
  }

  private async checkinIfAway(sessionId: string, id: string, count: number, last: boolean): Promise<void> {
    const reading = await this.daemon.presence.read();
    const entry = this.daemon.sessions.get(sessionId);
    const q = this.question(sessionId);
    if (!entry || !q || q.id !== id || q.status !== "defaulted" || q.autonomousAt === null) return;
    if (!this.daemon.currentConfig().enabled || (entry.doneAt !== null && entry.doneAt >= q.autonomousAt)) return;
    if (!this.daemon.mayPostNow(sessionId, reading)) {
      this.daemon.deps.log.debug(`skipped check-in ${count} for session ${sessionId.slice(0, 8)}: the user is at the computer`);
      return;
    }
    const tail = last ? " This is the last check-in until the session posts again." : " Reply here to steer it.";
    // The idle time was just read, so the post goes out as it is.
    this.daemon.post(sessionId, `Check-in ${count}: still working autonomously.${tail}`, { ungated: true });
    void this.inbound.route(sessionId, { type: "checkin", count }, {});
  }

  /** `send --done`: the run is finished, so the check-ins stop. */
  private stopCheckins(sessionId: string): void {
    const q = this.question(sessionId);
    if (!q || q.status !== "defaulted" || q.checkinsDone) return;
    this.clearTimers(sessionId);
    this.save(sessionId, (r) => {
      r.checkinsDone = true;
    });
  }

  /** PostToolUse with an answer: the keyboard answered first. Edits the post if it went out. */
  answeredAtKeyboard(sessionId: string, toolUseId: string | null): boolean {
    const q = this.stillOpen(sessionId);
    if (!q || (toolUseId !== null && q.toolUseId !== null && toolUseId !== q.toolUseId)) return false;
    this.clearTimers(sessionId);
    this.discardHeld(sessionId);
    this.save(sessionId, (r) => {
      r.status = "answered";
      r.closedAt = this.daemon.deps.clock.now();
      r.source = "keyboard";
    });
    if (q.posts.length > 0) void this.markAnswered(q.posts);
    return true;
  }

  private async markAnswered(posts: { channelId: string; messageId: string }[]): Promise<void> {
    for (const post of posts) {
      try {
        await this.daemon.rest.request("PATCH", `/channels/${post.channelId}/messages/${post.messageId}`, {
          body: { content: ANSWERED_AT_KEYBOARD, allowed_mentions: NO_MENTIONS },
        });
      } catch (error) {
        this.daemon.deps.log.warn(`could not mark a question post as answered: ${(error as Error).message}`);
      }
    }
  }

  /** A message in a session's channel: an answer to its posted question, or a late one after the defaults. */
  private async intercept(session: SessionEntry, text: string, _message: DiscordMessage): Promise<boolean> {
    const q = this.question(session.sessionId);
    if (!q) return false;
    const open = q.status === "open" && q.postedAt !== null;
    const late = q.status === "defaulted" && !q.lateAnswered;
    if (!open && !late) return false;
    const parsed = parseReply(text, q.items);
    const event: Extract<ListenerEvent, { type: "answer" }> = {
      type: "answer",
      id: q.id,
      answers: parsed.answers,
      raw: parsed.raw,
      missing: parsed.missing,
      ...(late ? { late: true as const } : {}),
    };
    if (open) {
      this.clearTimers(session.sessionId);
      this.discardHeld(session.sessionId);
      this.save(session.sessionId, (r) => {
        r.status = "answered";
        r.closedAt = this.daemon.deps.clock.now();
        r.source = "discord";
      });
    } else {
      this.save(session.sessionId, (r) => {
        r.lateAnswered = true;
      });
    }
    const result = await this.inbound.route(session.sessionId, event, { wakeText: describeAnswer(event), secret: text });
    this.inbound.replyFor(session, result);
    return true;
  }
}
