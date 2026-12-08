// The verdict in a lab's row of "Do we have enough accounts?". Only a capacity
// forecast can say "Covered" or "Projected to run out"; the gateway keeps no history to forecast
// from yet, so those come later through `ForecastVerdict`. Without one, a row says only what the
// readings prove: used up (Tight), nobody can serve or not read (Unavailable), or Learning.
import type { Tone } from "./account-state.ts";
import type { PooledWindow } from "./limits.ts";

export type VerdictChip = "Tight" | "Unavailable" | "Learning" | "Turned off";

export interface LabVerdict {
  /** "Tight", "Unavailable", "Learning", "Turned off"; a forecast adds its own words. */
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
}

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
