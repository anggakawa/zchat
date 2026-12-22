import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { download, findAddress } from "../src/tunnel.ts";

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
