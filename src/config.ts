import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { newIdentity, type Identity } from "./crypto.ts";

export const homeDir = () => process.env.ZCHAT_HOME ?? join(homedir(), ".zchat");

function read<T>(name: string): T | null {
  const file = join(homeDir(), name);
  if (!existsSync(file)) return null;
  try { return JSON.parse(readFileSync(file, "utf8")) as T; }
  catch { throw new Error(`${file} is damaged. Fix it, or move it away to start fresh.`); }
}
/** Writes a file only this user can read. The old copy stays intact if writing fails. */
export function writePrivate(name: string, value: unknown) {
  const file = join(homeDir(), name);
  mkdirSync(homeDir(), { recursive: true, mode: 0o700 });
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(value, null, 2), { mode: 0o600 });
  chmodSync(temp, 0o600);
  replace(temp, file);
}
/** Windows refuses to replace a file while another zchat is using it, so try again for up to about a second. */
function replace(temp: string, file: string) {
  for (let tries = 0; ; tries++) {
    try { return renameSync(temp, file); }
    catch (e) {
      const busy = ["EPERM", "EACCES", "EBUSY"].includes((e as NodeJS.ErrnoException).code ?? "");
      if (!busy || tries >= 50) { rmSync(temp, { force: true }); throw e; }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5 + Math.random() * 30);
    }
  }
}

/** AI agents get their own key, so nothing they say is signed as you. */
export function loadIdentity(who: "you" | "agent" = "you"): Identity {
  const file = who === "agent" ? "agent-identity.json" : "identity.json";
  const saved = read<Identity>(file);
  if (saved?.pub && saved.priv) return saved;
  const fresh = newIdentity();
  writePrivate(file, fresh);
  return fresh;
}
export const loadNick = () => read<{ nick?: string }>("settings.json")?.nick;
export const saveNick = (nick: string) => writePrivate("settings.json", { nick });

const MAX_KNOWN = 20_000, MAX_KEYS = 20;

/** Remembers which keys each nickname has used. Returns the nicknames that showed up with a new key. */
export function rememberKeys(people: { nick: string; pub: string }[], who: "you" | "agent" = "you"): string[] {
  const file = who === "agent" ? "agent-known.json" : "known.json";
  const known = new Map(Object.entries(read<Record<string, string[]>>(file) ?? {}));
  const changed: string[] = [];
  let dirty = false;
  for (const { nick, pub } of people) {
    const keys = known.get(nick.toLowerCase()) ?? [];
    if (keys.includes(pub)) continue;
    if (keys.length) changed.push(nick);
    // When full, keep what is already there: dropping old entries would drop their protection.
    if (keys.length >= MAX_KEYS || (!keys.length && known.size >= MAX_KNOWN)) continue;
    known.set(nick.toLowerCase(), [...keys, pub]);
    dirty = true;
  }
  if (dirty) writePrivate(file, Object.fromEntries(known));
  return changed;
}
