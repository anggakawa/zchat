#!/usr/bin/env node
import { createSocket } from "node:dgram";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { render } from "ink";
import pkg from "../package.json" with { type: "json" };
import { Agent, agentNick } from "./agent.ts";
import { App, type Leaving } from "./app.tsx";
import { ChatError, Client } from "./client.ts";
import { loadIdentity, loadNick, rememberKeys, saveNick } from "./config.ts";
import { formatRoomCode, newSecret, parseRoomCode, tunnelAddress } from "./crypto.ts";
import { startHost } from "./host.ts";
import { serveMcp } from "./mcp.ts";
import { deleteRoom, saveRoom, type SavedRoom } from "./saves.ts";
import { pickFromMenu, progressBar, style, working } from "./start.tsx";
import { cleanText, isNick } from "./text.ts";
import { downloadSize, findCloudflared, installCloudflared, openTunnel, type Tunnel } from "./tunnel.ts";

const USAGE = `zchat ${pkg.version}: chat from your terminal

  zchat                    choose from a menu
  zchat host [room name]   start a room and invite people
  zchat join [code]        join a room (asks for the code if you leave it out)
  zchat mcp                let an AI agent join rooms (the agent starts this itself)

  --local         host only for people on the same network, without a tunnel
  --nick <name>   use this nickname just this once
  --help, --version

Type /help inside a room for commands and what is private.`;

const say = (s: string) => process.stdout.write(s + "\n");

async function ask(question: string): Promise<string> {
  // A closed Ink screen leaves the keyboard "unreferenced", and Node would quit instead of waiting for an answer.
  process.stdin.ref();
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  rl.on("SIGINT", () => { rl.close(); say(""); process.exit(130); });
  try { return (await rl.question(style.question(question))).trim(); }
  finally {
    rl.close();
    // Closing pauses the keyboard a moment later. Without this wait, a chat screen opened next gets no keys.
    await new Promise((r) => setTimeout(r, 10));
  }
}
async function askNick(why = "", current?: string): Promise<string> {
  if (why) say(style.warn(why));
  for (;;) {
    const nick = await ask(current ? `Pick a nickname (Enter keeps ${current}): ` : "Pick a nickname: ");
    if (!nick && current) return current;
    if (isNick(nick)) return nick;
    say(style.warn("Use 1 to 20 letters, digits, - or _."));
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
    say(style.info(`Hosting uses cloudflared, Cloudflare's free tunnel program (${mb} MB, downloaded once from github.com/cloudflare).`));
    say(style.info(style.dim("By using it you accept Cloudflare's terms: https://www.cloudflare.com/website-terms/")));
    if (!/^(y|yes)?$/i.test(await ask("Download it now? [Y/n] "))) throw new Error("No problem. You can still host for people on your network with: zchat host --local");
  }
  let last = -1;
  const bin = await installCloudflared((p) => { if (p !== last) progressBar("Downloading", (last = p)); });
  say("");
  say(style.done("Downloaded and checked"));
  return bin;
}

/** Asks the terminal to fill the clipboard. Works over SSH too; terminals without support ignore it. */
const copy = (text: string) => void process.stdout.write(`\x1b]52;c;${Buffer.from(text).toString("base64")}\x07`);

const bell = () => void process.stdout.write("\x07");
// The room name inside the title was cleaned when it arrived, so it can't carry escape sequences.
const setTitle = (title: string) => void process.stdout.write(`\x1b]2;${title}\x07`);

async function chat(client: Client, roomCode: () => string, onQuit: (how: Leaving) => string | void) {
  // Remembers the window's title, and puts it back afterwards where the terminal can.
  process.stdout.write("\x1b[22;2t");
  const app = render(<App client={client} roomCode={roomCode} copy={copy} bell={bell} setTitle={setTitle} onQuit={onQuit} />, { alternateScreen: true, exitOnCtrlC: false });
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  const stop = () => { onQuit("close"); app.unmount(); };
  for (const s of signals) process.once(s, stop);
  await app.waitUntilExit();
  setTitle("");
  process.stdout.write("\x1b[23;2t");
  for (const s of signals) process.off(s, stop);
}

