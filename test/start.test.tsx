import { expect, test } from "bun:test";
import { render } from "ink-testing-library";
import type { SavedRoom } from "../src/saves.ts";
import { StartMenu, type Choice } from "../src/start.tsx";

const room = (id: string, name: string): SavedRoom => ({ v: 2, id, name, savedAt: Date.now(), channels: [{ id: "lobby", history: [] }], blocked: [], joined: [] });
function menu(rooms: SavedRoom[], damaged = 0) {
  const picks: Choice[] = [], deleted: string[] = [];
  const ui = render(<StartMenu list={() => ({ rooms: rooms.filter((r) => !deleted.includes(r.id)), damaged })} onDelete={(id) => deleted.push(id)} onPick={(c) => picks.push(c)} />);
  return { ui, picks, deleted, type: async (...keys: string[]) => { await Bun.sleep(30); for (const k of keys) { ui.stdin.write(k); await Bun.sleep(30); } } };
}
test("saved rooms come first and can be continued", async () => {
  const m = menu([room("a", "den"), room("b", "lab")]);
  expect(m.ui.lastFrame()).toMatch(/Continue den +1 channel, saved today/);
  await m.type("\x1b[B", "\r"); expect(m.picks).toEqual([{ id: "continue", room: expect.objectContaining({ id: "b" }) }]);
});
test("deleting a save needs a second d", async () => {
  const m = menu([room("a", "den")]);
  await m.type("d"); expect(m.ui.lastFrame()).toContain("for good"); await m.type("x"); expect(m.deleted).toEqual([]);
  await m.type("d", "d"); expect(m.deleted).toEqual(["a"]); expect(m.ui.lastFrame()).not.toContain("Continue");
});
test("without saves the menu is unchanged, and damaged ones are mentioned", async () => {
  const m = menu([], 1); expect(m.ui.lastFrame()).toContain("1 saved room can't be opened");
  await m.type("d", "\r"); expect(m.picks).toEqual([{ id: "host" }]);
});
