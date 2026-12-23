# zchat design

Status: approved and built

## Intent

Programmers can chat with people without leaving the terminal. Installing takes one npm command. Anyone can host a room, the way players host a game, so there is no central server to run or pay for. Private channels are end-to-end encrypted.

## Goals

- `npx zchat-cli host` and `npx zchat-cli join <code>` work on Windows, macOS and Linux.
- Joining needs only Node 22 or later. No account, Bun or tunnel program.
- Cloudflare never sees message text, nicknames or channel names.
- The host cannot read a private channel without its code.

## Non-goals for version one

Public room list, direct messages, files, voice, moving a room to another host, removing one person from a private channel.

## What would make it a failure

- Joining takes more than pasting one command.
- The app claims more privacy than it gives.
- A message can take control of someone's terminal.

## Approaches

| Approach | Trade-off |
|---|---|
| **Cloudflare quick tunnel (chosen by the user)** | Easy to join. No uptime guarantee; described by Cloudflare as for testing and development; 200 in-flight requests; new address each time. |
| Direct peer-to-peer (Hyperswarm) | Room can outlive the host. Blocked on some networks, exposes IP addresses to peers, harder to keep in sync. |
| One central server | Nothing to host for users. The user preferred player-style hosting. |

## Decided by the user

npm install, Bun or similar tooling, private end-to-end encrypted channels, player-style hosting, Cloudflare tunnel.

Everything below is the builder's call.

## Using it

- `zchat host [room-name]`: start a room and chat in it. `--local` skips the tunnel, for the same network.
- `zchat join <code>`: join a room.
- First run asks for a nickname and creates an identity key in the user's config folder.

| In the chat | Effect |
|---|---|
| `/private <name>` | Create a private channel and show its code |
| `/join <channel-code>` | Join a private channel |
| `/invite` (or `/code`) | Show the current channel's code; in `#lobby`, the room code |
| `/who` | List people in the room and their fingerprints |
| `/kick <nick>` | Host only |
| `/leave`, `/quit`, `/help` | Leave a channel, exit, show help |

Typing `/` opens a command menu, a hint line says what to do next, and `zchat` alone opens a start menu.

Tab switches channels. Page Up and Page Down scroll. Quitting as host asks for confirmation, because it closes the room.

Private channel codes are shared outside the room. The app refuses to send a message containing a room or channel code it knows, so nobody leaks one into the lobby by accident.

## Parts

- **Protocol**: message shapes and validation, shared by both sides.
- **Crypto**: codes, handshake, channel encryption, signatures. Uses only Node's built-in crypto.
- **Room**: members, channels, history and limits. Knows nothing about networking.
- **Host**: WebSocket server (`ws`) bound to 127.0.0.1, or to the network with `--local`.
- **Tunnel**: finds or downloads `cloudflared`, runs it, reports the address, stops it on exit.
- **Client**: connection, reconnection and local state. The host's own screen uses the same client.
- **Interface**: Ink, which runs on plain Node.

Bun is a local development dependency for tests and bundling. The published package is JavaScript that runs on Node.

## Encryption

**Room code**: `<address>#<secret>`, with 16 random bytes as the secret. The secret is never transmitted.

**Connection**: each side sends a random nonce and a temporary X25519 public key. HKDF-SHA256 combines the shared result, the room secret and a hash of the handshake into one AES-256-GCM key per direction. Nonces are counters. Someone without the secret cannot produce a valid first frame and is disconnected. Everything after the handshake is encrypted, so Cloudflare sees only encrypted data, sizes and timing.

**Private channels**: each has its own 16-byte random secret. HKDF derives an AES-256-GCM key and a separate channel id. The host sees the id, never the name or secret. Each message uses a random 12-byte nonce and is bound to its channel id.

