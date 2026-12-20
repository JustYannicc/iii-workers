// What a vendor's limit window is for showing it: the id a client binds, its period and what it
// limits. Claude's 5h and 7d, and Codex's primary and secondary, whose period comes from their
// duration. The display assigns final ids to unknown windows after grouping.
import type { Account } from "./contracts.ts";
import { present } from "./fields.ts";

type PoolAccount = typeof Account.Type;
export type Limits = PoolAccount["limits"];
export type Window = Limits["windows"][number];

export type WindowKind = "session" | "weekly" | "monthly" | "other";

export interface WindowMeaning {
  readonly id: string;
  readonly label: string;
  readonly kind: WindowKind;
  readonly constraint: "rate" | "spend" | "quota" | "unknown";
  readonly windowDurationMins?: number;
}

const MONTH_MINS = 43_200;
const WEEK_MINS = 10_080;
const SESSION_MINS = 300;

/** Claude's per-model weekly windows that name their model (`7d_opus`); `7d_oi` names none. */
const CLAUDE_MODEL_WEEK = /^7d_(?<model>opus|sonnet|haiku|fable)$/u;

/** Codex plans by what their primary window is when it reports no duration. */
const CODEX_FREE = new Set(["free", "go"]);
const CODEX_PAID = new Set([
  "plus",
  "pro",
  "prolite",
  "team",
  "business",
  "enterprise",
  "edu",
]);

const KIND_LABELS: Readonly<Record<WindowKind, string>> = {
  monthly: "Monthly",
  other: "Other",
  session: "Session",
  weekly: "Weekly",
};

/** A duration's period: 30 days or more is a month, 7 days or more a week, anything else a session. */
const kindOfMinutes = (minutes: number): WindowKind => {
  if (minutes >= MONTH_MINS) {
    return "monthly";
  }
  return minutes >= WEEK_MINS ? "weekly" : "session";
};

/**
 * A Codex position's period. A reported duration decides; without one, only what is known: a paid
 * plan's primary is a session, a Free or Go plan's a month, a secondary a week. Else `other`.
 */
export const codexKind = (
  name: "primary" | "secondary",
  minutes: number | undefined,
  plan: string | undefined
): WindowKind => {
  if (minutes !== undefined) {
    return kindOfMinutes(minutes);
  }
  if (name === "secondary") {
    return "weekly";
  }
  const known = plan?.trim().toLowerCase() ?? "";
  if (CODEX_FREE.has(known)) {
    return "monthly";
  }
  return CODEX_PAID.has(known) ? "session" : "other";
};

// CLIProxyAPI's sdk/cliproxy/auth/quota_signals.go (bdfbde680ea9) accepts vendor-defined
// header names. Keep those names private when grouping and ordering the display.
const unknownWindow = (window: Window): WindowMeaning => ({
  constraint: "unknown",
  id: "iii_other",
  kind: "other",
  label: KIND_LABELS.other,
  ...present({ windowDurationMins: window.windowMinutes }),
});

const claudeMeaning = (window: Window): WindowMeaning => {
  if (window.name === "5h") {
    return {
      constraint: "quota",
      id: "five_hour",
      kind: "session",
      label: "Session (5 hours)",
      windowDurationMins: SESSION_MINS,
    };
  }
  if (window.name === "7d") {
    return {
      constraint: "quota",
      id: "seven_day",
      kind: "weekly",
      label: "Weekly (7 days)",
      windowDurationMins: WEEK_MINS,
    };
  }
  const model = CLAUDE_MODEL_WEEK.exec(window.name)?.groups?.model;
  return model === undefined
    ? unknownWindow(window)
    : {
        constraint: "quota",
        id: `seven_day_${model}`,
        kind: "weekly",
        label: `Weekly (7 days, ${model})`,
        windowDurationMins: WEEK_MINS,
      };
};

const codexMeaning = (
  window: Window,
  plan: string | undefined
): WindowMeaning => {
  const { name } = window;
  if (name !== "primary" && name !== "secondary") {
    return unknownWindow(window);
  }
  const kind = codexKind(name, window.windowMinutes, plan);
  return {
    constraint: "quota",
    id: name,
    kind,
    label: KIND_LABELS[kind],
    ...present({ windowDurationMins: window.windowMinutes }),
  };
};

/** What one account's window is, by the account's vendor (and, for Codex, its plan). */
export const meaningOf = (
  provider: string,
  window: Window,
  plan: string | undefined
): WindowMeaning => {
  if (provider === "claude") {
    return claudeMeaning(window);
  }
  return provider === "codex"
    ? codexMeaning(window, plan)
    : unknownWindow(window);
};

/** Spent: at or past 100 %, at its limit, or refused by the vendor. */
export const isSpent = (window: Window) =>
  (window.usedPercent ?? 0) >= 100 ||
  window.limitReached === true ||
  window.status === "rejected";

/**
 * Whether a window, once spent, blocks the same account's session: Claude's `seven_day` or a
 * Codex window whose period is a week. A month blocks nothing merely for being longer.
 */
export const blocksSession = (
  provider: string,
  window: Window,
  plan: string | undefined
) => {
  const meaning = meaningOf(provider, window, plan);
  if (provider === "claude") {
    return meaning.id === "seven_day";
  }
  return (
    provider === "codex" &&
    (meaning.id === "primary" || meaning.id === "secondary") &&
    meaning.kind === "weekly"
  );
};
