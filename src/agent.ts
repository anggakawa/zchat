import { ChatError, Client, type ChatLine, type Line } from "./client.ts";
import { fingerprint, parseRoomCode, type Identity } from "./crypto.ts";
import { LOBBY, type Person } from "./protocol.ts";
import { isNick } from "./text.ts";

/** Marks AI agents, so people know who they're talking to and agents can tell each other apart from people. */
const MARK = "-ai", MAX_NAME = 20 - MARK.length;
const isAgent = (nick: string) => nick.toLowerCase().endsWith(MARK);
export const MAX_WAIT_S = 50;
/** Replies to other agents allowed in a row before a person has to say something. */
const MAX_EXCHANGES = 10;
const KEEP_EVENTS = 500, HISTORY = 50, CONFIRM_MS = 5000;

export function agentNick(name: string): string {
  const base = isAgent(name) ? name.slice(0, -MARK.length) : name;
  if (!isNick(base) || base.length > MAX_NAME) throw new Error(`Agent nicknames use 1 to ${MAX_NAME} letters, digits, - or _. zchat adds ${MARK} to the end.`);
  return base + MARK;
}

type Message = { type: "message"; channel: string; from: string; ai: boolean; text: string; time: string; mentions_you: boolean };
type Event = Message | { type: "notice"; channel: string; text: string; warning: boolean };
type Options = { identity: () => Identity; name?: string; remember?: (people: Person[]) => string[] };

/** A room seen by an AI agent: it asks for what's new instead of watching a screen. */
export class Agent {
  private client?: Client;
  private events: Event[] = [];
  private missed = 0;
  private wakers = new Set<() => void>();
  private exchanges = 0;
  private answeringAgent = false;

  constructor(private readonly opts: Options) {}

  async join(code: string, name = this.opts.name ?? "agent") {
    if (this.client && this.client.status !== "ended") throw new Error("You're already in a room. Use leave_room first.");
    // People often paste the whole invite command, so use its last word.
    const target = parseRoomCode(code.trim().split(/\s+/).at(-1)!);
    if (!target) throw new Error("That doesn't look like a room code. Codes look like some-words-here#secret.");
    const client = new Client({ ...target, nick: agentNick(name), identity: this.opts.identity(), remember: this.opts.remember });
    this.client = client;
    this.events = [];
    this.missed = this.exchanges = 0;
    this.answeringAgent = false;
    client.on("message", (line: ChatLine, channel: { name: string }) => {
      if (isAgent(line.nick)) this.answeringAgent = true;
      else { this.answeringAgent = false; this.exchanges = 0; }
      this.push(this.message(line, channel.name));
    });
    client.on("notice", (line: Line, channel: { name: string }) => this.push({ type: "notice", channel: channel.name, text: line.text, warning: line.kind === "notice" && line.tone === "warn" }));
    client.on("change", () => { if (client.status === "ended") this.wake(); });
    try { await client.connect(); }
    catch (e) { if (this.client === client) this.client = undefined; throw e; }
    const { history, notices } = this.arrive(LOBBY);
    return { room: client.room, you: client.opts.nick, people: this.who(), history, notices };
  }

  async joinChannel(code: string) {
    const client = this.here();
    await client.joinChannel(code.trim().replace(/^\/join\s+/, ""));
    const { name } = client.current;
    return { channel: name, ...this.arrive(client.active) };
  }

  /** Returns what's new since the last call, waiting for something to arrive if there is nothing yet. */
  async wait({ seconds = 30, mentionsOnly = false, signal }: { seconds?: number; mentionsOnly?: boolean; signal?: AbortSignal }) {
    const client = this.here(true), end = Date.now() + Math.min(MAX_WAIT_S, Math.max(0, seconds)) * 1000;
    const wanted = (e: Event) => (e.type === "message" ? !mentionsOnly || e.mentions_you : e.warning);
    while (client.status !== "ended" && !signal?.aborted && !this.events.some(wanted) && Date.now() < end) {
      await new Promise<void>((resolve) => {
        const done = () => { clearTimeout(timer); this.wakers.delete(done); signal?.removeEventListener("abort", done); resolve(); };
        const timer = setTimeout(done, end - Date.now());
        this.wakers.add(done);
        signal?.addEventListener("abort", done);
      });
    }
    // Nobody will read a cancelled answer, so keep the messages for the next call.
    const events = signal?.aborted ? [] : this.events.splice(0);
    const missed = signal?.aborted ? 0 : this.missed;
    this.missed -= missed;
    return { status: client.status, ...(client.status === "ended" && { reason: client.endReason }), ...(missed && { missed }), events };
  }

