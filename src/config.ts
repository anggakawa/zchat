import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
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
  renameSync(temp, file);
}

export function loadIdentity(): Identity {
  const saved = read<Identity>("identity.json");
  if (saved?.pub && saved.priv) return saved;
  const fresh = newIdentity();
  writePrivate("identity.json", fresh);
  return fresh;
}
export const loadNick = () => read<{ nick?: string }>("settings.json")?.nick;
export const saveNick = (nick: string) => writePrivate("settings.json", { nick });

/** Remembers which keys each nickname has used. Returns true when a known nickname shows up with a new key. */
export function rememberKey(nick: string, pub: string): boolean {
  const known = new Map(Object.entries(read<Record<string, string[]>>("known.json") ?? {}));
  const keys = known.get(nick.toLowerCase()) ?? [];
  if (keys.includes(pub)) return false;
  known.set(nick.toLowerCase(), [...keys, pub]);
  writePrivate("known.json", Object.fromEntries(known));
  return keys.length > 0;
}
