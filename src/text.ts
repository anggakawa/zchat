import { stripVTControlCharacters } from "node:util";

export const MAX_TEXT = 4000;

/** Makes text from other people safe to print: no escape sequences, control characters or direction overrides. */
export function cleanText(input: string): string {
  return stripVTControlCharacters(input)
    .replace(/\r\n?/g, "\n")
    .replace(/\t/g, "  ")
    .replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g, "");
}

export const isNick = (s: unknown): s is string => typeof s === "string" && /^[A-Za-z0-9_-]{1,20}$/.test(s) && !s.endsWith("\n");

/** Whether text names someone with @. The nickname must be whole, so @ana doesn't match @anabel or me@ana. */
export const mentions = (text: string, nick: string) => new RegExp(`(?<![\\w-])@${nick}(?![\\w-])`, "i").test(text);
