import { afterAll, afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "../src/client.ts";
import { newIdentity, newSecret, type Identity } from "../src/crypto.ts";
import { startHost } from "../src/host.ts";
import { deleteRoom, listRooms, saveRoom, savedWhen, type SavedRoom } from "../src/saves.ts";

const home = mkdtempSync(join(tmpdir(), "zchat-saves-"));
process.env.ZCHAT_HOME = home;
afterAll(() => { delete process.env.ZCHAT_HOME; rmSync(home, { recursive: true }); });
const open: Client[] = [];
afterEach(() => { open.splice(0).forEach((c) => c.close()); });

const until = async (f: () => unknown) => { const end = Date.now() + 4000; while (!f()) { if (Date.now() > end) throw new Error("timed out: " + f); await Bun.sleep(10); } };
const texts = (c: Client, name: string) => [...c.channels.values()].find((x) => x.name === name)!.lines.flatMap((l) => (l.kind === "chat" ? [l.text] : []));
const notices = (c: Client) => c.channels.get("lobby")!.lines.flatMap((l) => (l.kind === "notice" ? [l.text] : [])).join("\n");
async function start(owner: Identity, saved?: SavedRoom) {
  const secret = newSecret(), host = await startHost({ name: "den", secret, owner, saved });
  const join = async (nick: string, identity = newIdentity()) => { const c = new Client({ url: `http://127.0.0.1:${host.port}`, secret, nick, identity }); open.push(c); await c.connect(); return c; };
  return { host, join };
}

test("a saved room continues with its messages, private channels and blocked people", async () => {
  const owner = newIdentity(), bobId = newIdentity(), rudeId = newIdentity();
  const one = await start(owner);
  const olga = await one.join("olga", owner), bob = await one.join("bob", bobId), rude = await one.join("rude", rudeId);
  olga.send("in the lobby");
  const shared = await olga.createChannel("plans"); await bob.joinChannel(shared); olga.send("our plan");
  const hidden = await bob.createChannel("bobonly"); bob.send("not for the host");
  olga.kick("rude");
  await until(() => rude.status === "ended" && texts(bob, "bobonly").length && texts(bob, "plans").length);
  const joined = [...olga.channels.values()].flatMap((c) => (c.secret ? [{ name: c.name, secret: c.secret }] : []));
  saveRoom(one.host.room.snapshot(), joined);
  await one.host.close(true);
  await until(() => bob.status === "ended"); expect(bob.endReason).toContain("saved its messages");

  const saved = listRooms().rooms[0]!;
  const file = readFileSync(join(home, "rooms", `${saved.id}.json`), "utf8");
  for (const s of ["not for the host", "bobonly", hidden.split("#")[1]!]) expect(file).not.toContain(s);

  const two = await start(owner, saved);
  const olga2 = await two.join("olga", owner); await olga2.restore(saved.joined);
  expect(olga2.active).toBe("lobby");
  expect(texts(olga2, "lobby")).toEqual(["in the lobby"]); expect(texts(olga2, "plans")).toEqual(["our plan"]);
  const bob2 = await two.join("bob", bobId); await bob2.joinChannel(hidden);
  expect(texts(bob2, "bobonly")).toEqual(["not for the host"]);
  expect(notices(bob2)).toContain("continued this room");
  await expect(two.join("rude", rudeId)).rejects.toMatchObject({ code: "kicked" });
  await two.host.close();
  deleteRoom(saved.id); expect(listRooms().rooms).toEqual([]);
});
test("saving again replaces the same room, newest first", () => {
  const state = { id: "a".repeat(32), name: "a", channels: [{ id: "lobby", history: [] }], blocked: [] };
  const a = saveRoom(state, []); saveRoom({ ...state, name: "b" }, []);
  expect(listRooms().rooms.map((r) => r.name)).toEqual(["b"]);
  deleteRoom(a.id); deleteRoom("../identity");
});
test("damaged saves are reported, skipped and left alone", () => {
  const a = saveRoom({ id: "b".repeat(32), name: "a", channels: [], blocked: [] }, []);
  const file = join(home, "rooms", `${a.id}.json`);
  for (const bad of ["{oops", "null", JSON.stringify({ ...a, v: 1 }), JSON.stringify({ ...a, channels: [{ id: "lobby", history: [{ t: "chat" }] }] })]) {
    writeFileSync(file, bad);
    expect(listRooms()).toEqual({ rooms: [], damaged: 1 });
    expect(readFileSync(file, "utf8")).toBe(bad);
  }
});
test("save times read naturally", () => {
  const now = new Date(2026, 11, 22, 15, 0);
  expect(savedWhen(new Date(2026, 11, 22, 9, 5).getTime(), now)).toBe("today 09:05");
  expect(savedWhen(new Date(2026, 11, 3, 18, 30).getTime(), now)).toBe("3 Dec 18:30");
});
