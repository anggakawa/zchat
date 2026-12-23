import { expect, test } from "bun:test";
import { mentions } from "../src/text.ts";
import { ENTER, screen, TAB } from "./screen.tsx";

test("a mention is the whole nickname after @, in any case", () => {
  for (const yes of ["@ana", "hi @Ana!", "(@ana)", "a\n@ana: look"]) expect(mentions(yes, "ana")).toBe(true);
  for (const no of ["ana", "@anabel", "@ana-2", "me@ana", "@bob"]) expect(mentions(no, "ana")).toBe(false);
});
test("a mention rings and stands out; an ordinary message does neither", async () => {
  const s = await screen();
  s.bob.send("morning all"); await s.sees("▎ morning all"); expect(s.bells()).toBe(0);
  s.bob.send("hey @ana"); await s.sees("█ hey @ana"); expect(s.bells()).toBe(1);
});
test("a burst of mentions rings once", async () => {
  const s = await screen();
  for (let i = 0; i < 4; i++) s.bob.send(`@ana ${i}`);
  await s.sees("@ana 3"); expect(s.bells()).toBe(1);
});
test("mentioning yourself does nothing", async () => {
  const s = await screen();
  await s.type("i am @ana", ENTER); await s.sees("▎ i am @ana"); expect(s.bells()).toBe(0);
});
test("the title counts new messages until a key is pressed", async () => {
  const s = await screen();
  expect(s.title()).toBe("den - zchat");
  s.bob.send("one"); s.bob.send("two"); await s.sees("▎ two"); await Bun.sleep(50);
  expect(s.title()).toBe("(2) den - zchat");
  await s.type("x"); await Bun.sleep(50); expect(s.title()).toBe("den - zchat");
});
test("a mention in another channel is marked in the sidebar until you look", async () => {
  const s = await screen();
  await s.type("/private plans", ENTER); await s.sees("Message plans");
  s.bob.send("@ana here"); await s.sees(/# lobby +@1/); await Bun.sleep(50); expect(s.title()).toBe("(1) den - zchat");
  await s.type(TAB); await s.sees("█ @ana here"); expect(s.frame()).not.toMatch(/# lobby +@1/);
});
test("Tab finishes a nickname after @, and otherwise switches channel", async () => {
  const s = await screen();
  await s.type("hi @b"); await s.sees("Tab completes @bob");
  await s.type(TAB, "yo"); await s.sees("> hi @bob yo");
});
test("old messages don't ring when you arrive", async () => {
  const s = await screen();
  const code = await s.bob.createChannel("plans");
  s.bob.send("@ana earlier"); await Bun.sleep(100);
  await s.type(`/join ${code}`, ENTER); await s.sees("█ @ana earlier"); expect(s.bells()).toBe(0);
});
