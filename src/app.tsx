import { Box, Text, useApp, useInput, usePaste, useWindowSize } from "ink";
import { useEffect, useReducer, useRef, useState } from "react";
import stringWidth from "string-width";
import wrapAnsi from "wrap-ansi";
import type { Client, Line } from "./client.ts";
import { commandIn, runCommand, suggest, usage } from "./commands.ts";
import { parseChannelCode } from "./crypto.ts";
import { cleanText } from "./text.ts";

type Row = { key: string; time: string; nick: string; color?: string; text: string; dim: boolean };
type Draft = { text: string; at: number };

const COLORS = ["cyan", "green", "yellow", "magenta", "blue", "red"];
const SIDEBAR = 24, WIDE = 70;
const graphemes = new Intl.Segmenter();
const split = (s: string) => [...graphemes.segment(s)].map((g) => g.segment);
const colorOf = (pub: string) => COLORS[[...pub].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7) % COLORS.length];

const wrapped = new WeakMap<Line, { width: number; rows: Row[] }>();
function rowsFor(line: Line, width: number): Row[] {
  const hit = wrapped.get(line);
  if (hit?.width === width) return hit.rows;
  const date = new Date(line.ts);
  const time = [date.getHours(), date.getMinutes()].map((n) => (Number.isNaN(n) ? "--" : String(n).padStart(2, "0"))).join(":");
  const nick = line.kind === "chat" ? line.nick : "";
  const indent = 6 + (nick ? nick.length + 1 : 0);
  const rows = wrapAnsi(line.text, Math.max(8, width - indent), { hard: true, trim: false }).split("\n").map((text, i): Row => ({
    key: line.id + i,
    time: i ? "" : time,
    nick: i ? " ".repeat(nick.length) : nick,
    color: line.kind === "chat" ? colorOf(line.pub) : undefined,
    text,
    dim: line.kind === "notice",
  }));
  wrapped.set(line, { width, rows });
  return rows;
}

/** The part of the draft that fits on one line, always including the cursor. */
function visibleDraft({ text, at }: Draft, width: number) {
  const show = (s: string) => split(s.replace(/\n/g, "⏎"));
  const before = show(text.slice(0, at)), after = show(text.slice(at));
  const cursor = after.shift() ?? " ";
  let used = stringWidth(cursor), left = "", right = "";
  while (before.length && used + stringWidth(before.at(-1)!) <= width) { const g = before.pop()!; used += stringWidth(g); left = g + left; }
  while (after.length && used + stringWidth(after[0]!) <= width) { const g = after.shift()!; used += stringWidth(g); right += g; }
  return { left, cursor, right };
}

