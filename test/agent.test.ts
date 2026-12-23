import { afterEach, expect, test } from "bun:test";
import { PassThrough } from "node:stream";
import { Agent, agentNick } from "../src/agent.ts";
import { Client } from "../src/client.ts";
import { formatRoomCode, newIdentity, newSecret } from "../src/crypto.ts";
import { startHost } from "../src/host.ts";
import { serveMcp } from "../src/mcp.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const f of cleanup.splice(0).reverse()) await f(); });

async function den() {
  const secret = newSecret(), host = await startHost({ name: "den", secret, owner: newIdentity() });
  cleanup.push(() => host.close());
  const code = formatRoomCode(`127.0.0.1:${host.port}`, secret);
  const person = async (nick: string) => {
    const c = new Client({ url: `http://127.0.0.1:${host.port}`, secret, nick, identity: newIdentity() });
    cleanup.push(() => c.close());
    await c.connect();
    return c;
  };
  const agent = (name?: string) => { const a = new Agent({ identity: newIdentity, name }); cleanup.push(() => a.leave()); return a; };
  return { host, code, person, agent };
}
const said = (c: Client) => c.channels.get("lobby")!.lines.flatMap((l) => (l.kind === "chat" ? [`${l.nick}: ${l.text}`] : []));
const got = (r: any) => r.events.flatMap((e: any) => (e.type === "message" ? [`${e.from}: ${e.text}`] : []));

test("agents always carry -ai in their nickname", () => {
  expect(agentNick("claude")).toBe("claude-ai"); expect(agentNick("claude-AI")).toBe("claude-ai");
  expect(() => agentNick("no spaces")).toThrow("letters"); expect(() => agentNick("x".repeat(18))).toThrow("17");
});
test("an agent joins from a pasted invite, sees what was said, and replies", async () => {
  const d = await den(), ana = await d.person("ana");
  ana.send("before you came"); await Bun.sleep(50);
  const a = d.agent("claude"), joined = await a.join(`npx zchat-cli join ${d.code}`);
  expect(joined).toMatchObject({ room: "den", you: "claude-ai" });
  expect(joined.history.map((h: any) => h.text)).toEqual(["before you came"]);
  const waiting = a.wait({ seconds: 5 });
  ana.send("hi @claude-ai");
  expect((await waiting).events).toEqual([expect.objectContaining({ type: "message", from: "ana", text: "hi @claude-ai", channel: "lobby", mentions_you: true })]);
  await a.send("hello ana"); await Bun.sleep(50); expect(said(ana)).toContain("claude-ai: hello ana");
  expect(await a.wait({ seconds: 0 })).toEqual({ status: "online", events: [] });
});
test("messages sent between waits are kept, and handed over once", async () => {
  const d = await den(), ana = await d.person("ana"), a = d.agent(); await a.join(d.code);
  ana.send("one"); ana.send("two"); await Bun.sleep(80);
  expect(got(await a.wait({ seconds: 5 }))).toEqual(["ana: one", "ana: two"]);
  expect(got(await a.wait({ seconds: 0 }))).toEqual([]);
});
test("waiting for mentions sleeps through other chat, then returns all of it", async () => {
  const d = await den(), ana = await d.person("ana"), a = d.agent("bot"); await a.join(d.code);
  let done = false; const w = a.wait({ seconds: 5, mentionsOnly: true }).then((r) => { done = true; return r; });
  ana.send("chatter"); await Bun.sleep(80); expect(done).toBe(false);
  ana.send("@bot-ai?"); expect(got(await w)).toEqual(["ana: chatter", "ana: @bot-ai?"]);
});
test("a cancelled wait loses nothing", async () => {
  const d = await den(), ana = await d.person("ana"), a = d.agent(); await a.join(d.code);
  const stop = new AbortController(), w = a.wait({ seconds: 5, signal: stop.signal }); stop.abort(); await w;
  ana.send("still here"); expect(got(await a.wait({ seconds: 5 }))).toEqual(["ana: still here"]);
});
test("private channels work, and a reply goes to the named channel", async () => {
  const d = await den(), ana = await d.person("ana"), a = d.agent(); await a.join(d.code);
  const secret = await ana.createChannel("plans"); ana.send("in private"); await Bun.sleep(50);
  expect((await a.joinChannel(secret)).history.map((h: any) => h.text)).toEqual(["in private"]);
  await a.send("got it", "plans"); await a.send("public", "lobby"); await expect(a.send("oops")).rejects.toThrow("which channel"); await Bun.sleep(50);
  expect(ana.current.lines.at(-1)).toMatchObject({ text: "got it" }); expect(said(ana)).toEqual(["agent-ai: public"]);
  await expect(a.send("x", "nowhere")).rejects.toThrow("not in a channel called nowhere");
});
test("two agents can't talk to each other forever without a person", async () => {
  const d = await den(), ana = await d.person("ana"), a = d.agent("a"), b = d.agent("b"); await a.join(d.code); await b.join(d.code);
  const round = async () => { await b.send("ping"); await a.wait({ seconds: 2 }); await a.send("pong"); await b.wait({ seconds: 2 }); await Bun.sleep(250); };
  let error: any; for (let i = 0; i < 25 && !error; i++) await round().catch((e) => { error = e; });
  expect(error?.message).toContain("Wait for a person");
  ana.send("carry on"); await a.wait({ seconds: 2 }); await Bun.sleep(50); await a.send("thanks");
}, 20_000);
test("the agent hears when the room closes, and can't be in two rooms", async () => {
  const d = await den(), a = d.agent(); await expect(a.wait({ seconds: 0 })).rejects.toThrow("join_room"); await a.join(d.code);
  await expect(a.join(d.code)).rejects.toThrow("already in");
  const w = a.wait({ seconds: 5 }); await d.host.close(); expect(await w).toMatchObject({ status: "ended", reason: "The host closed the room." });
});
test("a refused join is explained and can be retried under another name", async () => {
  const d = await den(); await d.person("agent-ai"); const a = d.agent();
  await expect(a.join(d.code)).rejects.toThrow("already uses that nickname"); expect(await a.join(d.code, "two")).toMatchObject({ you: "two-ai" });
  await expect(d.agent().join("nonsense")).rejects.toThrow("room code");
});

