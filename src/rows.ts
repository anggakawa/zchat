import wrapAnsi from "wrap-ansi";
import type { Line } from "./client.ts";
import { mentions } from "./text.ts";
import { personColor } from "./theme.ts";

export type Row = { key: string; kind: "gap" | "name" | "text" | "notice" | "code" | "warn" | "day"; text: string; color?: string; time?: string; you?: boolean; /** Part of a message that mentions you. */ mention?: boolean };

const SAME_GROUP_MS = 5 * 60_000;
const cache = new WeakMap<Line, { tag: string; rows: Row[] }>();

function clock(ts: number) {
  const d = new Date(ts);
  return Number.isNaN(d.getTime()) ? "--:--" : `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** A cheap number per calendar day. Formatting a date for every message made typing slow in long chats. */
const dayOf = (ts: number) => { const d = new Date(ts); return d.getFullYear() * 400 + d.getMonth() * 32 + d.getDate() || 0; };
const day = (ts: number) => { const d = new Date(ts); return Number.isNaN(d.getTime()) ? "Unknown date" : d.toLocaleDateString("en", { weekday: "short", day: "numeric", month: "short" }); };

/** Turns messages into screen rows. Messages one person sends in a row share a single name line. */
export function layout(lines: Line[], width: number, me: { nick: string; pub: string }): Row[] {
  const today = dayOf(Date.now());
  let before = today;
  return lines.flatMap((line, i) => {
    const prev = lines[i - 1];
    const joined = !!prev && (line.kind === "chat"
      ? prev.kind === "chat" && prev.pub === line.pub && prev.nick === line.nick && Math.abs(line.ts - prev.ts) < SAME_GROUP_MS
      : prev.kind === "notice" && !line.text.includes("\n") && !prev.text.includes("\n"));
    // Saved rooms can hold older messages, so mark where the day changes.
    const own = dayOf(line.ts), newDay = line.kind === "chat" && own !== before;
    before = own;
    const tag = `${width} ${joined} ${!prev} ${newDay}`;
    const hit = cache.get(line);
    if (hit?.tag === tag) return hit.rows;
    const rows: Row[] = [];
    if (newDay) rows.push({ key: line.id + "day", kind: "day", text: day(line.ts) });
    if (prev && !joined && !newDay) rows.push({ key: line.id + "gap", kind: "gap", text: "" });
    // Keeps indentation people typed, but drops the space left over where a long line was broken.
    const wrap = (s: string, w: number) => s.split("\n").flatMap((part) =>
      wrapAnsi(part, Math.max(8, w), { hard: true, trim: false }).split("\n").map((row, n) => (n ? row.replace(/^ /, "") : row)));
    if (line.kind === "chat") {
      const color = personColor(line.nick, line.pub), you = line.nick === me.nick && line.pub === me.pub;
      const mention = !you && mentions(line.text, me.nick);
      if (!joined || newDay) rows.push({ key: line.id + "name", kind: "name", text: line.nick, color, time: clock(line.ts), you });
      wrap(line.text, width - 2).forEach((text, n) => rows.push({ key: line.id + n, kind: "text", text, color, mention }));
    } else {
      let n = 0;
      for (const part of line.text.split("\n")) {
        const kind = line.tone === "warn" ? "warn" : /#[\w-]{22}$/.test(part) ? "code" : "notice";
        for (const text of wrap(part, width - 6)) rows.push({ key: line.id + n, kind, text, time: n++ ? undefined : clock(line.ts) });
      }
    }
    cache.set(line, { tag, rows });
    return rows;
  });
}
