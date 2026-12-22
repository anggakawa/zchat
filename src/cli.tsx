#!/usr/bin/env node
import { createSocket } from "node:dgram";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { render } from "ink";
import pkg from "../package.json" with { type: "json" };
import { App } from "./app.tsx";
import { ChatError, Client } from "./client.ts";
import { loadIdentity, loadNick, rememberKey, saveNick } from "./config.ts";
import { formatRoomCode, newSecret, parseRoomCode, tunnelAddress } from "./crypto.ts";
import { startHost } from "./host.ts";
import { cleanText, isNick } from "./text.ts";
import { downloadSize, findCloudflared, installCloudflared, openTunnel, type Tunnel } from "./tunnel.ts";

const USAGE = `zchat ${pkg.version}: chat from your terminal

  zchat                    choose from a menu
  zchat host [room name]   start a room and invite people
  zchat join [code]        join a room (asks for the code if you leave it out)

  --local         host only for people on the same network, without a tunnel
  --nick <name>   use this nickname just this once
  --help, --version

Type /help inside a room for commands and what is private.`;

const say = (s: string) => process.stdout.write(s + "\n");

async function ask(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  rl.on("SIGINT", () => { rl.close(); say(""); process.exit(130); });
  try { return (await rl.question(question)).trim(); }
  finally {
    rl.close();
    // Closing pauses the keyboard a moment later. Without this wait, a chat screen opened next gets no keys.
    await new Promise((r) => setTimeout(r, 10));
  }
}
async function askNick(why = ""): Promise<string> {
  if (why) say(why);
  for (;;) {
    const nick = await ask("Your nickname: ");
    if (isNick(nick)) return nick;
    say("Use 1 to 20 letters, digits, - or _.");
  }
}
async function chooseNick(flag?: string): Promise<string> {
  if (flag !== undefined) {
    if (!isNick(flag)) throw new Error("Nicknames use 1 to 20 letters, digits, - or _.");
    return flag;
  }
  const saved = loadNick();
  if (isNick(saved)) return saved;
  const nick = await askNick();
  saveNick(nick);
  return nick;
}

/** This computer's address on the local network. Connecting a UDP socket picks the route without sending anything. */
function lanAddress(): Promise<string> {
  return new Promise((resolve) => {
    const s = createSocket("udp4");
    const done = (a: string) => { s.close(); resolve(a); };
    s.once("error", () => done("127.0.0.1"));
    s.connect(53, "1.1.1.1", () => done(s.address().address));
  });
}

async function getCloudflared(): Promise<string> {
  const found = findCloudflared();
  if (found) return found;
  const mb = downloadSize();
  if (mb) {
    say(`Hosting uses cloudflared, Cloudflare's free tunnel program (${mb} MB, downloaded once from github.com/cloudflare).`);
    say("By using it you accept Cloudflare's terms: https://www.cloudflare.com/website-terms/");
    if (!/^(y|yes)?$/i.test(await ask("Download it now? [Y/n] "))) throw new Error("No problem. You can still host for people on your network with: zchat host --local");
  }
  let last = -1;
  const bin = await installCloudflared((p) => { if (p !== last && process.stdout.isTTY) process.stdout.write(`\rDownloading ${(last = p)}%`); });
  say("");
  return bin;
}

/** Asks the terminal to fill the clipboard. Works over SSH too; terminals without support ignore it. */
const copy = (text: string) => void process.stdout.write(`\x1b]52;c;${Buffer.from(text).toString("base64")}\x07`);

async function chat(client: Client, roomCode: () => string, onQuit: () => void) {
  const app = render(<App client={client} roomCode={roomCode} copy={copy} onQuit={onQuit} />, { alternateScreen: true, exitOnCtrlC: false });
  for (const signal of ["SIGTERM", "SIGHUP"] as const) process.once(signal, () => { onQuit(); app.unmount(); });
  await app.waitUntilExit();
}

