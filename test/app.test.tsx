import { afterEach, expect, test } from "bun:test";
import { render } from "ink-testing-library";
import { App } from "../src/app.tsx";
import { Client } from "../src/client.ts";
import { newIdentity, newSecret } from "../src/crypto.ts";
import { startHost } from "../src/host.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const f of cleanup.splice(0).reverse()) await f(); });

async function screen(asHost = false) {
  const me = newIdentity(), secret = newSecret();
  const host = await startHost({ name: "den", secret, owner: asHost ? me.pub : "someone" });
  const url = `http://127.0.0.1:${host.port}`;
  const client = new Client({ url, secret, nick: "ana", identity: me }), bob = new Client({ url, secret, nick: "bob", identity: newIdentity() });
  await client.connect(); await bob.connect();
  let quits = 0;
  const copied: string[] = [];
  const ui = render(<App client={client} roomCode={() => "addr#" + secret} copy={(t) => copied.push(t)} onQuit={() => quits++} />);
  cleanup.push(() => host.close(), () => { client.close(); bob.close(); }, () => ui.unmount());
  const type = async (...keys: string[]) => { for (const k of keys) { ui.stdin.write(k); await Bun.sleep(25); } };
  const sees = async (s: string) => { const end = Date.now() + 3000; while (!ui.lastFrame()!.includes(s)) { if (Date.now() > end) throw new Error(`never saw "${s}" in:\n${ui.lastFrame()}`); await Bun.sleep(10); } };
  await sees("lobby >"); await Bun.sleep(50);
  return { ui, client, bob, type, sees, quits: () => quits, copied, secret };
}
const ENTER = "\r", TAB = "\t", LEFT = "\x1b[D", BACK = "\x7f";

test("type, edit and send; incoming messages appear", async () => {
  const s = await screen();
  await s.type("helo", LEFT, "l", ENTER); await s.sees("ana hello");
  await s.type("👩‍💻x", BACK, BACK, "ok", ENTER); await s.sees("ana ok");
  s.bob.send("hi \x1b[2Jana"); await s.sees("bob hi ana");
});
test("Enter still sends when it arrives together with the text", async () => {
  const s = await screen();
  await s.type("all at once\r"); await s.sees("ana all at once");
});
test("private channel, separate drafts, and unread counts", async () => {
  const s = await screen();
  await s.type("/private plans", ENTER); await s.sees("plans (private) >"); await s.sees("plans#");
  expect(s.copied[0]).toMatch(/^\/join plans#[\w-]{22}$/);
  await s.type("for plans only", TAB); await s.sees("lobby >");
  expect(s.ui.lastFrame()).not.toContain("for plans only");
  s.bob.send("psst"); await s.sees("bob psst");
  await s.type(TAB); await s.sees("for plans only");
  s.bob.send("again"); await s.sees("lobby (1)");
});
test("a guest quits at once, a host is asked first", async () => {
  const g = await screen(); await g.type("/quit", ENTER); expect(g.quits()).toBe(1);
  const h = await screen(true);
  await h.type("\x03"); await h.sees("closes the room"); expect(h.quits()).toBe(0);
  await h.type("n"); await h.sees("lobby >");
  await h.type("/quit", ENTER); await h.sees("closes the room"); await h.type("y"); expect(h.quits()).toBe(1);
});
test("/code copies the whole invite", async () => {
  const s = await screen();
  await s.type("/code", ENTER); await s.sees("clipboard");
  expect(s.copied).toEqual(["npx zchat-cli join addr#" + s.secret]);
});
test("scrolling back and returning", async () => {
  const s = await screen();
  for (let i = 0; i < 60; i++) s.client.notice(`line-${i}.`);
  await s.sees("line-59."); 
  await s.type("\x1b[5~"); await s.sees("newer messages below"); expect(s.ui.lastFrame()).not.toContain("line-59.");
  await s.type("\x1b[6~"); await s.sees("line-59.");
});
test("unknown commands and codes are explained", async () => {
  const s = await screen();
  await s.type("/nope", ENTER); await s.sees("no /nope command");
  await s.type("/join x", ENTER); await s.sees("look like a channel code");
  await s.type("/who", ENTER); await s.sees("(you)");
});
