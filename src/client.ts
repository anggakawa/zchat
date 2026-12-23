import { EventEmitter } from "node:events";
import WebSocket from "ws";
import {
  channelKeys, deriveTransport, newHello, newId, newSecret, openBody, parseChannelCode, parseHello, sealBody,
  signChat, signJoin, verifyChat, verifyHost, type ChannelKeys, type Identity, type RoomRef, type Transport,
} from "./crypto.ts";
import { CLOSE } from "./host.ts";
import { isHexId, LOBBY, type Chat, type ClientMessage, type ErrorCode, type HostMessage, type Person } from "./protocol.ts";
import { savedWhen } from "./saves.ts";
import { cleanText, isNick, MAX_TEXT, mentions } from "./text.ts";

export type Line =
  | { kind: "chat"; id: string; ts: number; nick: string; pub: string; text: string }
  | { kind: "notice"; id: string; ts: number; text: string; tone?: "warn" };
export type ChatLine = Extract<Line, { kind: "chat" }>;
export type Channel = { id: string; name: string; secret?: string; keys?: ChannelKeys; lines: Line[]; unread: number; /** Unread messages that name you. */ mentions: number; ready: boolean; /** Set once its history has arrived. */ loaded?: boolean; /** Goes up whenever lines change. */ rev: number };
export type Status = "connecting" | "online" | "reconnecting" | "ended";

const KEEP_LINES = 1000, KEEP_SEEN = 50_000, MAX_PEOPLE = 100, MAX_MET = 500, QUIET_MS = 75_000, CONNECT_MS = 20_000;

const REASONS: Record<ErrorCode, string> = {
  "nick-taken": "Someone in the room already uses that nickname.",
  "room-full": "The room is full.",
  kicked: "The host removed you from this room.",
  "no-channel": "No channel has that code. Check that you copied all of it.",
  "too-many-channels": "This room already has 50 channels.",
  "too-many-yours": "You can make up to 10 private channels in a room.",
  "too-fast": "Not sent: you're sending messages too quickly.",
  "not-owner": "Only the host can do that.",
  "no-person": "You can't remove that person, or they aren't here.",
  "bad-message": "The host refused that message.",
};

export class ChatError extends Error {
  constructor(message: string, readonly code?: ErrorCode | "bad-code") { super(message); }
}

type Options = {
  url: string; secret: string; nick: string; identity: Identity;
  /** Records people's keys. Returns the nicknames that were known with a different key. */
  remember?: (people: Person[]) => string[];
  giveUpMs?: number;
};

/**
 * One person's view of a room. Emits "change" after every update, "rejected" with text that was not sent, and
 * "message" for each new message from someone else, but not for the history that arrives on joining. "notice" is
 * for each line zchat itself adds.
 */
export class Client extends EventEmitter {
  status: Status = "connecting";
  endReason = "";
  room = "";
  owner = "";
  people: Person[] = [];
  channels = new Map<string, Channel>([[LOBBY, { id: LOBBY, name: LOBBY, lines: [], unread: 0, mentions: 0, ready: false, rev: 0 }]]);
  active = LOBBY;

  private ws?: WebSocket;
  private transport?: Transport;
  private session = newId();
  private seen = new Set<string>();
  private continued?: number;
  private ref?: RoomRef;
  private rememberFailed = false;
  private met = new Set<string>();
  private pending = new Map<string, { ch: string; text: string; conn: number }>();
  private waiting = new Map<string, { resolve(): void; reject(e: Error): void }>();
  private conn = 0;
  private droppedAt = 0;
  private attempts = 0;
  private retry?: NodeJS.Timeout;
  private quiet?: NodeJS.Timeout;
  private firstConnect?: { resolve(): void; reject(e: Error): void };

  constructor(readonly opts: Options) { super(); }

