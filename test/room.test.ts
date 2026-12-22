import { expect, test } from "bun:test";
import { parseClientMessage } from "../src/protocol.ts";
import { Room, type Member } from "../src/room.ts";

const id = (n: number) => n.toString(16).padStart(32, "0");
function setup() {
  const room = new Room("den", "owner");
  const out: Record<string, any[]> = {};
  const join = (nick: string, pub = nick, session = "s") => {
    const log: any[] = (out[nick] = []);
    return room.join(nick, pub, session, (m) => log.push(m), () => log.push("closed"));
  };
  return { room, out, join };
}
const ok = (m: Member | string) => { if (typeof m === "string") throw new Error(m); return m; };
const msg = (n: number, ch = "lobby") => ({ t: "send" as const, ch, id: id(n), ts: 1, body: "b" + n, sig: "s" });

test("nicknames are unique regardless of case", () => {
  const { join } = setup();
  ok(join("ana")); expect(join("ANA", "other")).toBe("nick-taken");
});
test("a returning app replaces its own stale connection, a second app does not", () => {
  const { join, out, room } = setup();
  ok(join("ana")); const first = out.ana!; expect(join("ana", "ana", "s2")).toBe("nick-taken"); ok(join("ana"));
  expect(first).toContain("closed"); expect(room.members.size).toBe(1);
});
test("room holds 100 people", () => {
  const { join } = setup();
  for (let i = 0; i < 100; i++) ok(join("u" + i));
  expect(join("late")).toBe("room-full");
});
test("unknown channel needs create; 50 channels at most", () => {
  const { room, join, out } = setup();
  const a = ok(join("ana"));
  let last = a;
  room.handle(a, { t: "sub", ch: id(1), create: false });
  expect(out.ana!.at(-1)).toMatchObject({ t: "error", code: "no-channel" });
  for (let i = 1; i <= 50; i++) {
    const who = i % 10 === 1 ? ok(join("p" + i)) : last;
    last = who;
    room.handle(who, { t: "sub", ch: id(i), create: true });
    expect(out[who.nick]!.at(-1)).toMatchObject({ t: "subbed" });
  }
  room.handle(last, { t: "sub", ch: id(99), create: true });
  expect(out[last.nick]!.at(-1)).toMatchObject({ code: "too-many-channels" });
  const z = setup(), solo = ok(z.join("solo"));
  for (let i = 1; i <= 11; i++) z.room.handle(solo, { t: "sub", ch: id(i), create: true });
  expect(z.out.solo!.at(-1)).toMatchObject({ code: "too-many-yours" });
});
test("messages reach only channel members, and history keeps 200", () => {
  const { room, join, out } = setup();
  let now = 0; room.now = () => (now += 1000);
  const a = ok(join("ana")); ok(join("bob"));
  room.handle(a, { t: "sub", ch: id(9), create: true });
  const before = out.bob!.length;
  for (let i = 0; i < 205; i++) room.handle(a, msg(i, id(9)));
  expect(out.bob!.length).toBe(before);
  const c = ok(join("cat"));
  room.handle(c, { t: "sub", ch: id(9), create: false });
  const got = out.cat!.filter((m) => m.t === "chat");
  expect(got.length).toBe(200); expect(got[0].body).toBe("b5");
});
test("cannot send to a channel without joining it", () => {
  const { room, join, out } = setup();
  const a = ok(join("ana")), b = ok(join("bob"));
  room.handle(a, { t: "sub", ch: id(9), create: true });
  room.handle(b, msg(1, id(9)));
  expect(out.bob!.at(-1)).toMatchObject({ t: "error", id: id(1) });
});
test("ten messages at once, then five per second", () => {
  const { room, join, out } = setup();
  let now = 0; room.now = () => now;
  const a = ok(join("ana"));
  for (let i = 0; i < 11; i++) room.handle(a, msg(i));
  expect(out.ana!.filter((m) => m.t === "chat").length).toBe(10);
  expect(out.ana!.at(-1)).toMatchObject({ code: "too-fast", id: id(10) });
  now = 1000;
  for (let i = 20; i < 26; i++) room.handle(a, msg(i));
  expect(out.ana!.filter((m) => m.t === "chat").length).toBe(15);
});
test("only the owner kicks, and the identity stays blocked", () => {
  const { room, join, out } = setup();
  const o = ok(join("olga", "owner")), a = ok(join("ana")); ok(join("bob"));
  room.handle(a, { t: "kick", nick: "bob" });
  expect(out.ana!.at(-1)).toMatchObject({ code: "not-owner" });
  room.handle(o, { t: "kick", nick: "BOB" });
  expect(out.bob!.slice(-2)).toEqual([{ t: "kicked" }, "closed"]);
  expect(join("bobby", "bob")).toBe("kicked");
});
test("malformed messages are rejected", () => {
  const good = msg(1);
  expect(parseClientMessage(JSON.stringify(good))).toEqual(good);
  for (const bad of ["", "null", "[]", "{", '{"t":"x"}', JSON.stringify({ ...good, id: "../" }), JSON.stringify({ ...good, ts: "1" }), JSON.stringify({ ...good, ch: 4 }), JSON.stringify({ ...good, body: "" })])
    expect(parseClientMessage(bad)).toBeNull();
});
test("asking for history over and over, or flooding, gets you disconnected", () => {
  for (const flood of [{ t: "unsub", ch: id(9) }, { t: "pong" }, { t: "kick", nick: "x" }, msg(1)] as const) {
    const { room, join, out } = setup();
    room.now = () => 0;
    const a = ok(join("ana"));
    for (let i = 0; i < 200; i++) room.handle(a, flood);
    expect(out.ana!.at(-1)).toBe("closed"); expect(room.members.size).toBe(0);
  }
});
test("a channel's history is limited by size as well as count", () => {
  const { room, join } = setup();
  let now = 0; room.now = () => (now += 1000);
  const a = ok(join("ana"));
  for (let i = 0; i < 150; i++) room.handle(a, { ...msg(i), body: "x".repeat(20_000) });
  const kept = room.snapshot().channels[0]!.history;
  expect(kept.length).toBeLessThanOrEqual(50); expect(kept.at(-1)!.id).toBe(id(149));
});
