// The verdict in a lab's row of "Do we have enough accounts?". Only a capacity
// forecast can say "Covered" or "Projected to run out". A row reads one from `ForecastVerdict`
// when available. Without one, a row says only what the
// readings prove: used up (Tight), nobody can serve or not read (Unavailable), nearly spent
// (Running low), or Learning.
import { coolingUntil } from "./account-state.ts";
import type { Tone } from "./account-state.ts";
import { accountWindow, isUsedUp } from "./limits.ts";
import type { PooledWindow } from "./limits.ts";
import type { Account } from "./types.ts";

export type VerdictChip =
  | "Tight"
  | "Unavailable"
  | "Running low"
  | "Learning"
  | "Turned off";

export interface LabVerdict {
  /** "Tight", "Unavailable", "Running low", "Learning", "Turned off"; a forecast adds its own. */
  readonly chip: string;
  readonly tone: Tone;
  /** The bold first sentence beside the chip, when there is one to say. */
  readonly title: string | null;
  readonly text: string;
}

/**
 * The seam for the capacity forecast: given a lab, its verdict when a forecast has one
 * ("Covered", "Projected to run out", "Learning" with weeks to go), else null and the row falls
 * back to `labVerdict`.
 */
export type ForecastVerdict = (lab: string) => LabVerdict | null;

/** This slice has no forecast: every row speaks from the current readings alone. */
export const noForecast: ForecastVerdict = () => null;

export interface VerdictFacts {
  /** The lab's name for a sentence, e.g. "xAI". */
  readonly name: string;
  readonly accounts: number;
  /** Turned off on purpose. */
  readonly off: number;
  /** Accounts the proxy would send a request to now. */
  readonly available: number;
  /** Turned on and signed in: they serve now or after their pause. */
  readonly serving: number;
  readonly weekly: PooledWindow | null;
  /** Serving accounts with no weekly reading that still holds. */
  readonly unread: number;
  /** When the first paused account is back, if all are paused. */
  readonly backAt: string | null;
  /** The gateway reads this lab's limits at all. */
  readonly limitsRead: boolean;
  /** Serving accounts that can't serve right now, by why (each counted once, in this order). */
  readonly blocked: {
    readonly cooling: number;
    readonly usedUp: number;
    readonly refused: number;
  };
  /** When the first of the blocked accounts is back, if known. */
  readonly firstBack: string | null;
}

// Older account lists predate the configurable weekly reserve.
export const weeklyReservePercent = (view: {
  readonly weeklyReservePercent?: number | undefined;
}) => view.weeklyReservePercent ?? 10;

// A mean can drift a few floating-point steps at exactly the reserve.
export const weeklyPosition = (share: number, reserve: number) => {
  const delta = share * 100 - reserve;
  if (reserve > 0 && Math.abs(delta) < 1e-9) {
    return "at";
  }
  return delta > 0 ? "above" : "below";
};

export const LOW_BLOCKED_SHARE = 0.5;

/**
 * Serving accounts that can't serve right now, each counted once: cooling down (until when),
 * used up (until its week resets), or refused by the proxy without a pause it can name.
 */
export const blockedOf = (serving: readonly Account[], now: number) => {
  let cooling = 0;
  let usedUp = 0;
  let refused = 0;
  const back: string[] = [];
  for (const account of serving) {
    const until = coolingUntil(account, now);
    const weekly = accountWindow(account, "weekly", now);
    if (until !== null) {
      cooling += 1;
      back.push(until);
    } else if (weekly !== undefined && isUsedUp(weekly)) {
      usedUp += 1;
      if (weekly.resetsAt !== undefined) {
        back.push(weekly.resetsAt);
      }
    } else if (!account.available) {
      refused += 1;
    }
  }
  const firstBack =
    back.toSorted((a, b) => Date.parse(a) - Date.parse(b))[0] ?? null;
  return { blocked: { cooling, refused, usedUp }, firstBack };
};

type RunningLowFacts = Pick<
  VerdictFacts,
  "blocked" | "firstBack" | "serving" | "unread" | "weekly"
> & { readonly weeklyReservePercent?: number | undefined };