  get isOwner() { return this.owner === this.opts.identity.pub; }
  isMe(p: Person) { return p.nick === this.opts.nick && p.pub === this.opts.identity.pub; }
  /** Whether someone else's message mentions you. */
  namesMe(line: ChatLine) { return !this.isMe(line) && mentions(line.text, this.opts.nick); }
  get current() { return this.channels.get(this.active)!; }

  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.firstConnect = { resolve, reject };
      this.open();
    });
  }

  close() { this.end("You left the room."); }

  /** Sends to a channel, normally the active one. Returns why it could not, or null. */
  send(input: string, ch = this.current): string | null {
    const text = cleanText(input).trimEnd();
    if (!text.trim()) return null;
    if (text.length > MAX_TEXT) return `Messages can have up to ${MAX_TEXT} characters. This one has ${text.length}.`;
    if (this.status !== "online" || !ch.ready) return "Not sent: you're offline.";
    const secrets = [this.opts.secret, ...[...this.channels.values()].map((c) => c.secret)];
    if (secrets.some((s) => s && text.includes(s))) return "Not sent: that message contains a secret code. Share codes outside the room.";
    if (!this.ref) return "Not sent: you're offline.";
    const { identity, nick } = this.opts;
    const id = newId(), ts = Date.now();
    const body = ch.keys ? sealBody(ch.keys, id, identity.pub, text) : text;
    this.pending.set(id, { ch: ch.id, text, conn: this.conn });
    this.write({ t: "send", ch: ch.id, id, ts, body, sig: signChat(identity, this.ref, { ch: ch.id, id, ts, nick, body }) });
    return null;
  }

  async createChannel(name: string): Promise<string> {
    const secret = newSecret();
    await this.enter(name, secret, true);
    return `${name}#${secret}`;
  }
  async joinChannel(code: string) {
    const parsed = parseChannelCode(code);
    if (!parsed) throw new ChatError("That doesn't look like a channel code. Codes look like name#secret.");
    await this.enter(parsed.name, parsed.secret, false);
  }
  /** Goes back into private channels from a saved room. */
  async restore(channels: { name: string; secret: string }[]) {
    for (const c of channels) await this.enter(c.name, c.secret, true);
    this.select(LOBBY);
  }
  leaveChannel(id: string) {
    if (id === LOBBY || !this.channels.delete(id)) return;
    this.write({ t: "unsub", ch: id });
    if (this.active === id) this.active = LOBBY;
    this.changed();
  }
  select(id: string) {
    const ch = this.channels.get(id);
    if (!ch) return;
    this.active = id;
    ch.unread = ch.mentions = 0;
    this.changed();
  }
  kick(nick: string) { this.write({ t: "kick", nick }); }
  notice(text: string, channel = this.current, tone?: "warn") {
    const line: Line = { kind: "notice", id: newId(), ts: Date.now(), text: cleanText(text), tone };
    this.add(channel, line);
    this.emit("notice", line, channel);
    this.changed();
  }

  // ---- connection ----

  private open() {
    const conn = ++this.conn;
    const own = newHello();
    const ws = new WebSocket(this.opts.url.replace(/^http/, "ws"), { handshakeTimeout: CONNECT_MS, maxPayload: 256 * 1024, perMessageDeflate: false });
    this.ws = ws;
    this.transport = undefined;
    this.hear();
    ws.on("open", () => ws.send(JSON.stringify(own.hello)));
    ws.on("error", () => {});
    ws.on("message", (data) => {
      if (conn !== this.conn || this.status === "ended") return;
      this.hear();
      try {
        if (!this.transport) return this.greet(own, data.toString());
        this.receive(JSON.parse(this.transport.open(data as Buffer)) as HostMessage);
      } catch { ws.terminate(); }
    });
    ws.on("close", (code) => { if (conn === this.conn) this.dropped(code); });
  }

  private greet(own: ReturnType<typeof newHello>, raw: string) {
    const hello = parseHello(raw);
    if (!hello) throw new Error("not a zchat host");
    const { identity, nick, secret } = this.opts;
    this.transport = deriveTransport("client", secret, own, hello);
    this.write({ t: "join", nick, pub: identity.pub, session: this.session, sig: signJoin(identity, this.transport.transcript, nick) });
  }

  private write(m: ClientMessage) {
    if (this.transport && this.ws?.readyState === WebSocket.OPEN) this.ws.send(this.transport.seal(JSON.stringify(m)));
  }
  private hear() {
    clearTimeout(this.quiet);
    this.quiet = setTimeout(() => this.ws?.terminate(), this.channels.get(LOBBY)!.ready ? QUIET_MS : CONNECT_MS);
  }

  private dropped(code: number) {
    clearTimeout(this.quiet);
    if (this.status === "ended") return;
    if (code === CLOSE.badCode) return this.end("That room code is wrong. Check that you copied all of it.", "bad-code");
    if (code === CLOSE.kicked) return this.end(REASONS.kicked, "kicked");
    if (code === CLOSE.roomClosed) return this.end("The host closed the room.");
    if (code === CLOSE.roomSaved) return this.end("The host closed the room and saved its messages to continue later. You'll need a new invite.");
    for (const w of this.waiting.values()) w.reject(new ChatError("The connection dropped. Try again."));
    this.waiting.clear();
    if (this.firstConnect) return this.end("Couldn't reach that room. The host may have closed it.");
    if (this.status === "online") {
      this.status = "reconnecting";
      this.droppedAt = Date.now();
      this.attempts = 0;
      for (const c of this.channels.values()) c.ready = false;
    }
    if (Date.now() - this.droppedAt > (this.opts.giveUpMs ?? 120_000)) return this.end("Lost the connection. The host appears to be gone.");
    this.retry = setTimeout(() => this.open(), Math.min(10_000, 500 * 2 ** this.attempts++));
    this.changed();
  }

  private end(reason: string, code?: ChatError["code"]) {
    if (this.status === "ended") return;
    this.status = "ended";
    this.endReason = reason;
    clearTimeout(this.retry);
    clearTimeout(this.quiet);
    this.ws?.close();
    const ws = this.ws;
    setTimeout(() => ws?.terminate(), 500).unref();
    const error = new ChatError(reason, code);
    for (const w of this.waiting.values()) w.reject(error);
    this.waiting.clear();
    this.firstConnect?.reject(error);
    this.firstConnect = undefined;
    this.changed();
  }

  // ---- messages from the host ----

  private receive(m: HostMessage) {
    switch (m.t) {
      case "ping": return this.write({ t: "pong" });
      case "kicked": return this.end(REASONS.kicked, "kicked");
      case "welcome":
        this.room = cleanText(String(m.room)).replace(/\n/g, " ").slice(0, 40);
        if (!this.meetHost(m)) return this.end("This room's host couldn't prove who they are, so zchat left.");
        this.owner = this.ref!.owner;
        this.continued = Number.isFinite(m.continued) ? m.continued : undefined;
        for (const c of this.channels.values()) if (c.id !== LOBBY) this.write({ t: "sub", ch: c.id, create: true });
        return;
      case "people": return this.updatePeople(m.people);
      case "subbed": return this.subbed(m.ch);
      case "chat": return this.chat(m);
      case "error": return this.failed(m);
    }
  }

  /** Checks the host holds the key it claims, and is still the same host after a reconnect. */
  private meetHost(m: Extract<HostMessage, { t: "welcome" }>): boolean {
    const ref = { owner: String(m.owner), id: String(m.id) };
    if (!isHexId(m.id) || !verifyHost(ref, this.transport!.transcript, String(m.sig))) return false;
    if (this.ref && (this.ref.owner !== ref.owner || this.ref.id !== ref.id)) return false;
    this.ref = ref;
    return true;
  }

  private updatePeople(list: Person[]) {
    const people = list.slice(0, MAX_PEOPLE).filter((p) => isNick(p?.nick) && typeof p.pub === "string" && p.pub.length <= 43).map(({ nick, pub }) => ({ nick, pub }));
    const lobby = this.channels.get(LOBBY)!;
    if (this.status === "online") {
      const key = (p: Person) => p.nick + p.pub;
      const before = new Set(this.people.map(key)), after = new Set(people.map(key));
      for (const p of people) if (!before.has(key(p))) this.notice(`${p.nick} joined`, lobby);
      for (const p of this.people) if (!after.has(key(p))) this.notice(`${p.nick} left`, lobby);
    }
    this.people = people.sort((a, b) => a.nick.localeCompare(b.nick));
    this.meet(people, lobby);
    this.changed();
  }

  private meet(people: Person[], where: Channel) {
    // The cap stops a hostile host from filling our memory or our list of known people with made-up names.
    const fresh = people.filter((p) => p.pub !== this.opts.identity.pub && !this.met.has(p.nick + p.pub)).slice(0, Math.max(0, MAX_MET - this.met.size));
    if (!fresh.length || !this.opts.remember) return;
    for (const p of fresh) this.met.add(p.nick + p.pub);
    try {
      for (const nick of this.opts.remember(fresh.map(({ nick, pub }) => ({ nick, pub })))) {
        this.notice(`Careful: this ${nick} has a different key from the ${nick} you met before. Compare fingerprints with /who.`, where, "warn");
      }
    } catch (e) {
      if (!this.rememberFailed) this.notice(`zchat can't check whether you've met these people before. ${(e as Error).message}`, where, "warn");
      this.rememberFailed = true;
    }
  }

  private subbed(ch: string) {
    const channel = this.channels.get(ch);
    if (!channel) return;
    channel.ready = channel.loaded = true;
    for (const [id, p] of this.pending) if (p.ch === ch && p.conn !== this.conn) this.reject(id, "Not sent: the connection dropped.");
    this.waiting.get(ch)?.resolve();
    this.waiting.delete(ch);
    if (ch === LOBBY) {
      this.status = "online";
      if (this.firstConnect && this.continued) this.notice(`The host continued this room from a save made ${savedWhen(this.continued)}. Earlier messages come from it.`, channel);
      this.firstConnect?.resolve();
      this.firstConnect = undefined;
    }
    this.changed();
  }

  private chat(m: Chat) {
    const channel = this.channels.get(m.ch);
    if (!channel || this.seen.has(m.id)) return;
    let text: string;
    try {
      if (!isNick(m.nick) || !isHexId(m.id) || !this.ref || !verifyChat(m.pub, this.ref, m, m.sig)) throw new Error("bad signature");
      text = cleanText(channel.keys ? openBody(channel.keys, m.id, m.pub, m.body) : m.body).slice(0, MAX_TEXT);
    } catch { return this.notice("Hid a message that failed its security check.", channel, "warn"); }
    this.seen.add(m.id);
    if (this.seen.size > KEEP_SEEN) this.seen.delete(this.seen.values().next().value!);
    this.pending.delete(m.id);
    this.meet([m], channel);
    const line: ChatLine = { kind: "chat", id: m.id, ts: m.ts, nick: m.nick, pub: m.pub, text };
    this.add(channel, line);
    if (m.ch !== this.active) { channel.unread++; if (this.namesMe(line)) channel.mentions++; }
    if (channel.loaded && !this.isMe(line)) this.emit("message", line, channel);
    this.changed();
  }

  private failed(m: Extract<HostMessage, { t: "error" }>) {
    const reason = REASONS[m.code] ?? "The host reported a problem.";
    if (this.transport && !this.channels.get(LOBBY)!.ready && (m.code === "nick-taken" || m.code === "kicked" || m.code === "room-full")) return this.end(reason, m.code);
    if (m.id) return this.reject(m.id, reason);
    const waiter = m.ch && this.waiting.get(m.ch);
    if (waiter) { this.waiting.delete(m.ch!); return waiter.reject(new ChatError(reason, m.code)); }
    this.notice(reason);
  }

  private reject(id: string, reason: string) {
    const p = this.pending.get(id);
    if (!p) return;
    this.pending.delete(id);
    const channel = this.channels.get(p.ch);
    if (channel) this.notice(reason, channel, "warn");
    this.emit("rejected", p.text);
  }

  // ---- state ----

  private async enter(name: string, secret: string, create: boolean) {
    const keys = channelKeys(secret);
    if (this.channels.has(keys.id)) return this.select(keys.id);
    if (this.status !== "online") throw new ChatError("You're offline. Try again once you're reconnected.");
    this.channels.set(keys.id, { id: keys.id, name, secret, keys, lines: [], unread: 0, mentions: 0, ready: false, rev: 0 });
    try {
      await new Promise<void>((resolve, reject) => {
        this.waiting.set(keys.id, { resolve, reject });
        this.write({ t: "sub", ch: keys.id, create });
      });
    } catch (e) {
      this.channels.delete(keys.id);
      this.changed();
      throw e;
    }
    this.select(keys.id);
  }
  private add(channel: Channel, line: Line) {
    channel.rev++;
    channel.lines.push(line);
    if (channel.lines.length > KEEP_LINES) channel.lines.shift();
  }
  private changed() { this.emit("change"); }
}