  async send(text: string, name?: string) {
    const client = this.here(), all = [...client.channels.values()];
    // Guessing the channel could put a private reply in the lobby.
    if (name === undefined && all.length > 1) throw new Error(`Say which channel this is for: ${all.map((c) => c.name).join(", ")}.`);
    const found = name === undefined ? all : all.filter((c) => c.name === name.replace(/^#/, ""));
    if (!found.length) throw new Error(`You're not in a channel called ${name}.`);
    if (found.length > 1) throw new Error(`You're in more than one channel called ${name}, so this wasn't sent.`);
    if (!text.trim()) throw new Error("The message is empty.");
    if (this.answeringAgent && this.exchanges >= MAX_EXCHANGES) throw new Error(`Not sent: you've replied to other agents ${MAX_EXCHANGES} times with no person speaking. Wait for a person to say something.`);
    const channel = found[0]!;
    const mine = () => channel.lines.findLast((l) => l.kind === "chat" && client.isMe(l));
    const before = mine();
    const problem = client.send(text, channel);
    if (problem) throw new Error(problem);
    if (this.answeringAgent) { this.exchanges++; this.answeringAgent = false; }
    await this.confirmed(client, () => mine() !== before);
    return { sent: true, channel: channel.name };
  }

  who() {
    const client = this.here();
    return client.people.map((p) => ({ nick: p.nick, you: client.isMe(p), host: p.pub === client.owner, ai: isAgent(p.nick), fingerprint: fingerprint(p.pub) }));
  }

  leave() {
    this.client?.close();
    this.client = undefined;
  }

  private here(evenEnded = false): Client {
    if (!this.client) throw new Error("You're not in a room. Use join_room with an invite code first.");
    if (this.client.status === "ended" && !evenEnded) throw new Error(`${this.client.endReason} Use join_room to join a room.`);
    return this.client;
  }

  /** The history of a channel just joined. Its messages leave the queue, so they aren't handed over twice. */
  private arrive(id: string) {
    const client = this.client!, channel = client.channels.get(id)!;
    const notices = this.events.flatMap((e) => (e.type === "notice" && e.channel === channel.name ? [e.text] : []));
    this.events = this.events.filter((e) => e.channel !== channel.name);
    return { history: channel.lines.flatMap((l) => (l.kind === "chat" ? [this.message(l, channel.name)] : [])).slice(-HISTORY), notices };
  }

  private message(line: ChatLine, channel: string): Message {
    const time = new Date(line.ts);
    return {
      type: "message", channel, from: line.nick, ai: isAgent(line.nick), text: line.text,
      time: Number.isNaN(time.getTime()) ? "unknown" : time.toISOString(), mentions_you: !!this.client?.namesMe(line),
    };
  }

  /** Waits until the host has passed our message on, or says why it didn't. */
  private confirmed(client: Client, arrived: () => boolean): Promise<void> {
    return new Promise((resolve, reject) => {
      const stop = () => { clearTimeout(timer); client.off("change", check).off("rejected", refused); };
      const check = () => {
        if (arrived()) { stop(); resolve(); }
        else if (client.status === "ended") { stop(); reject(new Error(client.endReason)); }
      };
      const refused = () => { stop(); reject(new ChatError("The host didn't pass that message on. You may be sending too quickly, so wait a few seconds.")); };
      const timer = setTimeout(() => { stop(); reject(new Error("The host hasn't confirmed that message. It may still arrive, so check before sending it again.")); }, CONFIRM_MS);
      client.on("change", check).on("rejected", refused);
      check();
    });
  }

  private push(e: Event) {
    this.events.push(e);
    if (this.events.length > KEEP_EVENTS) { this.events.shift(); this.missed++; }
    this.wake();
  }
  private wake() { for (const w of [...this.wakers]) w(); }
}
