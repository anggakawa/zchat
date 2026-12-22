import { expect, test } from "bun:test";
import { cleanText, isNick } from "../src/text.ts";

test("terminal control sequences cannot survive", () => {
  expect(cleanText("a\x1b[2Jb\x1b]0;title\x07c")).toBe("abc");
  expect(cleanText("a\x1b]8;;http://x\x1b\\link\x9b31mred")).toBe("alinkred");
  expect(cleanText("a\u202Eb\u2066c\x00\x7f\x1b")).toBe("abc");
});
test("newlines, tabs, emoji and other scripts are kept readable", () => {
  expect(cleanText("a\r\nb\tc")).toBe("a\nb  c");
  expect(cleanText("👩‍💻 你好 مرحبا")).toBe("👩‍💻 你好 مرحبا");
});
test("nicknames", () => {
  for (const ok of ["ana", "a_b-9", "x".repeat(20)]) expect(isNick(ok)).toBe(true);
  for (const bad of ["", "a b", "x".repeat(21), "a\n", "é"]) expect(isNick(bad)).toBe(false);
});
