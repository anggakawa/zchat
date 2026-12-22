import { afterEach, expect, test } from "bun:test";
import { createServer, connect as dial, type Socket } from "node:net";
import { Client } from "../src/client.ts";
import { newId, newIdentity, newSecret } from "../src/crypto.ts";
import { startHost, type Host } from "../src/host.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => { await Promise.all(cleanup.splice(0).map((f) => f())); });

export async function until(check: () => unknown, ms = 5000) {
  const end = Date.now() + ms;
  while (!check()) { if (Date.now() > end) throw new Error("timed out: " + check); await Bun.sleep(10); }
}
async function room() {
  const owner = newIdentity(), secret = newSecret();
  const host = await startHost({ name: "den", secret, owner });
  cleanup.push(() => host.close());
  return { host, secret, owner };
}
async function person(r: { host: Host; secret: string }, nick: string, extra: object = {}) {
  const c = new Client({ url: `http://127.0.0.1:${r.host.port}`, secret: r.secret, nick, identity: newIdentity(), ...extra });
  cleanup.push(() => c.close());
  await c.connect();
  return c;
}
const texts = (c: Client, ch = c.active) => c.channels.get(ch)!.lines.filter((l) => l.kind === "chat").map((l) => l.text);
const notices = (c: Client) => [...c.channels.values()].flatMap((ch) => ch.lines).filter((l) => l.kind === "notice").map((l) => l.text);

