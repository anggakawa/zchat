import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rememberKeys } from "../src/config.ts";

const home = mkdtempSync(join(tmpdir(), "zchat-config-"));
process.env.ZCHAT_HOME = home;
afterAll(() => { delete process.env.ZCHAT_HOME; rmSync(home, { recursive: true }); });

test("a new key behind a known nickname is reported once", () => {
  expect(rememberKeys([{ nick: "ana", pub: "1" }, { nick: "constructor", pub: "1" }])).toEqual([]);
  expect(rememberKeys([{ nick: "Ana", pub: "2" }])).toEqual(["Ana"]);
  expect(rememberKeys([{ nick: "ana", pub: "1" }, { nick: "ana", pub: "2" }])).toEqual([]);
});
test("a damaged list is reported, not replaced", () => {
  writeFileSync(join(home, "known.json"), "{oops");
  expect(() => rememberKeys([{ nick: "ana", pub: "1" }])).toThrow("damaged");
});
test("several zchats on one computer can save at the same moment", async () => {
  const dir = mkdtempSync(join(tmpdir(), "zchat-busy-"));
  const code = `import { writePrivate } from ${JSON.stringify(join(import.meta.dir, "../src/config.ts"))}; for (let i = 0; i < 150; i++) writePrivate("known.json", { i });`;
  const runs = Array.from({ length: 4 }, () => Bun.spawn([process.execPath, "-e", code], { env: { ...process.env, ZCHAT_HOME: dir }, stderr: "ignore" }).exited);
  expect(await Promise.all(runs)).toEqual([0, 0, 0, 0]);
  expect(readdirSync(dir)).toEqual(["known.json"]);
  rmSync(dir, { recursive: true });
});
test("what an agent learns is kept apart from what you know", () => {
  expect(rememberKeys([{ nick: "zed", pub: "1" }], "agent")).toEqual([]);
  expect(rememberKeys([{ nick: "zed", pub: "2" }], "agent")).toEqual(["zed"]);
});
