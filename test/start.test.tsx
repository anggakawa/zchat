import { expect, test } from "bun:test";
import { stripVTControlCharacters } from "node:util";
import { render } from "ink-testing-library";
import type { SavedRoom } from "../src/saves.ts";
import { StartMenu, type Choice } from "../src/start.tsx";

const room = (id: string, name: string): SavedRoom => ({ v: 2, id, name, savedAt: Date.now(), channels: [{ id: "lobby", history: [] }], blocked: [], joined: [] });
function menu(rooms: SavedRoom[], damaged = 0, nick?: string) {
  const picks: Choice[] = [], deleted: string[] = [];
  const ui = render(<StartMenu nick={nick} list={() => ({ rooms: rooms.filter((r) => !deleted.includes(r.id)), damaged })} onDelete={(id) => deleted.push(id)} onPick={(c) => picks.push(c)} />);
  return { frame: () => stripVTControlCharacters(ui.lastFrame() ?? ""), picks, deleted, type: async (...keys: string[]) => { await Bun.sleep(30); for (const k of keys) { ui.stdin.write(k); await Bun.sleep(30); } } };
}
test("saved rooms come first and can be continued", async () => {
  const m = menu([room("a", "den"), room("b", "lab")]);
  expect(m.frame()).toMatch(/Continue den +1 channel, saved today/);
  await m.type("\x1b[B", "\r"); expect(m.picks).toEqual([{ id: "continue", room: expect.objectContaining({ id: "b" }) }]);
});
test("deleting a save needs a second d", async () => {
  const m = menu([room("a", "den")]);
  await m.type("d"); expect(m.frame()).toContain("for good"); await m.type("x"); expect(m.deleted).toEqual([]);
  await m.type("d", "d"); expect(m.deleted).toEqual(["a"]); expect(m.frame()).not.toContain("Continue");
});
test("without saves the menu is unchanged, and damaged ones are mentioned", async () => {
  const m = menu([], 1); expect(m.frame()).toContain("1 saved room can't be opened");
  await m.type("d", "\r"); expect(m.picks).toEqual([{ id: "host" }]);
});
test("the nickname can be changed from the menu, which shows the current one", async () => {
  const m = menu([], 0, "alice"); expect(m.frame()).toMatch(/Change nickname +You are alice/);
  await m.type("4"); expect(m.picks).toEqual([{ id: "nick" }]);
});
test("before a nickname is picked the menu does not show one", () => {
  const { frame } = menu([]); expect(frame()).toContain("Change nickname"); expect(frame()).not.toContain("You are");
});