/** A relay like the tunnel: records every byte, and can cut the line. */
async function wiretap(port: number) {
  const seen: Buffer[] = [], live = new Set<Socket>();
  const server = createServer((a) => {
    const b = dial(port, "127.0.0.1");
    for (const [x, y] of [[a, b], [b, a]] as const) {
      live.add(x);
      x.on("data", (d) => { seen.push(Buffer.from(d)); y.write(d); });
      x.on("error", () => {});
      x.on("close", () => { live.delete(x); y.destroy(); });
    }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  cleanup.push(() => { live.forEach((s) => s.destroy()); server.close(); });
  return { url: `http://127.0.0.1:${(server.address() as any).port}`, seen, cut: () => live.forEach((s) => s.destroy()) };
}

test("lobby chat, private chat and history for late joiners", async () => {
  const r = await room();
  const ana = await person(r, "ana"), bob = await person(r, "bob");
  ana.send("hello"); await until(() => texts(bob).includes("hello"));
  const code = await ana.createChannel("plans");
  ana.send("secret one");
  await until(() => texts(ana).length === 1);
  await bob.joinChannel(code);
  expect(texts(bob)).toEqual(["secret one"]);
  bob.send("secret two"); await until(() => texts(ana).includes("secret two"));
  const cat = await person(r, "cat");
  expect(texts(cat)).toEqual(["hello"]);
});

test("the relay sees nothing readable, and an outside host holds only ciphertext", async () => {
  const r = await room();
  const tap = await wiretap(r.host.port);
  const ana = await person(r, "ana-nickname", { url: tap.url }), bob = await person(r, "bob", { url: tap.url });
  ana.send("lobby-words"); await until(() => texts(bob).length === 1);
  const code = await ana.createChannel("channelname");
  await bob.joinChannel(code);
  ana.send("private-words"); await until(() => texts(bob).includes("private-words"));
  const wire = Buffer.concat(tap.seen).toString("latin1");
  expect(wire.length).toBeGreaterThan(1000);
  // Client frames are masked by WebSocket, so host-to-client frames are the meaningful half of this check.
  for (const s of ["ana-nickname", "lobby-words", "private-words", "channelname", r.secret, code.split("#")[1]!]) expect(wire).not.toContain(s);
  const held = JSON.stringify([...(r.host.room as any).channels].map(([id, c]: any) => [id, c.history]));
  expect(held).toContain("lobby-words");
  for (const s of ["private-words", "channelname", code.split("#")[1]!]) expect(held).not.toContain(s);
});

test("a wrong room code fails at once", async () => {
  const r = await room();
  const start = Date.now();
  await expect(person({ ...r, secret: newSecret() }, "eve")).rejects.toMatchObject({ code: "bad-code" });
  expect(Date.now() - start).toBeLessThan(2000);
});
test("a taken nickname and a wrong channel code are explained", async () => {
  const r = await room();
  const ana = await person(r, "ana");
  await expect(person(r, "Ana")).rejects.toMatchObject({ code: "nick-taken" });
  await expect(ana.joinChannel("plans#" + newSecret())).rejects.toMatchObject({ code: "no-channel" });
  expect(ana.channels.size).toBe(1);
});

test("a dropped client returns under its nickname and sees missed messages once", async () => {
  const r = await room();
  const tap = await wiretap(r.host.port);
  const ana = await person(r, "ana", { url: tap.url }), bob = await person(r, "bob");
  const code = await bob.createChannel("plans"); await ana.joinChannel(code);
  bob.send("before"); await until(() => texts(ana).length === 1);
  tap.cut(); await until(() => ana.status === "reconnecting");
  bob.send("during"); await until(() => ana.status === "online" && ana.current.ready);
  bob.send("after"); await until(() => texts(ana).length === 3);
  expect(texts(ana)).toEqual(["before", "during", "after"]);
});
test("gives up when the host stays gone, and says when the host closes", async () => {
  const r = await room();
  const tap = await wiretap(r.host.port);
  const ana = await person(r, "ana", { url: tap.url, giveUpMs: 300 }), bob = await person(r, "bob");
  await r.host.close(); 
  await until(() => bob.status === "ended"); expect(bob.endReason).toBe("The host closed the room.");
  await until(() => ana.status === "ended");
});

test("forged and repeated messages are not shown", async () => {
  const r = await room();
  const ana = await person(r, "ana"), bob = await person(r, "bob");
  ana.send("real"); await until(() => texts(bob).length === 1);
  const members = [...r.host.room.members], toBob = members.find((m) => m.nick === "bob")!;
  const real = (r.host.room as any).channels.get("lobby").history[0];
  toBob.send(real);
  toBob.send({ ...real, id: newId(), body: "forged" });
  await until(() => notices(bob).some((n) => n.includes("security check")));
  expect(texts(bob)).toEqual(["real"]);
});
test("warns when a known nickname has a new key", async () => {
  const r = await room();
  const known = new Map([["ana", "old-key"]]);
  await person(r, "ana");
  const bob = await person(r, "bob", { remember: (people: { nick: string; pub: string }[]) => people.filter((p) => known.has(p.nick) && known.get(p.nick) !== p.pub).map((p) => p.nick) });
  expect(notices(bob).some((n) => n.includes("different key"))).toBe(true);
});

test("secret codes cannot be pasted into chat", async () => {
  const r = await room();
  const ana = await person(r, "ana");
  const code = await ana.createChannel("plans");
  ana.select("lobby");
  expect(ana.send("join " + code)).toContain("secret code");
  expect(ana.send("x#" + r.secret)).toContain("secret code");
});
test("sending too quickly hands the text back", async () => {
  const r = await room();
  const ana = await person(r, "ana");
  const back: string[] = []; ana.on("rejected", (t) => back.push(t));
  for (let i = 0; i < 12; i++) ana.send("m" + i);
  await until(() => back.length > 0);
  expect(back[0]).toBe("m10");
});
test("a longest-possible message in any script goes through", async () => {
  const r = await room();
  const ana = await person(r, "ana"), bob = await person(r, "bob");
  await bob.joinChannel(await ana.createChannel("plans"));
  const long = "你".repeat(4000);
  expect(ana.send(long)).toBeNull(); await until(() => texts(bob).length === 1);
  expect(texts(bob)[0]).toBe(long);
  expect(ana.send(long + "!")).toContain("4000");
});
test("kicked people are told, and cannot return", async () => {
  const r = await room();
  const olga = await person(r, "olga", { identity: r.owner }), identity = newIdentity();
  const bob = await person(r, "bob", { identity });
  olga.kick("bob"); await until(() => bob.status === "ended");
  expect(bob.endReason).toContain("removed you");
  await expect(person(r, "bob2", { identity })).rejects.toMatchObject({ code: "kicked" });
});
test("a host cannot claim someone else's identity", async () => {
  const r = await room();
  (r.host.room as any).owner = newIdentity().pub;
  await expect(person(r, "ana")).rejects.toThrow("couldn't prove");
});
test("a broken list of known people warns once and doesn't break the chat", async () => {
  const r = await room();
  const ana = await person(r, "ana"), bob = await person(r, "bob", { remember: () => { throw new Error("known.json is damaged."); } });
  await person(r, "cat"); ana.send("still works"); await until(() => texts(bob).includes("still works"));
  expect(notices(bob).filter((n) => n.includes("known.json is damaged")).length).toBe(1);
});
test("connections that never identify themselves cannot fill the room", async () => {
  const r = await room();
  const idle = await Promise.all(Array.from({ length: 80 }, () => new Promise<WebSocket>((done) => { const w = new WebSocket(`ws://127.0.0.1:${r.host.port}`); w.onopen = w.onerror = () => done(w); })));
  await until(() => idle.filter((w) => w.readyState === WebSocket.OPEN).length <= 60);
  idle.slice(0, 5).forEach((w) => w.close()); idle.forEach((w) => w.close());
  await until(async () => true); await Bun.sleep(100);
  await person(r, "ana");
});
