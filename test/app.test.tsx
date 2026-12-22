import { expect, test } from "bun:test";
import { BACK, ENTER, LEFT, screen, TAB } from "./screen.tsx";

test("type, edit and send; incoming messages appear", async () => {
  const s = await screen();
  await s.type("helo", LEFT, "l", ENTER); await s.sees("▎ hello");
  await s.type("👩‍💻x", BACK, BACK, "ok", ENTER); await s.sees("▎ ok");
  s.bob.send("hi \x1b[2Jana"); await s.sees("▎ hi ana");
});
test("Enter still sends when it arrives together with the text", async () => {
  const s = await screen();
  await s.type("all at once\r"); await s.sees("▎ all at once");
});
test("private channel, separate drafts, and unread counts", async () => {
  const s = await screen();
  await s.type("/private plans", ENTER); await s.sees("Message plans"); await s.sees("plans#");
  expect(s.copied[0]).toMatch(/^\/join plans#[\w-]{22}$/);
  await s.sees("only people with the code can read this"); await s.type("for plans only", TAB); await s.sees("Everyone in the room can read this");
  expect(s.frame()).not.toContain("for plans only");
  s.bob.send("psst"); await s.sees("▎ psst");
  await s.type(TAB); await s.sees("for plans only");
  s.bob.send("again"); await s.sees(/# lobby +1/);
});
test("a guest quits at once; a host chooses whether to save", async () => {
  const DOWN = "\x1b[B", CTRL_C = "\x03";
  const g = await screen(); await g.type("/quit", ENTER); expect(g.quits).toEqual(["close"]);
  const h = await screen(true);
  await h.type(CTRL_C); await h.sees("Save and close"); await h.type("y", "n"); expect(h.quits).toEqual([]);
  await h.type(DOWN, DOWN, ENTER); await h.sees("Everyone in the room can read this"); expect(h.quits).toEqual([]);
  h.failWith("Couldn't save"); await h.type("/quit", ENTER); await h.sees("Close and delete"); await h.type(ENTER); await h.sees("Couldn't save");
  h.failWith(); await h.type("/quit", ENTER); await h.sees("Close and delete"); await h.type(DOWN, ENTER);
  expect(h.quits).toEqual(["save", "delete"]);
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
  await s.type("\x1b[5~"); await s.sees("Newer messages below"); expect(s.frame()).not.toContain("line-59.");
  await s.type("\x1b[6~"); await s.sees("line-59.");
});
test("two quick Page Ups scroll two pages", async () => {
  const s = await screen();
  for (let i = 0; i < 300; i++) s.client.notice(`line-${i}.`);
  await s.sees("line-299.");
  await s.type("\x1b[5~\x1b[5~"); await s.sees("Newer messages below");
  await s.type("\x1b[6~"); await Bun.sleep(100); expect(s.frame()).toContain("Newer messages below");
  await s.type("\x1b[6~"); await s.sees("line-299.");
});
test("unknown commands and codes are explained", async () => {
  const s = await screen();
  await s.type("/nope", ENTER); await s.sees("no /nope command");
  await s.type("/join x", ENTER); await s.sees("look like a channel code");
  await s.type("/who", ENTER); await s.sees("(you)");
});
