import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { Resolver } from "node:dns/promises";
import { chmodSync, createWriteStream, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { homeDir } from "./config.ts";
import { GREETING } from "./host.ts";

const VERSION = "2026.12.2";
type Asset = { file: string; mb: number; sha256: string };
const WINDOWS: Asset = { file: "cloudflared-windows-amd64.exe", mb: 56, sha256: "6957105acaf646bd45a85f651057bde93738a7124dc41d6324f8abfe530a7264" };
const ASSETS: Record<string, Asset> = {
  "win32-x64": WINDOWS,
  "win32-arm64": WINDOWS,
  "darwin-x64": { file: "cloudflared-darwin-amd64.tgz", mb: 22, sha256: "f64432dc7b116f78f70853900cc2bb2fd8bc2d9b38acd704b23dcdce2cacfa97" },
  "darwin-arm64": { file: "cloudflared-darwin-arm64.tgz", mb: 20, sha256: "9a01239dc2fbdb1af4b7ea7230db612069ae2e6a2ca4466ee70e18b04b7156e3" },
  "linux-x64": { file: "cloudflared-linux-amd64", mb: 41, sha256: "758796d8fdea3c095a6899865e50a7a80b99d12d63a6e0e881ac14dcb1da51c2" },
  "linux-arm64": { file: "cloudflared-linux-arm64", mb: 38, sha256: "4dcab96c353485a9b7f3919c2762f2875560553469460c821a696b6f16e2d947" },
};

const binDir = () => join(homeDir(), "bin");
const cached = () => join(binDir(), `cloudflared-${VERSION}${process.platform === "win32" ? ".exe" : ""}`);

export function findCloudflared(): string | null {
  if (existsSync(cached())) return cached();
  return spawnSync("cloudflared", ["--version"], { stdio: "ignore", windowsHide: true }).status === 0 ? "cloudflared" : null;
}
export const downloadSize = () => ASSETS[`${process.platform}-${process.arch}`]?.mb ?? null;

export async function installCloudflared(progress: (percent: number) => void): Promise<string> {
  const asset = ASSETS[`${process.platform}-${process.arch}`];
  if (!asset) throw new Error("There's no ready-made cloudflared for this computer. Install it yourself, or host with --local.");
  const url = `https://github.com/cloudflare/cloudflared/releases/download/${VERSION}/${asset.file}`;
  const target = cached();
  if (!asset.file.endsWith(".tgz")) {
    await download(url, asset.sha256, target, progress);
  } else {
    const archive = join(binDir(), asset.file), out = join(binDir(), `unpack-${process.pid}`);
    await download(url, asset.sha256, archive, progress);
    try {
      mkdirSync(out, { recursive: true });
      if (spawnSync("tar", ["-xzf", archive, "-C", out, "cloudflared"], { stdio: "ignore" }).status !== 0) throw new Error("Couldn't unpack cloudflared.");
      renameSync(join(out, "cloudflared"), target);
    } finally {
      rmSync(archive, { force: true });
      rmSync(out, { recursive: true, force: true });
    }
  }
  chmodSync(target, 0o755);
  return target;
}

/** Downloads to a temporary name and keeps the file only if its checksum matches. */
export async function download(url: string, sha256: string, target: string, progress: (percent: number) => void = () => {}) {
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`Download failed (${res.status}).`);
  mkdirSync(dirname(target), { recursive: true });
  const temp = `${target}.${process.pid}.part`, hash = createHash("sha256");
  const total = Number(res.headers.get("content-length")) || 0;
  let done = 0;
  const meter = new Transform({
    transform(chunk, _enc, next) {
      hash.update(chunk);
      done += chunk.length;
      if (total) progress(Math.floor((done / total) * 100));
      next(null, chunk);
    },
  });
  try {
    await pipeline(Readable.fromWeb(res.body as any), meter, createWriteStream(temp));
    if (hash.digest("hex") !== sha256) throw new Error("The downloaded file doesn't match its checksum, so it was deleted.");
    renameSync(temp, target);
  } finally { rmSync(temp, { force: true }); }
}

export function findAddress(output: string): string | null {
  return output.match(/https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/)?.[0] ?? null;
}

export type Tunnel = { stop(): void };

/** Keeps a tunnel open. Calls onAddress each time a new public address is confirmed to work. */
export async function openTunnel(bin: string, port: number, on: { address(url: string): void; lost(): void }): Promise<Tunnel> {
  let child: ChildProcess | undefined, stopped = false;
  const stop = () => { stopped = true; child?.kill(); };
  process.once("exit", stop);

  const start = async () => {
    const run = launch(bin, port);
    child = run.child;
    try {
      const url = await run.address;
      await waitUntilReachable(url, () => stopped || run.child.exitCode !== null);
      if (stopped) return;
      on.address(url);
      run.child.once("exit", () => { if (!stopped) { on.lost(); void restart(); } });
      if (run.child.exitCode !== null) throw new Error("cloudflared stopped.");
    } catch (e) { run.child.kill(); throw e; }
  };
  const restart = async () => {
    for (let wait = 2000; !stopped; wait = Math.min(60_000, wait * 2)) {
      try { return await start(); } catch { await new Promise((r) => setTimeout(r, wait).unref()); }
    }
  };
  try { await start(); } catch (e) { stop(); throw e; }
  return { stop };
}

function launch(bin: string, port: number): { child: ChildProcess; address: Promise<string> } {
  // Our own empty config: a personal ~/.cloudflared/config.yml would stop quick tunnels from working.
  mkdirSync(homeDir(), { recursive: true, mode: 0o700 });
  const config = join(homeDir(), "cloudflared.yml");
  writeFileSync(config, "# Used by zchat. Left empty on purpose.\n");
  const child = spawn(bin, ["tunnel", "--config", config, "--no-autoupdate", "--url", `http://127.0.0.1:${port}`], { stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
  const address = new Promise<string>((resolve, reject) => {
    let log = "";
    const timer = setTimeout(() => reject(new Error("Cloudflare didn't open a tunnel in time.")), 45_000);
    child.once("error", (e) => { clearTimeout(timer); reject(new Error(`Couldn't start cloudflared: ${e.message}`)); });
    child.once("exit", () => {
      clearTimeout(timer);
      const why = log.split("\n").filter((l) => /ERR|error|failed/i.test(l)).at(-1)?.trim().slice(0, 300);
      reject(new Error(`cloudflared stopped before the room was ready.${why ? ` It said: ${why}` : ""}`));
    });
    child.stderr!.on("data", (d) => {
      log = (log + d).slice(-20_000);
      const url = findAddress(log);
      if (url && log.includes("Registered tunnel connection")) { clearTimeout(timer); resolve(url); }
    });
  });
  return { child, address };
}

async function waitUntilReachable(url: string, cancelled: () => boolean) {
  const pause = () => new Promise((r) => setTimeout(r, 1000));
  // Ask a public DNS server first. Asking this computer too early can make it remember "no such address".
  const dns = new Resolver({ timeout: 2000, tries: 1 });
  dns.setServers(["1.1.1.1", "1.0.0.1"]);
  for (let i = 0; i < 20 && !cancelled(); i++) {
    try { await dns.resolve4(new URL(url).hostname); break; } catch { await pause(); }
  }
  const end = Date.now() + 45_000;
  while (Date.now() < end && !cancelled()) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
      if ((await res.text()) === GREETING) return;
    } catch {}
    await pause();
  }
  throw new Error("The tunnel opened, but its address never answered.");
}
