import { expect, test } from "bun:test";
import type { Line } from "../src/client.ts";
import { layout } from "../src/rows.ts";
import { forgetColors } from "../src/theme.ts";

const me = { nick: "ana", pub: "A" };
const chat = (id: string, nick: string, min: number, text = id): Line => ({ kind: "chat", id, ts: new Date().setHours(12, 0, 0, 0) + min * 60_000, nick, pub: nick, text });
const NOON = new Date().setHours(12, 0, 0, 0);
const kinds = (lines: Line[], width = 40) => layout(lines, width, me).map((r) => r.kind).join(" ");

test("one person's messages share a name line until someone else speaks or time passes", () => {
  expect(kinds([chat("1", "bob", 0), chat("2", "bob", 1)])).toBe("name text text");
  expect(kinds([chat("1", "bob", 0), chat("2", "cat", 1)])).toBe("name text gap name text");
  expect(kinds([chat("1", "bob", 0), chat("2", "bob", 9)])).toBe("name text gap name text");
});
test("long text wraps, and codes and warnings stand out", () => {
  expect(kinds([chat("1", "bob", 0, "x".repeat(50))], 22)).toBe("name text text text");
  expect(kinds([{ kind: "notice", id: "n", ts: NOON, text: "Send:\n/join a#" + "k".repeat(22) }], 60)).toBe("notice code");
  expect(kinds([{ kind: "notice", id: "w", ts: NOON, text: "Careful", tone: "warn" }])).toBe("warn");
});
test("a nonsense timestamp doesn't break the screen", () => {
  expect(layout([{ ...chat("1", "bob", 0), ts: Number.MAX_SAFE_INTEGER }], 40, me)[1]!.time).toBe("--:--");
});
test("broken lines don't start with a stray space, typed indentation stays", () => {
  const text = (s: string) => layout([chat("i", "bob", 0, s)], 14, me).slice(1).map((r) => r.text);
  expect(text("aaaaaa bbbbb cc")).toEqual(["aaaaaa bbbbb", "cc"]);
  expect(text("if x:\n  y")).toEqual(["if x:", "  y"]);
});
test("people get different colours while there are enough, even with one shared key", () => {
  forgetColors();
  const colors = ["p1", "p2", "p3"].map((n) => layout([{ ...chat(n, n, 0), pub: "same" } as Line], 40, me)[0]!.color);
  expect(new Set(colors).size).toBe(3);
});
test("older days are marked", () => {
  const old = { ...chat("1", "bob", 0), ts: NOON - 3 * 86_400_000 } as Line;
  expect(kinds([old, chat("2", "bob", 0)])).toBe("day name text day name text");
});
