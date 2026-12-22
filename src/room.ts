import { newId } from "./crypto.ts";
import { LOBBY, type Chat, type ClientMessage, type ErrorCode, type HostMessage } from "./protocol.ts";

const MAX_PEOPLE = 100, MAX_CHANNELS = 50, MAX_HISTORY = 200, MAX_YOURS = 10, MAX_CHANNEL_BYTES = 1_000_000;
// Messages: 5 a second, 10 at once. Everything else a client may ask for: 2 a second, 80 at once.
const TALK = { rate: 5, burst: 10 }, ACT = { rate: 2, burst: 80 };

type Bucket = { left: number; at: number };

export type Member = {
  nick: string; pub: string; session: string;
  send(m: HostMessage): void; close(): void;
  talk: Bucket; act: Bucket;
};
type Channel = { members: Set<Member>; history: Chat[]; bytes: number; by?: string };
const sizeOf = (c: Chat) => c.body.length + 250;

export type RoomState = { id: string; name: string; channels: { id: string; history: Chat[] }[]; blocked: string[] };

/** The rules of a room. Private channel bodies pass through here as ciphertext. */
export class Room {
  members = new Set<Member>();
  now = Date.now;
  /** When this room was saved, if it was continued from a save. */
  readonly continued?: number;
  readonly id: string;
  private channels = new Map<string, Channel>([[LOBBY, { members: new Set(), history: [], bytes: 0 }]]);
  private blocked = new Set<string>();

  constructor(readonly name: string, readonly owner: string, saved?: RoomState & { savedAt: number }) {
    this.continued = saved?.savedAt;
    this.id = saved?.id ?? newId();
    for (const c of saved?.channels ?? []) {
      const history = c.history.slice(-MAX_HISTORY);
      this.channels.set(c.id, { members: new Set(), history, bytes: history.reduce((n, m) => n + sizeOf(m), 0) });
    }
    for (const pub of saved?.blocked ?? []) this.blocked.add(pub);
  }

  snapshot(): RoomState {
    return { id: this.id, name: this.name, channels: [...this.channels].map(([id, c]) => ({ id, history: [...c.history] })), blocked: [...this.blocked] };
  }

  join(nick: string, pub: string, session: string, send: Member["send"], close: Member["close"]): Member | ErrorCode {
    if (this.blocked.has(pub)) return "kicked";
    const holder = this.find(nick);
    // Only the same running app may take its nickname back, after a dropped connection.
    if (holder && (holder.pub !== pub || holder.session !== session)) return "nick-taken";
    if (holder) { this.leave(holder); holder.close(); }
    if (this.members.size >= MAX_PEOPLE) return "room-full";
    const member: Member = { nick, pub, session, send, close, talk: { left: TALK.burst, at: this.now() }, act: { left: ACT.burst, at: this.now() } };
    this.members.add(member);
    send({ t: "welcome", room: this.name, owner: this.owner, id: this.id, continued: this.continued });
    this.announce();
    this.subscribe(member, LOBBY, false);
    return member;
  }

  leave(member: Member) {
    if (!this.members.delete(member)) return;
    for (const id of [...this.channels.keys()]) this.unsubscribe(member, id);
    this.announce();
  }

  handle(member: Member, m: ClientMessage) {
    if (!this.members.has(member)) return;
    if (m.t !== "send" && !this.spend(member.act, ACT)) return this.drop(member);
    if (m.t === "sub") this.subscribe(member, m.ch, m.create);
    else if (m.t === "unsub" && m.ch !== LOBBY) this.unsubscribe(member, m.ch);
    else if (m.t === "send") this.chat(member, m);
    else if (m.t === "kick") this.kick(member, m.nick);
  }

  private spend(b: Bucket, { rate, burst }: typeof TALK): boolean {
    const now = this.now();
    b.left = Math.min(burst, b.left + ((now - b.at) / 1000) * rate);
    b.at = now;
    if (b.left < 1) return false;
    b.left--;
    return true;
  }
  private drop(member: Member) {
    this.leave(member);
    member.close();
  }
  private find(nick: string) {
    return [...this.members].find((m) => m.nick.toLowerCase() === nick.toLowerCase());
  }
  private announce() {
    const people = [...this.members].map(({ nick, pub }) => ({ nick, pub }));
    for (const m of [...this.members]) m.send({ t: "people", people });
  }
  private subscribe(member: Member, ch: string, create: boolean) {
    let channel = this.channels.get(ch);
    if (!channel) {
      if (!create) return member.send({ t: "error", code: "no-channel", ch });
      if (this.channels.size > MAX_CHANNELS) return member.send({ t: "error", code: "too-many-channels", ch });
      if ([...this.channels.values()].filter((c) => c.by === member.pub).length >= MAX_YOURS) return member.send({ t: "error", code: "too-many-yours", ch });
      this.channels.set(ch, (channel = { members: new Set(), history: [], bytes: 0, by: member.pub }));
    }
    if (!channel.members.has(member)) {
      channel.members.add(member);
      for (const chat of channel.history) member.send(chat);
    }
    member.send({ t: "subbed", ch });
  }
  private unsubscribe(member: Member, ch: string) {
    const channel = this.channels.get(ch);
    channel?.members.delete(member);
    if (channel && ch !== LOBBY && !channel.members.size && !channel.history.length) this.channels.delete(ch);
  }
  private chat(member: Member, m: Extract<ClientMessage, { t: "send" }>) {
    const channel = this.channels.get(m.ch);
    if (!channel?.members.has(member)) return member.send({ t: "error", code: "no-channel", ch: m.ch, id: m.id });
    if (!this.spend(member.talk, TALK)) {
      // Someone who keeps flooding past the limit is disconnected.
      if (!this.spend(member.act, ACT)) return this.drop(member);
      return member.send({ t: "error", code: "too-fast", ch: m.ch, id: m.id });
    }
    const chat: Chat = { t: "chat", ch: m.ch, id: m.id, ts: m.ts, nick: member.nick, pub: member.pub, body: m.body, sig: m.sig };
    channel.history.push(chat);
    channel.bytes += sizeOf(chat);
    while (channel.history.length > MAX_HISTORY || channel.bytes > MAX_CHANNEL_BYTES) channel.bytes -= sizeOf(channel.history.shift()!);
    for (const to of [...channel.members]) to.send(chat);
  }
  private kick(member: Member, nick: string) {
    if (member.pub !== this.owner) return member.send({ t: "error", code: "not-owner" });
    const target = this.find(nick);
    if (!target || target === member) return member.send({ t: "error", code: "no-person" });
    if (target.pub === this.owner) return member.send({ t: "error", code: "no-person" });
    this.blocked.add(target.pub);
    for (const m of [...this.members].filter((m) => m.pub === target.pub)) {
      m.send({ t: "kicked" });
      this.leave(m);
      m.close();
    }
  }
}
