import type { Client } from "./client.ts";
import { fingerprint } from "./crypto.ts";
import { LOBBY } from "./protocol.ts";
import { isNick } from "./text.ts";

const COPIED = "It's also on your clipboard, if your terminal allows that.";

export const HELP = `Commands
/private <name>   make a private channel and get its code
/join <code>      join a private channel
/code             show this channel's code
/who              list people and their key fingerprints
/leave            leave this private channel
/kick <nick>      remove someone (host only)
/quit             leave the room

Tab switches channels. Page Up and Page Down scroll. Start a message with // to send a slash.

What's private
#lobby is encrypted between you and the host, and the host can read it.
Private channels can be read only by people with the code, including anyone who gets it later. A code can't be cancelled, so make a new channel instead.
The host can still see who is connected and when they send. Cloudflare can see IP addresses and timing.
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
      case "code": {
        const { name, secret } = client.current;
        const invite = secret ? `/join ${name}#${secret}` : `npx zchat-cli join ${roomCode}`;
        copy(invite);
        return say(`To invite someone here, send them this:\n${invite}\n${COPIED}`);
      }
      case "who": return say(client.people.map((p) => {
        const tags = [p.pub === client.opts.identity.pub && "you", p.pub === client.owner && "host"].filter(Boolean).join(", ");
        return `${p.nick.padEnd(20)} ${fingerprint(p.pub)}${tags ? `  (${tags})` : ""}`;
      }).join("\n"));
      case "leave": return client.active === LOBBY ? say("You can't leave the lobby. Use /quit to leave the room.") : client.leaveChannel(client.active);
      case "kick": return isNick(arg) ? client.kick(arg) : say("Say who, like /kick bob.");
      default: return say(`There's no /${name} command. Type /help to see them all.`);
    }
  } catch (e) { say((e as Error).message); }
}
