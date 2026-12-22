import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { createHash } from "node:crypto";
import { download, findAddress, findOnPath, isBusy } from "../src/tunnel.ts";

const dir = mkdtempSync(join(tmpdir(), "zchat-test-"));
const server = Bun.serve({ port: 0, fetch: (q) => new URL(q.url).pathname === "/file" ? new Response("program") : new Response("no", { status: 404 }) });
afterAll(() => { server.stop(true); rmSync(dir, { recursive: true }); });
const sha = createHash("sha256").update("program").digest("hex");

test("finds the room address and ignores Cloudflare's own", () => {
  expect(findAddress('failed: Post "https://api.trycloudflare.com/tunnel"')).toBeNull();
  expect(findAddress("INF |  https://brave-otter-lamp.trycloudflare.com   |")).toBe("https://brave-otter-lamp.trycloudflare.com");
});
test("keeps a download only when its checksum matches", async () => {
  await download(`${server.url}file`, sha, join(dir, "good"));
  expect(existsSync(join(dir, "good"))).toBe(true);
  await expect(download(`${server.url}file`, "0".repeat(64), join(dir, "bad"))).rejects.toThrow("checksum");
  await expect(download(`${server.url}gone`, sha, join(dir, "gone"))).rejects.toThrow("404");
  expect(readdirSync(dir)).toEqual(["good"]);
});
test("an oversized or stalled download is stopped", async () => {
  await expect(download(`${server.url}file`, sha, join(dir, "big"), () => {}, 3)).rejects.toThrow("larger");
  const slow = Bun.serve({ port: 0, fetch: () => new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array(4)); } })) });
  await expect(download(slow.url.href, sha, join(dir, "slow"), () => {}, 100, 200)).rejects.toThrow();
  slow.stop(true);
  expect(readdirSync(dir)).toEqual(["good"]);
});
test("programs are found by full path, never in the current folder", () => {
  const name = process.platform === "win32" ? "tool.exe" : "tool", bin = join(dir, "bin"), before = process.cwd();
  mkdirSync(bin); writeFileSync(join(bin, name), "");
  try {
    process.chdir(bin);
    expect(findOnPath("tool", ["", ".", "bin"].join(delimiter))).toBeNull();
    expect(findOnPath("tool", [".", bin].join(delimiter))).toBe(join(bin, name));
  } finally { process.chdir(before); }
});
test("recognises Cloudflare refusing more tunnels", () => {
  expect(isBusy("quick tunnel provisioning failed with status 429")).toBe(true);
  expect(isBusy("failed with status 500 (ray 84290)")).toBe(false);
});
