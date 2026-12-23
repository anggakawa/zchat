import type { Client } from "./client.ts";
import { fingerprint } from "./crypto.ts";
import { LOBBY } from "./protocol.ts";
import { isNick } from "./text.ts";

const COPIED = "It's also on your clipboard, if your terminal allows that.";

export type Command = { name: string; arg?: string; help: string; hostOnly?: boolean };
export const COMMANDS: Command[] = [
  { name: "invite", help: "Show and copy the code that lets people in here" },
  { name: "private", arg: "<name>", help: "Make a private channel, like /private plans" },
  { name: "join", arg: "<code>", help: "Join a private channel with its code" },
  { name: "who", help: "List people and their key fingerprints" },
  { name: "leave", help: "Leave this private channel" },
  { name: "kick", arg: "<nick>", help: "Remove someone from the room", hostOnly: true },
  { name: "help", help: "Explain commands and what is private" },
  { name: "quit", help: "Leave the room" },
];
export const usage = (c: Command) => `/${c.name}${c.arg ? " " + c.arg : ""}`;

/** Commands to suggest while someone is still typing a command's name. */
export function suggest(text: string, isOwner: boolean): Command[] {
  const typed = /^\/([a-z]*)$/i.exec(text)?.[1]?.toLowerCase();
  return typed === undefined ? [] : COMMANDS.filter((c) => c.name.startsWith(typed) && (isOwner || !c.hostOnly));
}
/** The nickname someone is partway through typing after @, just before the cursor. */
export function suggestNick(before: string, people: string[]): { nick: string; typed: number } | undefined {
  const typed = /(?:^|[^\w-])@([\w-]*)$/.exec(before)?.[1]?.toLowerCase();
  if (typed === undefined || people.some((p) => p.toLowerCase() === typed)) return;
  const nick = people.find((p) => p.toLowerCase().startsWith(typed));
  return nick ? { nick, typed: typed.length } : undefined;
}
export const commandIn = (text: string) => COMMANDS.find((c) => c.name === /^\/(\w+)/.exec(text)?.[1]?.toLowerCase());

export const HELP = `Commands
${COMMANDS.map((c) => `${usage(c).padEnd(16)}  ${c.help}${c.hostOnly ? " (host only)" : ""}`).join("\n")}

Tab switches channels, or finishes a nickname after @. Mention someone with @nick to ring their terminal. Page Up and Page Down scroll. Start a message with // to send a slash.

What's private
#lobby is encrypted between you and the host, and the host can read it.
Private channels can be read only by people with the code, including anyone who gets it later. A code can't be cancelled, so make a new channel instead.
The host can still see who is connected and when they send. Cloudflare can see IP addresses and timing.
When closing a room, the host can save its messages on their computer and continue it later. You'll see a notice if a room was continued.
Names ending in -ai are AI agents. They pass what they read to their AI provider.
A nickname proves nothing by itself. Compare fingerprints from /who over a call or in person.
zchat has not had an independent security audit.`;

/** Runs a slash command. Returns "quit" when the person asked to leave. */
export async function runCommand(client: Client, input: string, roomCode: string, copy: (text: string) => void): Promise<"quit" | void> {
  const [name = "", ...rest] = input.slice(1).trim().split(/\s+/);
  const arg = rest.join(" ");
  const say = (s: string) => client.notice(s);
  try {
    switch (name.toLowerCase()) {
      case "help": return say(HELP);
      case "quit": case "exit": return "quit";
      case "private": {
        if (!isNick(arg)) return say("Name the channel, like /private plans. Use up to 20 letters, digits, - or _.");
        const code = await client.createChannel(arg);
        copy(`/join ${code}`);
        return say(`This is a new private channel. Send this code to people outside the room:\n${code}\nThey join with /join followed by the code. ${COPIED}`);
      }
      case "join": return arg ? await client.joinChannel(arg) : say("Add the channel's code, like /join plans#secret.");
      case "invite": case "code": {
        const { name, secret } = client.current;
        const invite = secret ? `/join ${name}#${secret}` : `npx zchat-cli join ${roomCode}`;
        copy(invite);
        return say(`To invite someone here, send them this:\n${invite}\n${COPIED}`);
      }
      case "who": return say(client.people.map((p) => {
        const tags = [p.pub === client.opts.identity.pub && p.nick === client.opts.nick && "you", p.pub === client.owner && "host"].filter(Boolean).join(", ");
        return `${p.nick.padEnd(20)} ${fingerprint(p.pub)}${tags ? `  (${tags})` : ""}`;
      }).join("\n"));
      case "leave": return client.active === LOBBY ? say("You can't leave the lobby. Use /quit to leave the room.") : client.leaveChannel(client.active);
      case "kick": return isNick(arg) ? client.kick(arg) : say("Say who, like /kick bob.");
      default: return say(`There's no /${name} command. Type /help to see them all.`);
    }
  } catch (e) { say((e as Error).message); }
}
