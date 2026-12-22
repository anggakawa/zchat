import { expect, test } from "bun:test";
import { ENTER, screen, TAB } from "./screen.tsx";

test("typing / lists commands; arrows and Enter pick one", async () => {
  const s = await screen();
  await s.sees("/ for commands");
  await s.type("/"); await s.sees("/private <name>"); await s.sees("/quit");
  await s.type("p"); expect(s.ui.lastFrame()).not.toContain("/quit");
  await s.type(ENTER); await s.sees("> /private"); await s.sees("/private <name>: Make a private channel");
  await s.type("plans", ENTER); await s.sees("plans (private) >");
  await s.type("/", "\x1b[B", "\x1b[B", ENTER); await s.sees("/join <code>: Join");
});
test("Tab completes a command, Escape clears it", async () => {
  const s = await screen();
  await s.type("/wh", TAB); await s.sees("> /who");
  await s.type("\x1b"); await Bun.sleep(150); expect(s.ui.lastFrame()).not.toContain("/who");
});
test("pasting a bare channel code joins it instead of posting it", async () => {
  const s = await screen();
  const code = await s.bob.createChannel("plans");
  await s.type(code, ENTER); await s.sees("plans (private) >");
  expect(s.bob.channels.get("lobby")!.lines.some((l) => l.text.includes(code))).toBe(false);
});
test("two people sharing one key: only one is marked as you", async () => {
  const s = await screen();
  s.client.people = [{ nick: "ana", pub: s.client.opts.identity.pub }, { nick: "twin", pub: s.client.opts.identity.pub }];
  await s.type("/who", ENTER); await s.sees("twin");
  expect(s.ui.lastFrame()!.match(/\(you\)/g)!.length).toBe(1);
});