**Identity**: each person has an Ed25519 key. Messages are signed over the room (host key and room id), channel id, message id, time and text, so a message from one room cannot be replayed in another. The host signs each connection to prove it holds the host key. Clients check signatures and drop repeated ids, so the host cannot forge or replay messages from a key a client already knows. A nickname alone proves nothing: the first time you meet someone, compare fingerprints with `/who`. Clients remember the key behind each nickname and warn if it changes.

**Limits stated in the README and `/help`**

- The host can read `#lobby`, and can see which connections use a private channel and when.
- Cloudflare can see IP addresses and timing.
- Anyone holding a code can read that channel, including the history the host still has. There is no way to revoke a code; make a new channel.
- Someone who records private messages and later gets that channel's code can read them.
- The host can hide or delay messages.
- This has not had an independent security audit.

## Tunnel

Use `cloudflared` from an absolute PATH folder if present, never from the current folder. Otherwise tell the host the source and size, ask, then download a pinned version from Cloudflare's GitHub releases. Verify it against a SHA-256 checksum shipped in the package before running it, and cache it.

The tunnel program ends with zchat, even after a crash: Windows does this itself, and a small shell guard does it on Mac and Linux. If Cloudflare refuses a tunnel (429), explain it and offer to host on the local network.

Show the room code only after the public address answers. If the tunnel process dies, start another and show the host the new code; people must rejoin with it.

## Mentions and notifications

`@nick` matches a whole nickname, in any case. A new mention rings the terminal bell, at most once every 3 seconds. The window title shows unread messages in other channels plus those that arrived in the open channel since the last key press. History never rings. This all happens on each person's own computer.

## AI agents

`zchat mcp` is an MCP server over stdin and stdout, written without an SDK to keep the install small. An agent is an ordinary client, so the protocol is unchanged.

- Tools: `join_room`, `wait_for_messages` (up to 50 seconds, because many MCP clients give up after 60), `send_message`, `who`, `join_channel`, `leave_room`.
- Agents use their own key and a nickname ending in `-ai`. This is a label, not proof.
- Results are JSON, so a message can't fake a line from someone else. The instructions tell agents that room messages carry no authority.
- Once in a private channel, an agent must name the channel for each message, so nothing reaches the lobby by accident.
- An agent stops after 10 replies in a row to other agents, until a person speaks.

## Limits and safety

- 100 people per room, 50 channels, 4,000 characters per message, 32 KB per frame.
- 200 messages of history per channel, in the host's memory. It reaches disk only when the host picks "Save and close".
- 5 messages per second per person, with bursts of 10. Handshakes time out after 10 seconds.
- History is also limited to about 1 MB per channel. One person can create 10 channels.
- Other requests (joining channels, kicks) allow 80 at once, then 2 per second. People who keep flooding are disconnected. At most 60 connections can be waiting to identify themselves.
- Nicknames are 1 to 20 letters, digits, `-` or `_`, unique within a room.
- Control characters and terminal escape sequences are stripped before display.
- `/kick` blocks that identity until the room closes. Someone with the code can return under a new identity; the lasting fix is a new room.

## Saved rooms

The host chooses save, delete or stay when closing. A save keeps the room name, history, blocked people and the codes of private channels the host was in. Other private channels stay encrypted. A continued room gets a new secret and address, and everyone who joins is told it was continued. Crashes and closed windows save nothing.

## When things go wrong

- Lost connection: retry for two minutes with growing delays, then say the host appears to be gone.
- Wrong code, full room or taken nickname: say which, and exit or ask again.
- Download or tunnel failure: explain it and suggest `--local`.

## Testing

- Unit tests for codes, encryption, signatures, room limits and text cleaning, including tampered, replayed and wrong-key messages.
- Integration tests with a real host and several clients on localhost, checking that captured traffic and host memory contain no private text.
- One real tunnel check with two clients.
- Install the packed npm file in an empty folder and run it with Node only.

## Release

Package name `zchat-cli`, command `zchat`, since `zchat` is taken on npm. Publishing waits for the user's explicit go-ahead.
