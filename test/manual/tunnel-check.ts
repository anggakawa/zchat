// Chats through a real Cloudflare tunnel. Run: npm run check:tunnel
import { Client } from "../../src/client.ts";
import { formatRoomCode, newIdentity, newSecret, parseRoomCode, tunnelAddress } from "../../src/crypto.ts";
import { startHost } from "../../src/host.ts";
import { findCloudflared, installCloudflared, openTunnel } from "../../src/tunnel.ts";

const t0 = Date.now(), log = (s: string) => console.log(`${((Date.now() - t0) / 1000).toFixed(1)}s ${s}`);
const until = async (f: () => unknown) => { const end = Date.now() + 15_000; while (!f()) { if (Date.now() > end) throw new Error("timed out: " + f); await new Promise((r) => setTimeout(r, 20)); } };
setTimeout(() => { log("FAILED: took too long"); process.exit(1); }, 150_000).unref();

const bin = findCloudflared() ?? (await installCloudflared(() => {}));
log("cloudflared ready");
const secret = newSecret(), owner = newIdentity();
const host = await startHost({ name: "check", secret, owner: owner.pub });
let code = "";
const tunnel = await openTunnel(bin, host.port, { address: (u) => { code = formatRoomCode(tunnelAddress(u), secret); }, lost() {} });
log("tunnel answers");
const join = async (nick: string, c = code) => { const p = new Client({ ...parseRoomCode(c)!, nick, identity: newIdentity() }); await p.connect(); return p; };
const texts = (c: Client) => c.current.lines.flatMap((l) => (l.kind === "chat" ? [l.text] : []));
const ana = await join("ana"), bob = await join("bob");
log("two people joined through the tunnel");
await bob.joinChannel(await ana.createChannel("plans"));
const sent = Date.now();
ana.send("private hello"); await until(() => texts(bob).includes("private hello"));
log(`private message arrived in ${Date.now() - sent} ms`);
await join("eve", code.replace(/#.*/, "#" + newSecret())).then(() => { throw new Error("wrong code was accepted"); }, (e) => log("wrong code: " + e.message));
await host.close(); await until(() => bob.status === "ended");
log("after host quits: " + bob.endReason);
ana.close(); tunnel.stop();
log("PASSED");
process.exit(0);
