import { describe, expect, test } from "bun:test";
import { buildPosts } from "../src/outbound.ts";
import { NOT_PINGED, SEND_EXIT, parseSendArgs } from "../src/send.ts";
import { HELPER_DOWN } from "../src/status.ts";
import { OWNER_ID } from "./fakes/fake-rest.ts";
import { SID, daemonKit } from "./helpers/daemon-kit.ts";
import { inboundKit } from "./helpers/inbound-kit.ts";
import { waitFor } from "./helpers/wait.ts";

async function connectedWithSession() {
  const k = await daemonKit();
  await k.connected();
  await k.startChat(SID);
  const channelId = k.daemon.sessions.get(SID)!.channelId!;
  return { ...k, channelId };
}

describe("buildPosts", () => {
  test("a post is its text, with no mention added", () => {
    expect(buildPosts("Waiting on you")).toEqual(["Waiting on you"]);
  });

  test("a long post keeps every piece within 2,000 characters", () => {
    const pieces = buildPosts("word ".repeat(900));
    expect(pieces.length).toBeGreaterThan(1);
    for (const piece of pieces) expect(piece.length).toBeLessThanOrEqual(2000);
    expect(pieces.join(" ").split(/\s+/).filter(Boolean)).toHaveLength(900);
  });

  test("with a ping, the first piece starts with the owner's mention, and every piece still fits", () => {
    expect(buildPosts("Done", { pingId: "111" })).toEqual(["<@111> Done"]);
    const pieces = buildPosts("word ".repeat(900), { pingId: "111" });
    expect(pieces.length).toBeGreaterThan(1);
    expect(pieces[0]!.startsWith("<@111> ")).toBe(true);
    for (const piece of pieces.slice(1)) expect(piece).not.toContain("<@");
    for (const piece of pieces) expect(piece.length).toBeLessThanOrEqual(2000);
  });
});

describe("parseSendArgs", () => {
  test("reads the session, the flags and the text", () => {
    expect(parseSendArgs(["--session", SID, "--done", "hi there"])).toEqual({ sessionId: SID, text: "hi there", done: true, ping: false });
    expect(parseSendArgs([`--session=${SID}`, "-"])).toEqual({ sessionId: SID, text: "-", done: false, ping: false });
    expect(parseSendArgs(["hi"])).toBe("--session <id> is required.");
    expect(typeof parseSendArgs(["--session", SID, "two", "words"])).toBe("string");
    expect(typeof parseSendArgs(["--session", SID, "--loud", "x"])).toBe("string");
  });

  test("--ping asks for a ping, anywhere among the options", () => {
    expect(parseSendArgs(["--session", SID, "--ping", "--done", "hi there"])).toEqual({ sessionId: SID, text: "hi there", done: true, ping: true });
    expect(parseSendArgs(["--ping", "--session", SID, "hi"])).toEqual({ sessionId: SID, text: "hi", done: false, ping: true });
  });
});

