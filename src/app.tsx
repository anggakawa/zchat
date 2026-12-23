import { Box, Text, useApp, useInput, usePaste, useWindowSize } from "ink";
import { useEffect, useMemo, useReducer, useRef, type ReactNode } from "react";
import stringWidth from "string-width";
import type { ChatLine, Client } from "./client.ts";
import { commandIn, runCommand, suggest, suggestNick, usage } from "./commands.ts";
import { parseChannelCode } from "./crypto.ts";
import { layout, type Row } from "./rows.ts";
import { cleanText, MAX_TEXT } from "./text.ts";
import { fit, LOBBY_COLOR, LOGO, ON_COLOR, pad, personColor, PRIVATE_COLOR, split, WARN_COLOR } from "./theme.ts";

/** How someone leaves. "close" ends the room but leaves any earlier save alone. */
export type Leaving = "save" | "delete" | "close";
const CLOSING: { how: Leaving | null; label: string; help: string }[] = [
  { how: "save", label: "Save and close", help: "Keep the messages on this computer to continue later" },
  { how: "delete", label: "Close and delete", help: "Nothing is kept, including any earlier save" },
  { how: null, label: "Stay", help: "" },
];

type Draft = { text: string; at: number };

const MAX_DRAFT = MAX_TEXT * 2;
const SIDEBAR = 26, WIDE = 74, TALL = 15;
/** Mentions closer together than this ring once, so nobody can make a terminal beep non-stop. */
const BELL_MS = 3000;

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

