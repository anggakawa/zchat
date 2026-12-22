import chalk from "chalk";
import { Box, render, Text, useApp, useInput } from "ink";
import { useRef, useState } from "react";
import { Logo } from "./app.tsx";
import { LOBBY_COLOR, ON_COLOR, PRIVATE_COLOR, WARN_COLOR } from "./theme.ts";

export type Choice = "host" | "join" | "local" | "quit";
const CHOICES: { id: Choice; label: string; help: string }[] = [
  { id: "host", label: "Start a room", help: "Invite people anywhere" },
  { id: "join", label: "Join a room", help: "Paste an invite you were sent" },
  { id: "local", label: "Start a room on this network", help: "For people on the same Wi-Fi, no download" },
  { id: "quit", label: "Quit", help: "" },
];

function StartMenu({ onPick }: { onPick(c: Choice): void }) {
  const { exit } = useApp();
  const [at, setAt] = useState(0);
  const now = useRef(0);
  const move = (to: number) => { now.current = (to + CHOICES.length) % CHOICES.length; setAt(now.current); };
  const pick = (c: Choice) => { onPick(c); exit(); };
  useInput((input, key) => {
    if (key.upArrow) move(now.current - 1);
    else if (key.downArrow || key.tab) move(now.current + 1);
    else if (key.return) pick(CHOICES[now.current]!.id);
    else if (key.escape || input === "q" || (key.ctrl && input === "c")) pick("quit");
    else if (CHOICES[Number(input) - 1]) pick(CHOICES[Number(input) - 1]!.id);
  });
  return (
    <Box flexDirection="column" paddingX={2} paddingY={1}>
      <Logo />
      <Text dimColor>Chat from your terminal</Text>
      <Text> </Text>
      {CHOICES.map((c, i) => (
        <Text key={c.id} wrap="truncate">
          <Text bold={i === at} backgroundColor={i === at ? LOBBY_COLOR : undefined} color={i === at ? ON_COLOR : undefined}> {c.label.padEnd(30)}</Text>
          <Text dimColor>  {c.help}</Text>
        </Text>
      ))}
      <Text> </Text>
      <Text dimColor>Up/Down choose   Enter pick</Text>
    </Box>
  );
}

export async function pickFromMenu(): Promise<Choice> {
  let choice: Choice = "quit";
  await render(<StartMenu onPick={(c) => { choice = c; }} />, { exitOnCtrlC: false }).waitUntilExit();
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
  invite: (command: string) => `\n  ${chalk.bold("Your room is open.")} Send people this command:\n\n${chalk.hex(PRIVATE_COLOR).bold(command)}\n\n  ${chalk.dim("Anyone with this code can join. Keep this window open: closing it closes the room.")}\n`,
};