describe("sk-discord send", () => {
  test("posts in the session's channel only", async () => {
    const k = await connectedWithSession();
    const other = k.rest.addChannel({ name: "other", parent_id: k.categories.cli.id });
    const r = await k.cli(["send", "--session", SID, "Build finished: all 42 tests pass."]);
    expect(r).toEqual({ code: 0, out: "", err: "" });
    await waitFor(() => k.rest.posted(k.channelId).length === 1);
    expect(k.rest.posted(k.channelId)[0]).toMatchObject({
      content: "Build finished: all 42 tests pass.",
      allowed_mentions: { parse: [] },
    });
    expect(k.rest.posted(other.id)).toHaveLength(0);
    expect(k.rest.posted(k.control.id)).toHaveLength(0);
  });

  test("--ping @mentions the owner, and allows only the owner to be notified", async () => {
    const k = await connectedWithSession();
    expect(await k.cli(["send", "--session", SID, "--ping", "Waiting for your OK"])).toEqual({ code: 0, out: "", err: "" });
    await waitFor(() => k.rest.posted(k.channelId).length === 1);
    const message = k.rest.posted(k.channelId)[0]!;
    expect(message.content).toBe(`<@${OWNER_ID}> Waiting for your OK`);
    expect(message.allowed_mentions).toEqual({ parse: [], users: [OWNER_ID] });
  });

  test("--ping with @everyone or another user in the text still notifies only the owner", async () => {
    const k = await connectedWithSession();
    expect((await k.cli(["send", "--session", SID, "--ping", "@everyone look, <@123> said so"])).code).toBe(0);
    await waitFor(() => k.rest.posted(k.channelId).length === 1);
    const message = k.rest.posted(k.channelId)[0]!;
    expect(message.content).toBe(`<@${OWNER_ID}> @everyone look, <@123> said so`);
    expect(message.allowed_mentions).toEqual({ parse: [], users: [OWNER_ID] });
  });

  test("a long --ping post mentions the owner in its first piece only", async () => {
    const k = await connectedWithSession();
    const paragraphs = [0, 1, 2].map((n) => `Part ${n}. ${"detail ".repeat(200)}`.trim());
    expect((await k.cli(["send", "--session", SID, "--ping", "-"], { stdin: paragraphs.join("\n\n") })).code).toBe(0);
    await waitFor(() => k.rest.posted(k.channelId).length === 3);
    const posted = k.rest.posted(k.channelId);
    expect(posted[0]!.content).toBe(`<@${OWNER_ID}> ${paragraphs[0]}`);
    expect(posted[0]!.allowed_mentions).toEqual({ parse: [], users: [OWNER_ID] });
    for (const message of posted.slice(1)) {
      expect(message.content).not.toContain("<@");
      expect(message.allowed_mentions).toEqual({ parse: [] });
    }
  });

  test("--ping with no owner id in config.json posts without a ping and says so", async () => {
    const k = await connectedWithSession();
    k.setConfig((c) => {
      c.ownerId = null;
    });
    expect((await k.cli(["on"])).code).toBe(0);
    await k.connected();
    const r = await k.cli(["send", "--session", SID, "--ping", "Tests pass."]);
    expect(r).toEqual({ code: 0, out: "", err: `${NOT_PINGED}\n` });
    await waitFor(() => k.rest.posted(k.channelId).length === 1);
    expect(k.rest.posted(k.channelId)[0]).toMatchObject({ content: "Tests pass.", allowed_mentions: { parse: [] } });
    expect(k.log.lines.some((l) => l.startsWith("warn") && l.includes("ownerId"))).toBe(true);
  });

  test("a text with @everyone or a user mention sends parse: [] and pings nobody", async () => {
    const k = await connectedWithSession();
    expect((await k.cli(["send", "--session", SID, `hey @everyone and @here, <@&123> and <@123> and <@${OWNER_ID}> too`])).code).toBe(0);
    await waitFor(() => k.rest.posted(k.channelId).length === 1);
    const message = k.rest.posted(k.channelId)[0]!;
    expect(message.content).toBe(`hey @everyone and @here, <@&123> and <@123> and <@${OWNER_ID}> too`);
    expect(message.allowed_mentions).toEqual({ parse: [] });
  });

  test("a --ping post queued while offline keeps its ping when it goes out", async () => {
    const k = await connectedWithSession();
    k.daemon.outbox.setOnline(false);
    expect((await k.cli(["send", "--session", SID, "--ping", "Build done."])).code).toBe(0);
    expect((await k.cli(["send", "--session", SID, "Plain note."])).code).toBe(0);
    expect(k.daemon.outbox.size).toBe(2);
    k.daemon.outbox.setOnline(true);
    await waitFor(() => k.rest.posted(k.channelId).length === 2);
    expect(k.rest.posted(k.channelId).map((m) => [m.content, m.allowed_mentions])).toEqual([
      [`<@${OWNER_ID}> Build done.`, { parse: [], users: [OWNER_ID] }],
      ["Plain note.", { parse: [] }],
    ]);
  });

  test("- reads the text from stdin, and a long text goes out as ordered pieces", async () => {
    const k = await connectedWithSession();
    const paragraphs = [0, 1, 2].map((n) => `Part ${n}. ${"detail ".repeat(200)}`.trim());
    expect((await k.cli(["send", "--session", SID, "-"], { stdin: paragraphs.join("\n\n") })).code).toBe(0);
    await waitFor(() => k.rest.posted(k.channelId).length === 3);
    expect(k.rest.posted(k.channelId).map((m) => m.content)).toEqual(paragraphs);
  });

  test("a very long text (60 KB on stdin) arrives whole, in order", async () => {
    const k = await connectedWithSession();
    const lines = Array.from({ length: 1000 }, (_, i) => `line ${String(i).padStart(4, "0")} ${"é".repeat(50)}`);
    expect((await k.cli(["send", "--session", SID, "-"], { stdin: lines.join("\n") })).code).toBe(0);
    await k.daemon.settle();
    const posted = k.rest.posted(k.channelId).map((m) => m.content);
    expect(posted.length).toBeGreaterThan(25);
    expect(posted.join("\n").split("\n")).toEqual(lines);
  });

  test("exit 2 with the fix when the helper isn't running", async () => {
    const k = await daemonKit({ noStart: true });
    const r = await k.cli(["send", "--session", SID, "hello"]);
    expect(r.code).toBe(SEND_EXIT.helperDown);
    expect(r.code).toBe(2);
    expect(r.err).toBe(`${HELPER_DOWN}\n`);
  });

  test("exit 3 when Discord is off, and nothing is queued", async () => {
    const k = await daemonKit({ enabled: false });
    const r = await k.cli(["send", "--session", SID, "hello"]);
    expect(r.code).toBe(3);
    expect(r.err).toBe("Discord is off (/discord on to turn it on)\n");
    expect(k.daemon.outbox.size).toBe(0);
    // The helper refuses too while it still has Discord off (config.json changed without a reload).
    k.setConfig((c) => {
      c.enabled = true;
    });
    const again = await k.cli(["send", "--session", SID, "hello"]);
    expect(again.code).toBe(3);
  });

  test("exit 4 for a session that is not linked and cannot be", async () => {
    const k = await daemonKit();
    await k.connected();
    const r = await k.cli(["send", "--session", "unknown-session", "hello"], { entrypoint: "sdk-cli" });
    expect(r.code).toBe(4);
    expect(r.err).toContain("no Discord channel");
    expect(k.daemon.outbox.size).toBe(0);
  });

  test("an unknown interactive session is registered from what send knows, then posts", async () => {
    const k = await daemonKit();
    await k.connected();
    const r = await k.cli(["send", "--session", "abcd9999", "turned on mid-session"], { entrypoint: "claude-vscode", cwd: "/work/app" });
    expect(r.code).toBe(0);
    await waitFor(() => k.rest.channelNamed("app-abcd-vs") !== undefined);
    const channel = k.rest.channelNamed("app-abcd-vs")!;
    expect(channel.parent_id).toBe(k.categories.vs.id);
    await waitFor(() => k.rest.posted(channel.id).length === 1);
    expect(k.rest.posted(channel.id)[0]!.content).toBe("turned on mid-session");
  });

  test("a session whose channel was deleted gets a new one for its next post", async () => {
    const k = await connectedWithSession();
    k.rest.channels.delete(k.channelId);
    k.daemon.sessions.unlink(SID);
    expect((await k.cli(["send", "--session", SID, "still here"])).code).toBe(0);
    await waitFor(() => k.rest.posted().length === 1);
    const fresh = k.daemon.sessions.get(SID)!.channelId!;
    expect(fresh).not.toBe(k.channelId);
    expect(k.rest.posted(fresh)[0]!.content).toBe("still here");
  });

  test("offline, a post is queued (exit 0) and goes out once connected", async () => {
    const k = await daemonKit({ noStart: true });
    k.gateway.autoHello = false;
    await k.daemon.start();
    await k.register(SID);
    expect((await k.cli(["send", "--session", SID, "while offline"])).code).toBe(0);
    expect(k.daemon.outbox.size).toBe(1);
    await waitFor(() => k.gateway.connections.length === 1);
    k.gateway.hello();
    await k.connected();
    await waitFor(() => k.rest.posted().some((m) => m.content === "while offline"));
  });

  test("--done marks the run finished and tells listeners", async () => {
    const k = await connectedWithSession();
    const seen: { sessionId: string; done: boolean }[] = [];
    k.daemon.onSend((e) => seen.push({ sessionId: e.sessionId, done: e.done }));
    expect((await k.cli(["send", "--session", SID, "--done", "All finished."])).code).toBe(0);
    expect(k.daemon.sessions.get(SID)!.doneAt).toBe(k.clock.now());
    expect(seen).toEqual([{ sessionId: SID, done: true }]);
  });

  test("an empty text or a missing session fails with exit 1", async () => {
    const k = await connectedWithSession();
    expect((await k.cli(["send", "--session", SID, "   "])).code).toBe(1);
    expect((await k.cli(["send", "hello"])).code).toBe(1);
  });
});

