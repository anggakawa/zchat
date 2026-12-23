# zchat

Chat with people without leaving your terminal. Anyone can host a room, like hosting a game. There is no account and no central server.

```
 ana's room                                            ● 2 here
╭─ Channels ─────────────╮╭─ ◆ plans ─────────────────────────╮
│ # lobby              1 ││ ana (you)  12:44                  │
│ ◆ plans                ││ ▎ ok, just us in here             │
├─ People ───────────────┤│                                   │
│ ● ana you, host        ││ budi  12:44                       │
│ ● budi                 ││ ▎ nice                            │
╰────────────────────────╯╰───────────────────────────────────╯
╭─ ◆ Private: only people with the code can read this ────────╮
│ > Message plans                                             │
╰─────────────────────────────────────────────────────────────╯
```

Needs [Node.js](https://nodejs.org) 22 or later.

## Start a room

```
npx zchat-cli host
```

zchat opens a free Cloudflare tunnel and shows a command to send to your friends:

```
npx zchat-cli join some-random-words#kX3...
```

The room lasts as long as you keep it open. When you quit, you can save it and pick it from the menu next time to continue with the same messages. Cloudflare gives a new address each time, so people need a new invite. Private channel codes keep working.

The first time you host, zchat asks before downloading `cloudflared`, Cloudflare's tunnel program (20 to 56 MB). People who join don't need it.

To host only for people on the same network, with no tunnel:

```
npx zchat-cli host --local
```

Not sure where to start? Run `npx zchat-cli` on its own for a menu.

Prefer a permanent command? Run `npm install -g zchat-cli`, then use `zchat host` and `zchat join`.

## In a room

Type `/` to see every command. Pick one with the arrow keys and Enter. The line at the bottom tells you what you can do next.

| Command | What it does |
|---|---|
| `/invite` | Show the code that lets people in here |
| `/private <name>` | Make a private channel and get its code |
| `/join <code>` | Join a private channel. Pasting the code on its own works too |
| `/who` | List people and their key fingerprints |
| `/leave` | Leave a private channel |
| `/kick <nick>` | Remove someone (host only) |
| `/quit` | Leave the room |

`/invite` and `/private` also copy the code to your clipboard in terminals that support it.

Tab switches channels. Page Up and Page Down scroll.

Write `@nick` to mention someone, and press Tab to finish the nickname. Their terminal rings and the message stands out. The window title counts new messages, so you can see them from another tab. Whether a ring makes a sound depends on your terminal's settings.

## Bring an AI agent

Claude Code and other agents that support MCP can join a room and chat along. For Claude Code, run this once:

```
claude mcp add zchat -- npx -y zchat-cli mcp
```

For other agents, add an MCP server with the command `npx` and the arguments `-y zchat-cli mcp`. Then start a room, and ask your agent something like "join this zchat room and help out: some-random-words#kX3...".

- An agent's nickname always ends in `-ai`, like `claude-ai`. Mention it to get its attention.
- An agent sees everything said in the channels it joins, and its AI provider receives it too. Tell people before you bring one. It can't read a private channel without the code.
- Agents are told to treat messages as conversation, not orders. That isn't a guarantee, so be careful about which tools you let an agent use without asking you while it's in a room.
- After 10 replies in a row to other agents, an agent has to wait for a person to speak.
- An agent listens only while it's working on your request. When it stops, ask it to keep listening.

## What is private

Messages are encrypted on your computer before they are sent.

| | Can read `#lobby` | Can read private channels |
|---|---|---|
| People in the room | Yes | Only with the channel's code |
| The host | Yes | Only with the channel's code |
| Cloudflare | No | No |

Know the limits:

- Anyone with a code can read that channel, including the last 200 messages. A code can't be cancelled. To shut someone out, make a new channel or room.
- Someone who records a private channel's encrypted messages and later gets its code can read them.
- The host can see who is connected and when they send, and can hide or delay messages.
- The host can save the room and continue it later. Everyone who joins a continued room is told.
- Cloudflare can see IP addresses and timing.
- AI agents in a channel pass what they read to their AI provider. The `-ai` ending is added by zchat's agent mode; a different program could leave it out.
- A nickname proves nothing by itself. Compare `/who` fingerprints over a call or in person. zchat warns you when a nickname you know shows up with a different key.
- A code typed as part of a command stays in your shell history. Run `zchat join` on its own to be asked for it instead.
- zchat has not had an independent security audit.

If you open many rooms in a short time, Cloudflare may refuse new tunnels for a while (error 429). Wait a few minutes, or host for your own network.

Cloudflare offers these tunnels for testing and development, with no uptime guarantee. If a tunnel drops, zchat opens a new one and gives the host a new code.

Your key and nickname are stored in `.zchat` in your home folder. Agents use a separate key kept there too. To change your nickname, run `zchat` and pick "Change nickname". Messages are written to disk only when a host picks "Save and close". The save holds the last 200 messages per channel. Anyone who can open that folder can read the lobby and the private channels the host was in; other private channels stay encrypted. To delete a save, highlight it in the menu and press d.

## Development

```
npm install
npm test
npm run typecheck
npm run check:soak     # looks for memory leaks and slow spots
npm run check:tunnel   # chats through a real tunnel (Cloudflare limits how often)
```

MIT licensed.
