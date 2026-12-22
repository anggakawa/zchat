import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
