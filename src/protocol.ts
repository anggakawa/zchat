import { isNick } from "./text.ts";

export const LOBBY = "lobby";
export const MAX_FRAME = 32 * 1024;
export const MAX_BODY = 20_000;

export type Person = { nick: string; pub: string };
export type Chat = { t: "chat"; ch: string; id: string; ts: number; nick: string; pub: string; body: string; sig: string };

export type ClientMessage =
  | { t: "join"; nick: string; pub: string; session: string; sig: string }
  | { t: "sub"; ch: string; create: boolean }
  | { t: "unsub"; ch: string }
  | { t: "send"; ch: string; id: string; ts: number; body: string; sig: string }
  | { t: "kick"; nick: string }
  | { t: "pong" };

export type ErrorCode = "nick-taken" | "room-full" | "kicked" | "no-channel" | "too-many-channels" | "too-many-yours" | "too-fast" | "not-owner" | "no-person" | "bad-message";

export type HostMessage =
  | { t: "welcome"; room: string; owner: string; id: string; continued?: number; sig?: string }
  | { t: "people"; people: Person[] }
  | { t: "subbed"; ch: string }
  | Chat
  | { t: "error"; code: ErrorCode; ch?: string; id?: string }
  | { t: "kicked" }
  | { t: "ping" };

export const isHexId = (s: unknown): s is string => typeof s === "string" && /^[0-9a-f]{32}$/.test(s);
const isChannel = (s: unknown): s is string => s === LOBBY || isHexId(s);
const isText = (s: unknown, max: number): s is string => typeof s === "string" && s.length > 0 && s.length <= max;

export function parseClientMessage(raw: string): ClientMessage | null {
  let m: any;
  try { m = JSON.parse(raw); } catch { return null; }
  switch (m?.t) {
    case "join": return isNick(m.nick) && isText(m.pub, 43) && isHexId(m.session) && isText(m.sig, 100) ? { t: "join", nick: m.nick, pub: m.pub, session: m.session, sig: m.sig } : null;
    case "sub": return isChannel(m.ch) && typeof m.create === "boolean" ? { t: "sub", ch: m.ch, create: m.create } : null;
    case "unsub": return isChannel(m.ch) ? { t: "unsub", ch: m.ch } : null;
    case "send": return isChannel(m.ch) && isHexId(m.id) && Number.isSafeInteger(m.ts) && isText(m.body, MAX_BODY) && isText(m.sig, 100)
      ? { t: "send", ch: m.ch, id: m.id, ts: m.ts, body: m.body, sig: m.sig } : null;
    case "kick": return isNick(m.nick) ? { t: "kick", nick: m.nick } : null;
    case "pong": return { t: "pong" };
    default: return null;
  }
}