async function hostRoom(name: string, local: boolean, nickFlag?: string) {
  const nick = await chooseNick(nickFlag), identity = loadIdentity(), secret = newSecret();
  const bin = local ? null : await getCloudflared();
  const roomName = cleanText(name).replace(/\s+/g, " ").trim().slice(0, 40) || `${nick}'s room`;
  const host = await startHost({ name: roomName, secret, owner: identity.pub, lan: local });
  const client = new Client({ url: `http://127.0.0.1:${host.port}`, secret, nick, identity, remember: rememberKey });
  let code = "", tunnel: Tunnel | undefined;
  const lobby = () => client.channels.get("lobby")!;
  try {
    if (bin) {
      say("Opening a tunnel. This can take up to a minute...");
      tunnel = await openTunnel(bin, host.port, {
        address(url) {
          const first = !code;
          code = formatRoomCode(tunnelAddress(url), secret);
          if (!first) client.notice("The tunnel is back at a new address, so the old code no longer works. Type /invite for the new one.", lobby());
        },
        lost: () => client.notice("The tunnel closed, so people outside have lost the room. Opening a new one...", lobby()),
      });
    } else code = formatRoomCode(`${await lanAddress()}:${host.port}`, secret);
    await client.connect();
    say(`\nYour room is open. Send people this command:\n\n  npx zchat-cli join ${code}\n\nAnyone with this code can join.`);
    await ask("Press Enter to go in. ");
    client.notice("Your room is open. Type /invite to see the code again.", lobby());
    await chat(client, () => code, () => {});
  } catch (e) {
    if (bin && !code) throw new Error(`${(e as Error).message}\nYou can still host for people on your network with: zchat host --local`);
    throw e;
  } finally {
    await host.close();
    tunnel?.stop();
    client.close();
  }
  say("Room closed.");
}

async function joinRoom(given: string | undefined, nickFlag?: string) {
  // People often paste the whole invite command, so use its last word.
  const code = (given ?? (await ask("Paste the invite you were sent: "))).trim().split(/\s+/).at(-1)!;
  const target = parseRoomCode(code);
  if (!target) throw new Error("That doesn't look like a room code. Codes look like some-words-here#secret.");
  const identity = loadIdentity();
  let nick = await chooseNick(nickFlag);
  say("Joining...");
  for (;;) {
    const client = new Client({ ...target, nick, identity, remember: rememberKey });
    try { await client.connect(); }
    catch (e) {
      if (!(e instanceof ChatError) || e.code !== "nick-taken") throw e;
      nick = await askNick(e.message);
      continue;
    }
    await chat(client, () => code.trim(), () => client.close());
    say(client.endReason);
    return;
  }
}

async function startMenu(nickFlag?: string) {
  say(`zchat: chat from your terminal

  1  Start a room and invite people
  2  Join a room with an invite
  3  Start a room for this network only (no download)
`);
  for (;;) {
    const choice = await ask("Choose 1, 2 or 3: ");
    if (choice === "1" || choice === "3") return hostRoom("", choice === "3", nickFlag);
    if (choice === "2") return joinRoom(undefined, nickFlag);
  }
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { local: { type: "boolean", default: false }, nick: { type: "string" }, help: { type: "boolean", short: "h" }, version: { type: "boolean", short: "v" } },
  });
  const [command, ...rest] = positionals;
  if (values.version) return say(pkg.version);
  if (values.help) return say(USAGE);
  if (!command && process.stdin.isTTY && process.stdout.isTTY) return startMenu(values.nick);
  if (!command) return say(USAGE);
  if (command !== "host" && command !== "join") throw new Error(`There's no "${command}" command.\n\n${USAGE}`);
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error("zchat needs an interactive terminal.");
  if (command === "host") await hostRoom(rest.join(" "), values.local, values.nick);
  else await joinRoom(rest[0], values.nick);
}

main().then(() => process.exit(0), (e) => { process.stderr.write(`${(e as Error).message}\n`); process.exit(1); });
