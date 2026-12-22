import { expect, test } from "bun:test";
import * as c from "../src/crypto.ts";

test("room codes round-trip", () => {
  const secret = c.newSecret();
  expect(c.parseRoomCode(c.formatRoomCode("brave-otter-lamp", secret))).toEqual({ url: "https://brave-otter-lamp.trycloudflare.com", secret });
  expect(c.parseRoomCode(`192.168.1.5:4000#${secret}`)?.url).toBe("http://192.168.1.5:4000");
});
test("malformed codes are rejected", () => {
  for (const bad of ["", "abc", "abc#", "abc#short", "a b#" + c.newSecret(), "evil.com/x#" + c.newSecret(), "#" + c.newSecret()]) expect(c.parseRoomCode(bad)).toBeNull();
  expect(c.parseChannelCode("bad name#" + c.newSecret())).toBeNull();
  const s = c.newSecret();
  expect(c.parseChannelCode(`team#${s}`)).toEqual({ name: "team", secret: s });
});

function handshake(a: string, b: string) {
  const ch = c.newHello(), hh = c.newHello();
  return { client: c.deriveTransport("client", a, ch, hh.hello), host: c.deriveTransport("host", b, hh, ch.hello) };
}
test("handshake gives both sides matching keys, both directions", () => {
  const s = c.newSecret();
  const { client, host } = handshake(s, s);
  expect(client.transcript.equals(host.transcript)).toBe(true);
  for (const m of ["one", "two"]) {
    expect(host.open(client.seal(m))).toBe(m);
    expect(client.open(host.seal(m))).toBe(m);
  }
});
test("wrong secret, tampering and repeated frames fail", () => {
  const w = handshake(c.newSecret(), c.newSecret());
  expect(() => w.host.open(w.client.seal("x"))).toThrow();
  const s = c.newSecret();
  const t = handshake(s, s);
  const f = t.client.seal("x"); f[0]! ^= 1;
  expect(() => t.host.open(f)).toThrow();
  const r = handshake(s, s);
  const g = r.client.seal("x");
  r.host.open(g);
  expect(() => r.host.open(g)).toThrow();
});
test("channel messages are bound to key, channel, id and sender", () => {
  const k = c.channelKeys(c.newSecret()), other = c.channelKeys(c.newSecret());
  const box = c.sealBody(k, "m1", "pubA", "hello");
  expect(c.openBody(k, "m1", "pubA", box)).toBe("hello");
  expect(() => c.openBody(other, "m1", "pubA", box)).toThrow();
  expect(() => c.openBody(k, "m2", "pubA", box)).toThrow();
  expect(() => c.openBody(k, "m1", "pubB", box)).toThrow();
  expect(() => c.openBody({ ...k, id: other.id }, "m1", "pubA", box)).toThrow();
});
test("signatures fail when any field changes", () => {
  const me = c.newIdentity();
  const m = { ch: "lobby", id: "1", ts: 5, nick: "ana", body: "hi" };
  const room = { owner: "host-key", id: "room-1" };
  const sig = c.signChat(me, room, m);
  expect(c.verifyChat(me.pub, room, m, sig)).toBe(true);
  // The same message shown in another room, or by another host, must not count as signed.
  expect(c.verifyChat(me.pub, { ...room, id: "room-2" }, m, sig)).toBe(false);
  expect(c.verifyChat(me.pub, { ...room, owner: "other" }, m, sig)).toBe(false);
  for (const x of [{ ch: "z" }, { id: "2" }, { ts: 6 }, { nick: "bob" }, { body: "yo" }]) expect(c.verifyChat(me.pub, room, { ...m, ...x }, sig)).toBe(false);
  expect(c.verifyChat("junk", room, m, sig)).toBe(false);
});
test("join proof is tied to one connection", () => {
  const me = c.newIdentity(), t = Buffer.from("transcript");
  const sig = c.signJoin(me, t, "ana");
  expect(c.verifyJoin(me.pub, t, "ana", sig)).toBe(true);
  expect(c.verifyJoin(me.pub, Buffer.from("other"), "ana", sig)).toBe(false);
});
