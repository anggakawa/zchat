import { afterEach } from "bun:test";
import { stripVTControlCharacters } from "node:util";
import { render } from "ink-testing-library";
import { App } from "../src/app.tsx";
import { Client } from "../src/client.ts";
import { newIdentity, newSecret } from "../src/crypto.ts";
import { startHost } from "../src/host.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const f of cleanup.splice(0).reverse()) await f(); });

export async function screen(asHost = false) {
  const me = newIdentity(), secret = newSecret();
  const host = await startHost({ name: "den", secret, owner: asHost ? me : newIdentity() });
  const url = `http://127.0.0.1:${host.port}`;
  const client = new Client({ url, secret, nick: "ana", identity: me }), bob = new Client({ url, secret, nick: "bob", identity: newIdentity() });
  await client.connect(); await bob.connect();
  const quits: string[] = [];
  let problem: string | undefined;
  const copied: string[] = [], titles: string[] = [];
  let bells = 0;
  const ui = render(<App client={client} roomCode={() => "addr#" + secret} copy={(t) => copied.push(t)} bell={() => { bells++; }} setTitle={(t) => titles.push(t)} onQuit={(how) => { quits.push(how); return problem; }} />);
  // The test screen has no height of its own, and would borrow the real terminal's.
  Object.assign(ui.stdout, { rows: 24 }).emit("resize");
  cleanup.push(() => host.close(), () => { client.close(); bob.close(); }, () => ui.unmount());
  const type = async (...keys: string[]) => { for (const k of keys) { ui.stdin.write(k); await Bun.sleep(25); } };
  // Real terminals get colour codes. Compare only what a person would read.
  const frame = () => stripVTControlCharacters(ui.lastFrame() ?? "");
  const has = (s: string | RegExp) => typeof s === "string" ? frame().includes(s) : s.test(frame());
  const sees = async (s: string | RegExp) => { const end = Date.now() + 3000; while (!has(s)) { if (Date.now() > end) throw new Error(`never saw "${s}" in:\n${frame()}`); await Bun.sleep(10); } };
  await sees("Message #lobby"); await Bun.sleep(50);
  return { ui, frame, client, bob, type, sees, quits, failWith: (p?: string) => { problem = p; }, copied, secret, bells: () => bells, title: () => titles.at(-1) };
}
export const ENTER = "\r", TAB = "\t", LEFT = "\x1b[D", BACK = "\x7f";