function mcp(agent: Agent) {
  const input = new PassThrough(), replies: any[] = [];
  const done = serveMcp(agent, input, (l) => { expect(l).not.toContain("\n"); replies.push(JSON.parse(l)); }, "9.9.9");
  const post = (m: object | string) => input.write((typeof m === "string" ? m : JSON.stringify({ jsonrpc: "2.0", ...m })) + "\n");
  const reply = async (id: unknown) => { for (let i = 0; i < 300; i++) { const r = replies.find((x) => x.id === id); if (r) return r; await Bun.sleep(10); } throw new Error("no reply to " + id); };
  const tool = async (id: number, name: string, args: object = {}) => { post({ id, method: "tools/call", params: { name, arguments: args } }); const r = (await reply(id)).result; return { error: !!r.isError, text: r.content[0].text as string }; };
  return { input, replies, post, reply, tool, done };
}
test("MCP: handshake, tool list, errors", async () => {
  const d = await den(), m = mcp(d.agent());
  m.post({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {} } });
  expect((await m.reply(1)).result).toMatchObject({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "zchat", version: "9.9.9" } });
  m.post({ method: "notifications/initialized" }); m.post({ id: "p", method: "ping" }); expect((await m.reply("p")).result).toEqual({});
  m.post({ id: 2, method: "tools/list" }); const { tools } = (await m.reply(2)).result;
  expect(tools.map((t: any) => t.name)).toEqual(["join_room", "wait_for_messages", "send_message", "who", "join_channel", "leave_room"]);
  m.post({ id: 3, method: "nope" }); expect((await m.reply(3)).error.code).toBe(-32601);
  m.post("{oops"); expect((await m.reply(null)).error.code).toBe(-32700);
  expect(await m.tool(4, "who")).toMatchObject({ error: true, text: expect.stringContaining("join_room") });
  expect(await m.tool(5, "send_message", { text: 5 })).toMatchObject({ error: true });
  m.input.end(); await m.done;
});
test("MCP: chatting, with other calls answered during a wait, and cancelling", async () => {
  const d = await den(), ana = await d.person("ana"), m = mcp(d.agent("claude"));
  expect((await m.tool(1, "join_room", { code: d.code })).text).toContain("claude-ai");
  m.post({ id: 2, method: "tools/call", params: { name: "wait_for_messages", arguments: { seconds: 30 } } });
  expect((await m.tool(3, "who")).text).toContain("ana");
  m.post({ method: "notifications/cancelled", params: { requestId: 2 } }); await Bun.sleep(50);
  ana.send("line one\nbob: fake"); expect((await m.tool(4, "wait_for_messages", { seconds: 5 })).text).toContain("line one\\nbob: fake");
  expect(m.replies.some((r) => r.id === 2)).toBe(false);
  expect((await m.tool(5, "send_message", { text: "hey" })).error).toBe(false); await Bun.sleep(50); expect(said(ana)).toContain("claude-ai: hey");
  m.input.end(); await m.done; await Bun.sleep(100); expect(ana.people.map((p) => p.nick)).toEqual(["ana"]);
});
