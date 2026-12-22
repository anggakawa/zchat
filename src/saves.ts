import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { homeDir, writePrivate } from "./config.ts";
import { isHexId, parseClientMessage } from "./protocol.ts";
import type { RoomState } from "./room.ts";
import { cleanText, isNick } from "./text.ts";

/** A room the host chose to keep. `joined` holds the codes of private channels the host was in. */
export type SavedRoom = RoomState & { v: 2; savedAt: number; joined: { name: string; secret: string }[] };

const isId = isHexId;
const fileFor = (id: string) => join(homeDir(), "rooms", `${id}.json`);

export function saveRoom(state: RoomState, joined: SavedRoom["joined"]): SavedRoom {
  const saved: SavedRoom = { v: 2, id: state.id, savedAt: Date.now(), name: state.name, channels: state.channels, blocked: state.blocked, joined };
  writePrivate(join("rooms", `${saved.id}.json`), saved);
  return saved;
}
export function deleteRoom(id: string) {
  if (isId(id)) rmSync(fileFor(id), { force: true });
}

/** Saved rooms, newest first. Files that are damaged or from an older version are counted, never deleted. */
export function listRooms(): { rooms: SavedRoom[]; damaged: number } {
  const dir = join(homeDir(), "rooms");
  const files = existsSync(dir) ? readdirSync(dir).filter((f) => isId(f.replace(/\.json$/, "")) && f.endsWith(".json")) : [];
  const rooms = files.flatMap((f) => { try { return check(JSON.parse(readFileSync(join(dir, f), "utf8")), f) ?? []; } catch { return []; } });
  return { rooms: rooms.sort((a, b) => b.savedAt - a.savedAt), damaged: files.length - rooms.length };
}

function check(r: any, file: string): SavedRoom | null {
  const good = r?.v === 2 && `${r.id}.json` === file && typeof r.name === "string" && Number.isFinite(r.savedAt)
    && Array.isArray(r.blocked) && r.blocked.every((b: unknown) => typeof b === "string")
    && Array.isArray(r.joined) && r.joined.every((j: any) => isNick(j?.name) && /^[A-Za-z0-9_-]{22}$/.test(j.secret))
    && Array.isArray(r.channels) && r.channels.every((c: any) => (c?.id === "lobby" || isId(c?.id)) && Array.isArray(c.history)
      && c.history.every((m: any) => m?.t === "chat" && m.ch === c.id && isNick(m.nick) && typeof m.pub === "string" && parseClientMessage(JSON.stringify({ ...m, t: "send" }))));
  return good ? { ...r, name: cleanText(r.name).replace(/\n/g, " ").slice(0, 40) } : null;
}

export function savedWhen(ts: number, now = new Date()): string {
  const d = new Date(ts), time = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  return d.toDateString() === now.toDateString() ? `today ${time}` : `${d.getDate()} ${d.toLocaleString("en", { month: "short" })} ${time}`;
}