describe("no @mentions without --ping", () => {
  test("no other post or edit mentions the user, and every one sends allowed_mentions { parse: [] }", async () => {
    const k = await inboundKit();
    k.claude.addInteractive(k.sessionId);
    const questions = [{ question: "Ship it?", header: "Ship", options: [{ label: "Yes", description: "" }, { label: "No", description: "" }] }];
    const ask = { session_id: k.sessionId, hook_event_name: "PreToolUse", tool_name: "AskUserQuestion", tool_use_id: "toolu_01", tool_input: { questions } };
    expect((await k.cli(["hook", "pre-ask"], { stdin: JSON.stringify(ask) })).code).toBe(0);
    const prompt = { session_id: k.sessionId, cwd: "/work/session-kit", hook_event_name: "Notification", message: "Claude needs your permission to use Bash", notification_type: "permission_prompt" };
    expect((await k.cli(["hook", "notification"], { stdin: JSON.stringify(prompt) })).code).toBe(0);
    expect((await k.cli(["send", "--session", k.sessionId, "Blocked until you answer."])).code).toBe(0);
    await k.say("status");
    await k.clock.advance(31 * 60_000);
    await k.settle();
    const answer = { ...ask, hook_event_name: "PostToolUse", tool_response: { questions, answers: { "Ship it?": "Yes" } } };
    expect((await k.cli(["hook", "post-ask"], { stdin: JSON.stringify(answer) })).code).toBe(0);
    await waitFor(() => k.rest.posted(k.channelId()).some((m) => m.edited));
    await k.settle();

    const writes = k.rest.requests.filter((r) => /\/messages(\/\d+)?$/.test(r.path) && (r.method === "POST" || r.method === "PATCH"));
    // The question and its reminder, the permission prompt, the session's post, the status reply and the edit.
    expect(writes.length).toBeGreaterThanOrEqual(6);
    for (const write of writes) {
      expect(write.body.content).not.toContain("<@");
      expect(write.body.allowed_mentions).toEqual({ parse: [] });
    }
  });
});
