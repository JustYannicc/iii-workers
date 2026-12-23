// Words and numbers the page shows.
import { readerFormat } from "./pool/moments.ts";
import type { DisplayFormat } from "./pool/moments.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** "Mon 09:00": a weekday and a local time, enough for anything within the week. */
export const whenText = (
  at: string | number,
  display: DisplayFormat = readerFormat
): string => {
  const format = new Intl.DateTimeFormat(display.locale, {
    hour: "2-digit",
    hourCycle: "h23",
    minute: "2-digit",
    weekday: "short",
    timeZone: display.timeZone,
  });
  return format.format(new Date(at)).replace(",", "");
};

/** "just now", "5 min ago", "3 h ago", "2 days ago". */
export const agoText = (then: number, now: number): string => {
  const elapsed = Math.max(0, now - then);
  if (elapsed < MINUTE) {
    return "just now";
  }
  if (elapsed < HOUR) {
    return `${Math.floor(elapsed / MINUTE)} min ago`;
  }
  if (elapsed < DAY) {
    return `${Math.floor(elapsed / HOUR)} h ago`;
  }
  const days = Math.floor(elapsed / DAY);
  return `${days} ${days === 1 ? "day" : "days"} ago`;
};

/** A share 0..1 as a whole percent: "63%". */
export const percentText = (share: number) =>
  `${Math.round(Math.max(0, Math.min(1, share)) * 100)}%`;

export const plural = (count: number, one: string, many: string) =>
  `${count} ${count === 1 ? one : many}`;

// The page groups by lab, so a vendor shows its lab's name.
const LAB_NAMES: Readonly<Record<string, string>> = {
  claude: "Anthropic",
  codex: "OpenAI",
  xai: "xAI",
};

const capitalized = (word: string) =>
  word === "" ? word : `${word.charAt(0).toUpperCase()}${word.slice(1)}`;

export const labName = (kind: string) => LAB_NAMES[kind] ?? capitalized(kind);

// The product a person signs in to, for the sign-in buttons.
const PROVIDER_NAMES: Readonly<Record<string, string>> = {
  antigravity: "Antigravity",
  claude: "Claude",
  codex: "Codex",
  devin: "Devin",
  kimi: "Kimi",
  meta: "Meta",
  xai: "xAI",
};

export const providerName = (kind: string) =>
  PROVIDER_NAMES[kind] ?? capitalized(kind);

/**
 * A plan as people say it: Codex's `pro` is "Pro", Claude's `default_claude_max_20x` is "Max 20x".
 */
export const planName = (plan: string): string => {
  const words = plan
    .replace(/^default_/u, "")
    .replace(/^claude_/u, "")
    .split(/[_\s-]+/u)
    .filter((word) => word !== "");
  return words.length === 0
    ? plan
    : words
        .map((word, index) => (index === 0 ? capitalized(word) : word))
        .join(" ");
};
