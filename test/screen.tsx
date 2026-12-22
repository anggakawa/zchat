import { afterEach } from "bun:test";
import { render } from "ink-testing-library";
import { App } from "../src/app.tsx";
import { Client } from "../src/client.ts";
import { newIdentity, newSecret } from "../src/crypto.ts";
import { startHost } from "../src/host.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const f of cleanup.splice(0).reverse()) await f(); });

export async function screen(asHost = false) {
  const me = newIdentity(), secret = newSecret();
  const host = await startHost({ name: "den", secret, owner: asHost ? me.pub : "someone" });
  const url = `http://127.0.0.1:${host.port}`;
  const client = new Client({ url, secret, nick: "ana", identity: me }), bob = new Client({ url, secret, nick: "bob", identity: newIdentity() });
  await client.connect(); await bob.connect();
  const quits: string[] = [];
  let problem: string | undefined;
  const copied: string[] = [];
  const ui = render(<App client={client} roomCode={() => "addr#" + secret} copy={(t) => copied.push(t)} onQuit={(how) => { quits.push(how); return problem; }} />);
  cleanup.push(() => host.close(), () => { client.close(); bob.close(); }, () => ui.unmount());
  const type = async (...keys: string[]) => { for (const k of keys) { ui.stdin.write(k); await Bun.sleep(25); } };
  const has = (s: string | RegExp) => typeof s === "string" ? ui.lastFrame()!.includes(s) : s.test(ui.lastFrame()!);
  const sees = async (s: string | RegExp) => { const end = Date.now() + 3000; while (!has(s)) { if (Date.now() > end) throw new Error(`never saw "${s}" in:\n${ui.lastFrame()}`); await Bun.sleep(10); } };
  await sees("Message #lobby"); await Bun.sleep(50);
  return { ui, client, bob, type, sees, quits, failWith: (p?: string) => { problem = p; }, copied, secret };
}
export const ENTER = "\r", TAB = "\t", LEFT = "\x1b[D", BACK = "\x7f";

