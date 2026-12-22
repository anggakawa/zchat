// Looks for leaks and slow spots. Run: npm run check:soak
import { Client, type Line } from "../../src/client.ts";
import { newIdentity, newSecret } from "../../src/crypto.ts";
import { startHost } from "../../src/host.ts";
import { layout } from "../../src/rows.ts";

const gc = (globalThis as any).gc as () => void;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const heap = async () => { for (let i = 0; i < 4; i++) { gc(); await pause(30); } return process.memoryUsage().heapUsed / 1e6; };
const handles = () => process.getActiveResourcesInfo().filter((r) => r !== "TTYWrap" && r !== "PipeWrap").length;
const owner = newIdentity(), secret = newSecret();
const host = await startHost({ name: "soak", secret, owner });
(host.room as any).now = (() => { let n = 0; return () => (n += 1000); })();
const join = async (nick: string) => { const c = new Client({ url: `http://127.0.0.1:${host.port}`, secret, nick, identity: newIdentity() }); await c.connect(); return c; };
const churn = async (n: number) => { for (let i = 0; i < n; i++) { const all = await Promise.all([1, 2, 3, 4, 5].map((k) => join("p" + k))); all.forEach((c) => c.close()); while (host.room.members.size) await pause(2); } };

await churn(10); await pause(700);
const h0 = await heap(), a0 = handles();
await churn(60); await pause(700);
const h1 = await heap(), a1 = handles();
console.log(`300 joins and leaves: heap ${h0.toFixed(1)} -> ${h1.toFixed(1)} MB, open handles ${a0} -> ${a1}`);

const a = await join("ana"), b = await join("bob");
const chat = async (n: number) => { for (let i = 0; i < n; i++) { a.send("message " + i); if (i % 200 === 199) await pause(0); } const end = Date.now() + 20_000; const last = "message " + (n - 1); while ((b.current.lines.at(-1) as any)?.text !== last && Date.now() < end) await pause(5); };
await chat(2000); const m0 = await heap(); const t = performance.now(); await chat(10_000); const ms = performance.now() - t; const m1 = await heap();
console.log(`10,000 messages: ${(ms / 10_000).toFixed(2)} ms each for two people, heap ${m0.toFixed(1)} -> ${m1.toFixed(1)} MB`);

const lines: Line[] = Array.from({ length: 1000 }, (_, i) => ({ kind: "chat", id: "l" + i, ts: Date.now(), nick: "n" + (i % 9), pub: "p", text: "some words here ".repeat(8) }));
layout(lines, 80, { nick: "", pub: "" }); const r = performance.now(); for (let i = 0; i < 20; i++) layout(lines, 80, { nick: "", pub: "" });
console.log(`layout of 1,000 messages per key press: ${((performance.now() - r) / 20).toFixed(1)} ms`);
a.close(); b.close(); await host.close(); await pause(700);
console.log(`after closing: open handles ${handles()} (${process.getActiveResourcesInfo().join(", ") || "none"})`);
