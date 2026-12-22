import stringWidth from "string-width";

// Mid tones, so they stay readable on both dark and light terminals.
export const LOBBY_COLOR = "#1FA89A", PRIVATE_COLOR = "#9A6BFF", WARN_COLOR = "#E08A1E";
export const ON_COLOR = "#000000";
// Teal, violet and amber are left out because they already mean lobby, private and warning.
const PEOPLE = ["#E5534B", "#3FA34D", "#4A90E2", "#D45FB0", "#B59A00", "#7F93AB", "#A8653A"];

export const LOGO = ["▀█ █▀▀ █ █ ▄▀█ ▀█▀", "█▄ █▄▄ █▀█ █▀█  █ "];

const segmenter = new Intl.Segmenter();
export const split = (s: string) => [...segmenter.segment(s)].map((g) => g.segment);

const assigned = new Map<string, string>();
export const forgetColors = () => assigned.clear();
/** Gives each person a steady colour, sharing one only when there are more people than colours. */
export function personColor(nick: string, pub: string): string {
  const who = nick + pub;
  const known = assigned.get(who);
  if (known) return known;
  if (assigned.size >= 500) forgetColors();
  const start = [...who].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7) % PEOPLE.length;
  const uses = PEOPLE.map((c) => [...assigned.values()].filter((v) => v === c).length);
  const order = PEOPLE.map((_, i) => (start + i) % PEOPLE.length);
  const color = PEOPLE[order.find((i) => uses[i] === Math.min(...uses))!]!;
  assigned.set(who, color);
  return color;
}

/** Shortens text to a width, marking the cut. */
export function fit(s: string, width: number): string {
  if (stringWidth(s) <= width) return s;
  let out = "", used = 1;
  for (const g of split(s)) { used += stringWidth(g); if (used > width) break; out += g; }
  return width > 0 ? out + "…" : "";
}
export const pad = (s: string, width: number) => s + " ".repeat(Math.max(0, width - stringWidth(s)));