export function App({ client, roomCode, copy, onQuit }: { client: Client; roomCode: () => string; copy(text: string): void; onQuit(): void }) {
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  const { columns, rows: height } = useWindowSize();
  const { exit } = useApp();
  // Drafts live in a ref so keys that arrive between renders are never lost. Each channel has its own,
  // so text meant for a private channel can't be sent to the lobby after pressing Tab.
  const drafts = useRef(new Map<string, Draft>());
  const [scroll, setScroll] = useState<number | null>(null);
  const confirming = useRef(false);
  const picked = useRef(0);

  const draft = () => drafts.current.get(client.active) ?? { text: "", at: 0 };
  const edit = (text: string, at: number) => { drafts.current.set(client.active, { text, at }); picked.current = 0; refresh(); };
  const insert = (raw: string) => {
    const { text, at } = draft(), add = cleanText(raw);
    edit(text.slice(0, at) + add + text.slice(at), at + add.length);
  };
  const quit = () => { onQuit(); exit(); };
  const askToQuit = () => {
    if (!client.isOwner || confirming.current) return quit();
    confirming.current = true;
    refresh();
  };

  useEffect(() => {
    const change = () => { if (client.status === "ended") exit(); else refresh(); };
    const rejected = (text: string) => { if (!draft().text) edit(text, text.length); };
    client.on("change", change).on("rejected", rejected);
    change();
    return () => { client.off("change", change).off("rejected", rejected); };
  }, [client]);

  const wide = columns >= WIDE;
  const width = wide ? columns - SIDEBAR - 1 : columns;
  const menu = confirming.current ? [] : suggest(draft().text, client.isOwner);
  const menuRows = Math.max(0, Math.min(menu.length, height - 8));
  const menuStart = Math.max(0, picked.current - menuRows + 1);
  const space = Math.max(1, height - 5 - menuRows);
  const all = client.current.lines.flatMap((l) => rowsFor(l, width));
  const end = scroll === null ? all.length : Math.min(all.length, Math.max(space, scroll));
  const page = (by: number) => {
    const next = Math.max(Math.min(space, all.length), end + by);
    setScroll(next >= all.length ? null : next);
  };
  const switchTo = (step: number) => {
    const ids = [...client.channels.keys()];
    client.select(ids[(ids.indexOf(client.active) + step + ids.length) % ids.length]!);
    setScroll(null);
  };
  const complete = () => {
    const c = suggest(draft().text, client.isOwner)[picked.current];
    if (!c) return false;
    const text = `/${c.name}${c.arg ? " " : ""}`;
    edit(text, text.length);
    return !!c.arg;
  };
  const submit = async () => {
    if (complete()) return;
    let { text } = draft();
    if (!text.trim()) return;
    if (parseChannelCode(text)) text = `/join ${text.trim()}`;
    setScroll(null);
    if (text.startsWith("/") && !text.startsWith("//")) {
      edit("", 0);
      if ((await runCommand(client, text, roomCode(), copy)) === "quit") askToQuit();
      return;
    }
    const problem = client.send(text.startsWith("//") ? text.slice(1) : text);
    if (problem) client.notice(problem); else edit("", 0);
  };

  usePaste((text) => { if (!confirming.current) insert(text); });
  useInput((input, key) => {
    if (key.ctrl && input === "c") return askToQuit();
    if (confirming.current) {
      if (input.toLowerCase() === "y") return quit();
      confirming.current = false;
      return refresh();
    }
    const { text, at } = draft();
    const back = split(text.slice(0, at)).at(-1)?.length ?? 0, ahead = split(text.slice(at))[0]?.length ?? 0;
    if (key.return) return void submit();
    const options = suggest(text, client.isOwner);
    if (options.length) {
      if (key.tab) return void complete();
      if (key.escape) return edit("", 0);
      if (key.upArrow || key.downArrow) { picked.current = (picked.current + (key.upArrow ? -1 : 1) + options.length) % options.length; return refresh(); }
    }
    if (key.tab) return switchTo(key.shift ? -1 : 1);
    if (key.pageUp) return page(-(space - 1));
    if (key.pageDown) return page(space - 1);
    if (key.leftArrow) return edit(text, at - back);
    if (key.rightArrow) return edit(text, at + ahead);
    if (key.home || (key.ctrl && input === "a")) return edit(text, 0);
    if (key.end || (key.ctrl && input === "e")) return edit(text, text.length);
    if (key.backspace) return edit(text.slice(0, at - back) + text.slice(at), at - back);
    if (key.delete) return edit(text.slice(0, at) + text.slice(at + ahead), at);
    if (key.ctrl && input === "u") return edit(text.slice(at), 0);
    if (key.ctrl && input === "w") { const kept = text.slice(0, at).replace(/\S+\s*$/, ""); return edit(kept + text.slice(at), kept.length); }
    if (key.ctrl || key.meta || key.escape || key.upArrow || key.downArrow) return;
    // Quick typing or a slow connection can deliver text and Enter in one piece.
    const enter = /[\r\n]$/.test(input);
    if (input) insert(enter ? input.slice(0, -1) : input);
    if (enter) void submit();
  });

  const { name, secret } = client.current;
  const elsewhere = [...client.channels.values()].reduce((n, c) => n + c.unread, 0);
  const status = client.status === "reconnecting" ? "reconnecting..." : `${client.people.length} online`;
  const prompt = `${name}${secret ? " (private)" : ""} > `;
  const typing = commandIn(draft().text);
  const hint = menu.length ? `${picked.current + 1} of ${menu.length}   Up/Down to choose, Enter to pick, Esc to cancel`
    : typing ? `${usage(typing)}: ${typing.help}`
    : client.people.length < 2 ? "You're the only one here. Type /invite to get the code to send people."
    : `/ for commands${client.channels.size > 1 ? "   Tab to switch channel" : ""}${all.length > space ? "   Page Up to scroll back" : ""}`;
  const shown = visibleDraft(draft(), Math.max(4, columns - prompt.length - 1));

  return (
    <Box flexDirection="column" width={columns} height={height}>
      <Box justifyContent="space-between" height={1}>
        <Text bold wrap="truncate">{client.room} / {secret ? "" : "#"}{name}{secret ? " (private)" : ""}</Text>
        <Text color={client.status === "reconnecting" ? "yellow" : undefined} dimColor={client.status === "online"} wrap="truncate">{!wide && elsewhere ? `${elsewhere} unread (Tab)  ` : ""}{status}</Text>
      </Box>
      <Text dimColor>{"─".repeat(columns)}</Text>
      <Box height={space}>
        {wide && <Sidebar client={client} height={space} />}
        <Box flexDirection="column" justifyContent="flex-end" width={width} height={space}>
          {all.slice(Math.max(0, end - space), end).map((r) => (
            <Text key={r.key} wrap="truncate">
              <Text dimColor>{r.time.padEnd(6)}</Text>
              {r.nick && <Text color={r.color} bold>{r.nick} </Text>}
              <Text dimColor={r.dim}>{r.text || " "}</Text>
            </Text>
          ))}
        </Box>
      </Box>
      <Text dimColor>{end < all.length ? "─ newer messages below (Page Down) ".padEnd(columns, "─").slice(0, columns) : "─".repeat(columns)}</Text>
      {menu.slice(menuStart, menuStart + menuRows).map((c, i) => (
        <Text key={c.name} wrap="truncate" inverse={menuStart + i === picked.current}> {usage(c).padEnd(16)} {c.help} </Text>
      ))}
      {confirming.current
        ? <Text color="yellow" wrap="truncate">Quit? This closes the room for everyone. y/n</Text>
        : <Text wrap="truncate"><Text color={secret ? "magenta" : "cyan"}>{prompt}</Text>{shown.left}<Text inverse>{shown.cursor}</Text>{shown.right}</Text>}
      <Text dimColor wrap="truncate">{confirming.current ? " " : hint}</Text>
    </Box>
  );
}

function Sidebar({ client, height }: { client: Client; height: number }) {
  const channels = [...client.channels.values()];
  const room = Math.max(0, height - Math.min(channels.length, height) - 2);
  const people = client.people.length > room ? client.people.slice(0, Math.max(0, room - 1)) : client.people;
  return (
    <Box flexDirection="column" width={SIDEBAR} marginRight={1} height={height} overflow="hidden">
      {channels.map((c) => (
        <Text key={c.id} wrap="truncate" inverse={c.id === client.active} bold={c.unread > 0}>
          {c.secret ? "* " : "# "}{c.name}{c.unread ? ` (${c.unread})` : ""}
        </Text>
      ))}
      {room > 0 && <Text dimColor>{"\n"}People</Text>}
      {people.map((p) => <Text key={p.nick} wrap="truncate" color={colorOf(p.pub)}>  {p.nick}{p.pub === client.owner ? " (host)" : ""}</Text>)}
      {people.length < client.people.length && room > 0 && <Text dimColor>  +{client.people.length - people.length} more</Text>}
    </Box>
  );
}
