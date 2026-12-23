import chalk from "chalk";
import { Box, render, Text, useApp, useInput } from "ink";
import { useRef, useState } from "react";
import { Logo } from "./app.tsx";
import { deleteRoom, listRooms, savedWhen, type SavedRoom } from "./saves.ts";
import { fit, LOBBY_COLOR, ON_COLOR, pad, PRIVATE_COLOR, WARN_COLOR } from "./theme.ts";

export type Choice = { id: "host" | "join" | "local" | "nick" | "quit" } | { id: "continue"; room: SavedRoom };
type Item = { choice: Choice; label: string; help: string };
const choices = (nick?: string): Item[] => [
  { choice: { id: "host" }, label: "Start a room", help: "Invite people anywhere" },
  { choice: { id: "join" }, label: "Join a room", help: "Paste an invite you were sent" },
  { choice: { id: "local" }, label: "Start a room on this network", help: "For people on the same Wi-Fi, no download" },
  { choice: { id: "nick" }, label: "Change nickname", help: nick ? `You are ${nick}` : "" },
  { choice: { id: "quit" }, label: "Quit", help: "" },
];
const SHOWN = 5;

export function StartMenu({ nick, list, onDelete, onPick }: { nick?: string; list(): { rooms: SavedRoom[]; damaged: number }; onDelete(id: string): void; onPick(c: Choice): void }) {
  const { exit } = useApp();
  const [saved, setSaved] = useState(list);
  // A ref as well as a render, so keys pressed quickly all count.
  const now = useRef({ at: 0, deleting: false });
  const [, refresh] = useState(0);
  const items: Item[] = [
    ...saved.rooms.slice(0, SHOWN).map((room): Item => ({
      choice: { id: "continue", room },
      label: `Continue ${room.name}`,
      help: `${room.channels.length} ${room.channels.length === 1 ? "channel" : "channels"}, saved ${savedWhen(room.savedAt)}`,
    })),
    ...choices(nick),
  ];
  const set = (at: number, deleting = false) => { now.current = { at: (at + items.length) % items.length, deleting }; refresh((n) => n + 1); };
  const pick = (c: Choice) => { onPick(c); exit(); };
  useInput((input, key) => {
    const { at, deleting } = now.current;
    const current = items[at]!.choice;
    if (key.ctrl && input === "c") return pick({ id: "quit" });
    if (deleting) {
      if (input === "d" && current.id === "continue") { onDelete(current.room.id); setSaved(list()); return set(0); }
      return set(at);
    }
    if (key.upArrow) set(at - 1);
    else if (key.downArrow || key.tab) set(at + 1);
    else if (key.return) pick(current);
    else if (key.escape || input === "q") pick({ id: "quit" });
    else if (input === "d" && current.id === "continue") set(at, true);
    else if (/^[1-9]$/.test(input) && items[Number(input) - 1]) pick(items[Number(input) - 1]!.choice);
  });
  const { at, deleting } = now.current;
  const onRoom = items[at]?.choice.id === "continue";
  return (
    <Box flexDirection="column" paddingX={2} paddingY={1}>
      <Logo />
      <Text dimColor>Chat from your terminal</Text>
      <Text> </Text>
      {items.map((c, n) => {
        const color = n !== at ? undefined : deleting ? WARN_COLOR : LOBBY_COLOR;
        return (
          <Text key={c.choice.id === "continue" ? c.choice.room.id : c.choice.id} wrap="truncate">
            <Text bold={n === at} backgroundColor={color} color={color && ON_COLOR}> {pad(fit(c.label, 34), 34)}</Text>
            <Text dimColor>  {c.help}</Text>
          </Text>
        );
      })}
      <Text> </Text>
      {deleting
        ? <Text color={WARN_COLOR}>Delete this saved room for good? Press d again to delete, any other key to keep it.</Text>
        : <Text dimColor>Up/Down choose   Enter pick{onRoom ? "   d delete saved room" : ""}</Text>}
      {saved.damaged > 0 && <Text color={WARN_COLOR}>{saved.damaged} saved {saved.damaged === 1 ? "room" : "rooms"} can't be opened: damaged, or from an older version. Look in the rooms folder inside .zchat.</Text>}
    </Box>
  );
}

export async function pickFromMenu(nick?: string): Promise<Choice> {
  let choice: Choice = { id: "quit" };
  await render(<StartMenu nick={nick} list={listRooms} onDelete={deleteRoom} onPick={(c) => { choice = c; }} />, { exitOnCtrlC: false }).waitUntilExit();
  // Let the terminal finish handing the keyboard back before the next prompt opens.
  await new Promise((r) => setTimeout(r, 10));
  return choice;
}

const live = () => process.stdout.isTTY;

/** Shows a moving line while something slow runs, so it never looks stuck. */
export async function working<T>(label: string, task: Promise<T>): Promise<T> {
  const start = Date.now(), frames = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏";
  let n = 0;
  const draw = () => live() && process.stdout.write(`\r\x1b[2K  ${chalk.hex(LOBBY_COLOR)(frames[n++ % frames.length])} ${label} ${chalk.dim(`${Math.floor((Date.now() - start) / 1000)}s`)}`);
  draw();
  const timer = setInterval(draw, 100);
  try { return await task; }
  finally { clearInterval(timer); if (live()) process.stdout.write("\r\x1b[2K"); }
}
export function progressBar(label: string, percent: number) {
  const full = Math.round(percent / 5);
  if (live()) process.stdout.write(`\r\x1b[2K  ${chalk.hex(LOBBY_COLOR)("━".repeat(full))}${chalk.dim("─".repeat(20 - full))} ${label} ${percent}%`);
}

export const style = {
  question: (s: string) => `  ${chalk.hex(LOBBY_COLOR).bold(">")} ${s}`,
  done: (s: string) => `  ${chalk.hex("#3FA34D")("✓")} ${s}`,
  warn: (s: string) => `  ${chalk.hex(WARN_COLOR)("!")} ${s.replace(/\n/g, "\n    ")}`,
  info: (s: string) => `  ${s.replace(/\n/g, "\n  ")}`,
  dim: (s: string) => chalk.dim(s),
  /** The command sits on its own line with no border, so selecting it copies cleanly. */
  invite: (command: string) => `\n  ${chalk.bold("Your room is open.")} Send people this command:\n\n${chalk.hex(PRIVATE_COLOR).bold(command)}\n\n  ${chalk.dim("Anyone with this code can join. Keep this window open: closing it closes the room without saving.")}\n`,
};