async function hostRoom(name: string, local: boolean, nickFlag?: string, saved?: SavedRoom) {
  const nick = await chooseNick(nickFlag), identity = loadIdentity(), secret = newSecret();
  const bin = local ? null : await getCloudflared();
  const roomName = saved?.name ?? (cleanText(name).replace(/\s+/g, " ").trim().slice(0, 40) || `${nick}'s room`);
  const host = await startHost({ name: roomName, secret, owner: identity, lan: local, saved });
  const client = new Client({ url: `http://127.0.0.1:${host.port}`, secret, nick, identity, remember: rememberKeys });
  let code = "", tunnel: Tunnel | undefined, left = "close" as Leaving;
  const leave = (how: Leaving) => {
    try {
      if (how === "save") saveRoom(host.room.snapshot(), [...client.channels.values()].flatMap((c) => (c.secret ? [{ name: c.name, secret: c.secret }] : [])));
      if (how === "delete" && saved) deleteRoom(saved.id);
    } catch (e) { return `Couldn't ${how} the room, so it's still open: ${(e as Error).message}`; }
    left = how;
  };
  const lobby = () => client.channels.get("lobby")!;
  let onlyLocal = false;
  try {
    if (bin) {
      tunnel = await working("Opening your room to the internet. This can take a minute.", openTunnel(bin, host.port, {
        address(url) {
          const first = !code;
          code = formatRoomCode(tunnelAddress(url), secret);
          if (!first) client.notice("The tunnel is back at a new address, so the old code no longer works. Type /invite for the new one.", lobby(), "warn");
        },
        lost: () => client.notice("The tunnel closed, so people outside have lost the room. Opening a new one...", lobby(), "warn"),
      }));
    } else code = formatRoomCode(`${await lanAddress()}:${host.port}`, secret);
    await client.connect();
    if (saved) await client.restore(saved.joined);
    say(style.invite(`npx zchat-cli join ${code}`));
    await ask("Press Enter to go in. ");
    client.notice("Your room is open. Type /invite to see the code again.", lobby());
    await chat(client, () => code, leave);
  } catch (e) {
    if (!bin || code) throw e;
    say(style.warn((e as Error).message));
    onlyLocal = /^(y|yes)$/i.test(await ask("Open the room for people on your network instead? [y/N] "));
    if (!onlyLocal) return;
  } finally {
    await host.close(left === "save");
    tunnel?.stop();
    client.close();
  }
  if (onlyLocal) return hostRoom(name, true, nick, saved);
  say(style.done(left === "save" ? "Room closed and saved. Run zchat again to continue it." : left === "delete" ? "Room closed. Nothing was kept." : "Room closed without saving."));
}

async function joinRoom(given: string | undefined, nickFlag?: string) {
  // People often paste the whole invite command, so use its last word.
  const code = (given ?? (await ask("Paste the invite you were sent: "))).trim().split(/\s+/).at(-1)!;
  const target = parseRoomCode(code);
  if (!target) throw new Error("That doesn't look like a room code. Codes look like some-words-here#secret.");
  const identity = loadIdentity();
  let nick = await chooseNick(nickFlag);
  for (;;) {
    const client = new Client({ ...target, nick, identity, remember: rememberKeys });
    try { await working("Joining", client.connect()); }
    catch (e) {
      if (!(e instanceof ChatError) || e.code !== "nick-taken") throw e;
      nick = await askNick(e.message);
      continue;
    }
    await chat(client, () => code.trim(), () => client.close());
    say(style.info(client.endReason));
    return;
  }
}

async function startMenu(nickFlag?: string) {
  const saved = nickFlag ?? loadNick(), current = isNick(saved) ? saved : undefined;
  const choice = await pickFromMenu(current);
  if (choice.id === "nick") {
    const nick = await askNick("", current);
    // Pressing Enter keeps things as they are, so a --nick meant for one session isn't saved.
    if (nick === current) return startMenu(nickFlag);
    saveNick(nick);
    say(style.done(`You are now ${nick}`));
    return startMenu();
  }
  if (choice.id === "continue") return hostRoom("", false, nickFlag, choice.room);
  if (choice.id === "host" || choice.id === "local") return hostRoom("", choice.id === "local", nickFlag);
  if (choice.id === "join") return joinRoom(undefined, nickFlag);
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
  if (command === "mcp") {
    if (process.stdin.isTTY) throw new Error("This is for AI agents, which start it themselves. To add it to Claude Code, run:\nclaude mcp add zchat -- npx -y zchat-cli mcp");
    const agent = new Agent({ identity: () => loadIdentity("agent"), remember: (people) => rememberKeys(people, "agent"), name: values.nick && agentNick(values.nick) });
    return serveMcp(agent, process.stdin, say, pkg.version);
  }
  if (command !== "host" && command !== "join") throw new Error(`There's no "${command}" command.\n\n${USAGE}`);
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error("zchat needs an interactive terminal.");
  if (command === "host") await hostRoom(rest.join(" "), values.local, values.nick);
  else await joinRoom(rest[0], values.nick);
}

main().then(() => process.exit(0), (e) => { process.stderr.write(`${style.warn((e as Error).message)}\n`); process.exit(1); });