export function App({ client, roomCode, copy, bell, setTitle, onQuit }: { client: Client; roomCode: () => string; copy(text: string): void; bell(): void; setTitle(title: string): void; onQuit(how: Leaving): string | void }) {
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  const { columns, rows: height } = useWindowSize();
  const { exit } = useApp();
  // Drafts live in a ref so keys that arrive between renders are never lost. Each channel has its own,
  // so text meant for a private channel can't be sent to the lobby after pressing Tab.
  const drafts = useRef(new Map<string, Draft>());
  // Also refs: a key can arrive before the handler from the latest draw is in place, and must not use old positions.
  const scroll = useRef<number | null>(null);
  const view = useRef({ end: 0, total: 0, space: 1 });
  const setScroll = (to: number | null) => { scroll.current = to; refresh(); };
  const confirming = useRef(false);
  const picked = useRef(0);
  // Messages in the open channel since the last key press. The person may be looking at another window.
  const missed = useRef(0);
  const rang = useRef(0);

  const draft = () => drafts.current.get(client.active) ?? { text: "", at: 0 };
  const edit = (text: string, at: number) => { drafts.current.set(client.active, { text, at }); picked.current = 0; refresh(); };
  const insert = (raw: string) => {
    const { text, at } = draft(), room = MAX_DRAFT - text.length;
    let add = cleanText(raw);
    if (add.length > room) {
      add = add.slice(0, Math.max(0, room));
      client.notice(`That was too long, so only the first part was pasted. Messages can have up to ${MAX_TEXT} characters.`, client.current, "warn");
    }
    edit(text.slice(0, at) + add + text.slice(at), at + add.length);
  };
  const quit = (how: Leaving) => {
    confirming.current = false;
    const problem = onQuit(how);
    if (problem) client.notice(problem, client.current, "warn"); else exit();
  };
  const askToQuit = () => {
    if (!client.isOwner || confirming.current) return quit("close");
    confirming.current = true;
    picked.current = 0;
    refresh();
  };

  useEffect(() => {
    // Many updates can arrive at once, for example a room's history. Draw once for all of them.
    let queued: NodeJS.Immediate | undefined;
    const change = () => {
      if (client.status === "ended") return exit();
      queued ??= setImmediate(() => {
        queued = undefined;
        for (const id of drafts.current.keys()) if (!client.channels.has(id)) drafts.current.delete(id);
        refresh();
      });
    };
    const rejected = (text: string) => { if (!draft().text) edit(text, text.length); };
    const message = (line: ChatLine, channel: { id: string }) => {
      if (channel.id === client.active) missed.current++;
      if (!client.namesMe(line) || Date.now() - rang.current < BELL_MS) return;
      rang.current = Date.now();
      bell();
    };
    client.on("change", change).on("rejected", rejected).on("message", message);
    change();
    return () => { clearImmediate(queued); client.off("change", change).off("rejected", rejected).off("message", message); };
  }, [client]);

  // Short windows drop the outer decoration and narrow ones drop the sidebar, so messages keep the space.
  const tall = height >= TALL;
  const wide = tall && columns >= WIDE;
  const pane = wide ? columns - SIDEBAR : columns;
  const menu = confirming.current ? CLOSING.map((c) => ({ title: c.label, help: c.help }))
    : suggest(draft().text, client.isOwner).map((c) => ({ title: usage(c), help: c.help }));
  const chrome = tall ? 7 : 4;
  const menuRows = Math.max(0, Math.min(menu.length, height - chrome - 3));
  const menuStart = Math.max(0, picked.current - menuRows + 1);
  const space = Math.max(1, height - chrome - menuRows);
  const all = useMemo(
    () => layout(client.current.lines, pane - 4, { nick: client.opts.nick, pub: client.opts.identity.pub }),
    [client.active, client.current.rev, pane],
  );
  const end = scroll.current === null ? all.length : Math.min(all.length, Math.max(space, scroll.current));
  view.current = { end, total: all.length, space };
  const page = (direction: 1 | -1) => {
    const v = view.current;
    v.end = Math.min(v.total, Math.max(Math.min(v.space, v.total), v.end + direction * Math.max(1, v.space - 1)));
    setScroll(v.end >= v.total ? null : v.end);
  };
  const nickToFinish = () => { const { text, at } = draft(); return suggestNick(text.slice(0, at), client.people.filter((p) => !client.isMe(p)).map((p) => p.nick)); };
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
    if (problem) client.notice(problem, client.current, "warn"); else edit("", 0);
  };

  const noticed = () => { if (missed.current) { missed.current = 0; refresh(); } };
  usePaste((text) => { noticed(); if (!confirming.current) insert(text); });
  useInput((input, key) => {
    noticed();
    if (key.ctrl && input === "c") return askToQuit();
    if (confirming.current) {
      if (key.upArrow || key.downArrow || key.tab) { picked.current = (picked.current + (key.upArrow ? -1 : 1) + CLOSING.length) % CLOSING.length; return refresh(); }
      const how = key.return ? CLOSING[picked.current]!.how : null;
      if (how) return quit(how);
      if (key.return || key.escape) { confirming.current = false; picked.current = 0; refresh(); }
      return;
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
    const person = key.tab && !key.shift && nickToFinish();
    if (person) { const start = text.slice(0, at - person.typed) + person.nick + " "; return edit(start + text.slice(at), start.length); }
    if (key.tab) return switchTo(key.shift ? -1 : 1);
    if (key.pageUp) return page(-1);
    if (key.pageDown) return page(1);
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
  const offline = client.status === "reconnecting";
  const accent = offline || confirming.current ? WARN_COLOR : secret ? PRIVATE_COLOR : LOBBY_COLOR;
  const elsewhere = [...client.channels.values()].reduce((n, c) => n + c.unread, 0);
  const news = elsewhere + missed.current;
  const title = `${news ? `(${news}) ` : ""}${client.room} - zchat`;
  useEffect(() => { setTitle(title); }, [title]);
  const { text } = draft();
  const typing = commandIn(text), person = nickToFinish();
  const hint = menu.length ? `${picked.current + 1} of ${menu.length}   Up/Down choose   Enter pick   Esc cancel`
    : person ? `Tab completes @${person.nick}`
    : typing ? `${usage(typing)}: ${typing.help}`
    : !tall && end < all.length ? "Newer messages below. Page Down to see them."
    : client.people.length < 2 ? "You're the only one here. Type /invite to get the code to send people."
    : `/ commands${client.channels.size > 1 ? "   Tab next channel" : ""}${all.length > space ? "   Page Up older messages" : ""}`;
  const whoReads = confirming.current ? "Close the room for everyone?"
    : offline ? "Connection lost. Reconnecting..."
    : secret ? "◆ Private: only people with the code can read this"
    : "Everyone in the room can read this";
  const label = secret ? `◆ ${name}` : `# ${name}`;
  const shown = visibleDraft(draft(), Math.max(4, columns - 7));
  const visible = all.slice(Math.max(0, end - space), end);
  const quiet = !client.current.lines.some((l) => l.kind === "chat") && space - visible.length >= 7;

  return (
    <Box flexDirection="column" width={columns} height={height}>
      {tall && (
        <Box justifyContent="space-between" paddingX={1} height={1}>
          <Text bold wrap="truncate">{client.room}</Text>
          <Text wrap="truncate">
            {!wide && elsewhere > 0 && <Text color={accent} bold>{elsewhere} unread   </Text>}
            <Text color={offline ? WARN_COLOR : "#3FA34D"}>● </Text>{offline ? "offline" : `${client.people.length} here`}
          </Text>
        </Box>
      )}
      <Box height={space + (tall ? 2 : 1)}>
        {wide && <Sidebar client={client} space={space} accent={accent} />}
        <Box flexDirection="column" width={pane}>
          <Edge width={pane} color={accent} title={label} bold end={tall ? "" : `${elsewhere ? `${elsewhere} unread, ` : ""}${client.people.length} here`} />
          <Sides height={space} color={accent}>
            {quiet && <Welcome name={name} isPrivate={!!secret} />}
            {visible.map((r) => <MessageRow key={r.key} row={r} accent={accent} />)}
          </Sides>
          {tall && <Edge width={pane} color={accent} bottom title={end < all.length ? "Newer messages below, Page Down" : ""} />}
        </Box>
      </Box>
      <Edge width={columns} color={accent} title={whoReads} end={text.length > MAX_TEXT - 500 ? `${text.length} of ${MAX_TEXT}` : ""} />
      <Sides height={menuRows + 1} color={accent}>
        {menu.slice(menuStart, menuStart + menuRows).map((c, i) => {
          const on = menuStart + i === picked.current;
          return (
            <Text key={c.title} wrap="truncate" backgroundColor={on ? accent : undefined} color={on ? ON_COLOR : undefined}>
              <Text bold> {c.title.padEnd(18)}</Text>{pad(fit(` ${c.help}`, columns - 23), columns - 23)}
            </Text>
          );
        })}
        {confirming.current
          ? <Text dimColor wrap="truncate">Up/Down choose   Enter pick   Esc stay</Text>
          : (
            <Text wrap="truncate">
              <Text color={accent} bold>{"> "}</Text>{shown.left}<Text inverse>{shown.cursor}</Text>{shown.right}
              {!text && <Text dimColor>Message {secret ? name : `#${name}`}</Text>}
            </Text>
          )}
      </Sides>
      {tall && <Edge width={columns} color={accent} bottom />}
      <Text dimColor wrap="truncate">{"  "}{confirming.current ? "" : hint}</Text>
    </Box>
  );
}

/** A panel's top or bottom edge, with an optional title set into the line. */
function Edge({ width, color, title = "", end = "", bottom = false, bold = false, join = false }: { width: number; color: string; title?: string; end?: string; bottom?: boolean; bold?: boolean; join?: boolean }) {
  const [left, right] = join ? ["├", "┤"] : bottom ? ["╰", "╯"] : ["╭", "╮"];
  const tail = end ? ` ${end} ─` : "";
  const head = title ? ` ${fit(title, width - 6 - stringWidth(tail))} ` : "";
  return (
    <Text wrap="truncate" color={color}>
      {left}─<Text bold={bold}>{head}</Text>{"─".repeat(Math.max(0, width - 3 - stringWidth(head) - stringWidth(tail)))}{tail}{right}
    </Text>
  );
}
function Sides({ height, color, children }: { height: number; color: string; children: ReactNode }) {
  return (
    <Box flexDirection="column" justifyContent="flex-end" height={height} paddingX={1} overflow="hidden" borderStyle="round" borderTop={false} borderBottom={false} borderColor={color}>
      {children}
    </Box>
  );
}

function MessageRow({ row, accent }: { row: Row; accent: string }) {
  const { kind, text, color, time, you, mention } = row;
  if (kind === "gap") return <Text> </Text>;
  if (kind === "name") return <Text wrap="truncate"><Text color={color} bold>{text}</Text><Text dimColor>{you ? " (you)" : ""}  {time}</Text></Text>;
  if (kind === "day") return <Text dimColor wrap="truncate">── {text} ──</Text>;
  if (kind === "text") return <Text wrap="truncate"><Text color={color}>{mention ? "█ " : "▎ "}</Text><Text bold={mention}>{text}</Text></Text>;
  return (
    <Text wrap="truncate">
      <Text dimColor>{pad(time ?? "", 6)}</Text>
      <Text color={kind === "warn" ? WARN_COLOR : kind === "code" ? accent : undefined} bold={kind === "code"} dimColor={kind === "notice"}>{text}</Text>
    </Text>
  );
}

export function Logo() {
  return <Box flexDirection="column">{LOGO.map((l) => <Text key={l}><Text color={LOBBY_COLOR}>{l.slice(0, 7)}</Text><Text color={PRIVATE_COLOR}>{l.slice(7)}</Text></Text>)}</Box>;
}
function Welcome({ name, isPrivate }: { name: string; isPrivate: boolean }) {
  return (
    <Box flexGrow={1} flexDirection="column" alignItems="center" justifyContent="center">
      <Logo />
      <Text> </Text>
      <Text wrap="truncate">{isPrivate ? `Welcome to ${name}. Even the host needs the code to read it.` : "Say hello, or type /invite to bring people in."}</Text>
      <Text dimColor wrap="truncate">{isPrivate ? "Type /invite to see the code again." : "Want to talk privately? Type /private and a name."}</Text>
    </Box>
  );
}

function Sidebar({ client, space, accent }: { client: Client; space: number; accent: string }) {
  const channels = [...client.channels.values()];
  const inner = SIDEBAR - 4;
  const most = Math.max(1, Math.min(channels.length, Math.floor(space / 2)));
  const from = Math.max(0, Math.min(channels.findIndex((c) => c.id === client.active), channels.length - most));
  const room = Math.max(0, space - most - 1);
  const people = client.people.length > room ? client.people.slice(0, Math.max(0, room - 1)) : client.people;
  return (
    <Box flexDirection="column" width={SIDEBAR}>
      <Edge width={SIDEBAR} color={accent} title="Channels" />
      <Sides height={most} color={accent}>
        {channels.slice(from, from + most).map((c) => {
          const on = c.id === client.active, count = c.unread ? `${c.mentions ? "@" : ""}${c.unread}` : "";
          return (
            <Text key={c.id} wrap="truncate" bold={on || c.unread > 0} backgroundColor={on ? accent : undefined} color={on ? ON_COLOR : undefined}>
              {pad(fit(`${c.secret ? "◆" : "#"} ${c.name}`, inner - count.length - 1), inner - count.length)}<Text color={on ? ON_COLOR : c.secret ? PRIVATE_COLOR : LOBBY_COLOR}>{count}</Text>
            </Text>
          );
        })}
      </Sides>
      <Edge width={SIDEBAR} color={accent} title="People" join />
      <Box flexDirection="column" height={room} paddingX={1} overflow="hidden" borderStyle="round" borderTop={false} borderBottom={false} borderColor={accent}>
        {people.map((p) => {
          const role = [client.isMe(p) && "you", p.pub === client.owner && "host"].filter(Boolean).join(", ");
          return <Text key={p.nick} wrap="truncate"><Text color={personColor(p.nick, p.pub)}>● </Text>{fit(p.nick, inner - 3 - role.length)}<Text dimColor> {role}</Text></Text>;
        })}
        {people.length < client.people.length && room > 0 && <Text dimColor>and {client.people.length - people.length} more</Text>}
      </Box>
      <Edge width={SIDEBAR} color={accent} bottom />
    </Box>
  );
}