const blockedText = (facts: RunningLowFacts, total: number) => {
  const { cooling, refused, usedUp } = facts.blocked;
  let why = "can't serve right now";
  if (cooling === total) {
    why = "cooling down";
  } else if (usedUp === total) {
    why = "used up";
  } else if (refused === total) {
    why = "refused right now";
  }
  return `${total} of ${facts.serving} ${facts.serving === 1 ? "account" : "accounts"} ${why}`;
};

/** "3% of the weekly limit left; 4 of 5 accounts cooling down. First back Fri 08:00." */
const runningLowText = (
  facts: RunningLowFacts,
  blocked: number,
  when: (at: string) => string
) => {
  const parts = [
    facts.weekly !== null &&
      `${Math.round(facts.weekly.share * 100)}% of the weekly limit left`,
    blocked > 0 && blockedText(facts, blocked),
  ].filter((part): part is string => typeof part === "string");
  const back =
    facts.firstBack === null ? "" : ` First back ${when(facts.firstBack)}.`;
  return `${parts.join("; ")}.${back}`;
};

/** The warning shared by current readings and the capacity forecast. */
export const runningLowVerdict = (
  facts: RunningLowFacts,
  when: (at: string) => string
) => {
  const { weekly, unread } = facts;
  const blocked =
    facts.blocked.cooling + facts.blocked.usedUp + facts.blocked.refused;
  // The pooled figure is the lab's only when it covers every serving account.
  const lowLeft =
    weekly !== null &&
    unread === 0 &&
    weeklyReservePercent(facts) > 0 &&
    weeklyPosition(weekly.share, weeklyReservePercent(facts)) !== "above";
  if (lowLeft || blocked > facts.serving * LOW_BLOCKED_SHARE) {
    return {
      chip: "Running low",
      text: runningLowText(facts, blocked, when),
      reason:
        blocked > 0
          ? blockedText(facts, blocked)
          : "At or below the weekly reserve",
      title: null,
      tone: "warn",
    } as const;
  }
  return null;
};

// The words for a lab with no forecast yet.
const LEARNING_TEXT = "2 weeks of readings needed";

// The words for a lab none of whose accounts can serve, and why.
const nobodyServes = (facts: VerdictFacts, when: (at: string) => string) => {
  const waiting = "Waiting for every account to serve again.";
  if (facts.serving === 0) {
    return facts.accounts === 1
      ? `${waiting} It isn't turned on and signed in.`
      : `${waiting} None of ${facts.accounts} is turned on and signed in.`;
  }
  return facts.backAt === null
    ? `${waiting} The proxy is holding every account back.`
    : `${waiting} The first one is back ${when(facts.backAt)}.`;
};

export const labVerdict = (
  facts: VerdictFacts,
  when: (at: string) => string
): LabVerdict => {
  if (facts.accounts > 0 && facts.off === facts.accounts) {
    return {
      chip: "Turned off",
      text:
        facts.accounts === 1
          ? "Its account is turned off."
          : `All ${facts.accounts} accounts are turned off.`,
      title: null,
      tone: "muted",
    };
  }
  if (facts.available === 0) {
    return {
      chip: "Unavailable",
      text: nobodyServes(facts, when),
      title: null,
      tone: "muted",
    };
  }
  if (!facts.limitsRead) {
    return {
      chip: "Unavailable",
      text: `${facts.name}'s limits aren't read here, so how much is left isn't known.`,
      title: null,
      tone: "muted",
    };
  }
  const { weekly, unread } = facts;
  if (weekly !== null && unread === 0 && weekly.usedUp === weekly.of) {
    return {
      chip: "Tight",
      text: weekly.resetAt === null ? "" : `Back ${when(weekly.resetAt)}.`,
      title: "Weekly limit used up.",
      tone: "warn",
    };
  }
  const warning = runningLowVerdict(facts, when);
  if (warning !== null) {
    return warning;
  }
  if (weekly === null || weekly.usedUp === weekly.of) {
    // The unread accounts could have room or none: they decide the answer.
    return {
      chip: "Unavailable",
      text: `${unread} ${unread === 1 ? "account has" : "accounts have"} no weekly reading yet; each reports one with its next answer.`,
      title: null,
      tone: "muted",
    };
  }
  return {
    chip: "Learning",
    text: LEARNING_TEXT,
    // The weekly column has the figures; a forecast would add a title.
    title: null,
    tone: "muted",
  };
};
