// ---------------------------------------------------------------------------------------------
// SOURCE-OWNED RULES: the availability level as the Watch worker computes it. This block stands in
// for the source's own rules and is replaced by them, unchanged in meaning, once they land. The
// stand-in and the tests in this folder read the level only from here.
// ---------------------------------------------------------------------------------------------

export type Level = "ok" | "tight" | "unknown" | "exhausted";

const SECOND = 1000;
const HOUR = 3_600_000;

/** Runs out within this, before its reset: exhausted. */
export const EXHAUSTED_WITHIN = 60 * SECOND;
/** Runs out within this, before its reset: tight. */
export const TIGHT_WITHIN = 48 * HOUR;
/** Leaving tight needs the time left to exceed the time to the reset by this factor... */
export const LEAVE_TIGHT_FACTOR = 1.25;
/** ...or to exceed this. */
export const LEAVE_TIGHT_AFTER = 60 * HOUR;

/** What is known of one window at a quarter close. */
export type WindowEvidence =
  /** Evidence too old to rely on. */
  | { readonly kind: "stale" }
  /** A fresh capture, its first-use window not started or expired: full. */
  | { readonly kind: "idle" }
  | {
      readonly kind: "active";
      /** Left before the limit. */
      readonly remaining: number;
      /** Drawn since the window's reset. */
      readonly drawn: number;
      /** Milliseconds since the window's reset. */
      readonly sinceReset: number;
      /** Milliseconds to the window's reset. */
      readonly toReset: number;
    };

/** How long what is left lasts at the average draw since the reset (T); Infinity with no draw. */
export const timeLeft = (
  remaining: number,
  drawn: number,
  sinceReset: number
) =>
  drawn > 0 && sinceReset > 0 ? remaining / (drawn / sinceReset) : Infinity;

/** One window's level at a close, `previous` being its level at the close before. */
export const windowLevel = (
  evidence: WindowEvidence,
  previous?: Level
): Level => {
  if (evidence.kind === "stale") {
    return "unknown";
  }
  if (evidence.kind === "idle") {
    return "ok";
  }
  if (evidence.remaining <= 0) {
    return "exhausted";
  }
  const lasts = timeLeft(
    evidence.remaining,
    evidence.drawn,
    evidence.sinceReset
  );
  const short = lasts < evidence.toReset;
  if (short && lasts <= EXHAUSTED_WITHIN) {
    return "exhausted";
  }
  if (short && lasts <= TIGHT_WITHIN) {
    return "tight";
  }
  const leaves =
    lasts > LEAVE_TIGHT_FACTOR * evidence.toReset || lasts > LEAVE_TIGHT_AFTER;
  return previous === "tight" && !leaves ? "tight" : "ok";
};

/** Higher is better: ok > tight > unknown > exhausted. */
const RANK: Readonly<Record<Level, number>> = {
  exhausted: 0,
  ok: 3,
  tight: 2,
  unknown: 1,
};

const ranked = (levels: readonly Level[], best: boolean): Level => {
  let chosen: Level | undefined;
  for (const level of levels) {
    if (chosen === undefined || RANK[level] > RANK[chosen] === best) {
      chosen = level;
    }
  }
  return chosen ?? "unknown";
};

/** An account is its worst window; an account with no evidence is unknown. */
export const accountLevel = (windows: readonly Level[]) =>
  ranked(windows, false);

/** A provider is its best account: ok if any is ok, else tight, else unknown, else exhausted. */
export const providerLevel = (accounts: readonly Level[]) =>
  ranked(accounts, true);

/** The published level and a change seen at one close, waiting for the next to agree. */
export interface Published {
  readonly level: Level;
  readonly pending: Level | null;
}

/**
 * The published level after one more quarter close: a change needs two consecutive closes that
 * agree, so a single close that would change it changes nothing. The first close publishes.
 */
export const afterClose = (
  state: Published | undefined,
  candidate: Level
): Published => {
  if (state === undefined) {
    return { level: candidate, pending: null };
  }
  if (candidate === state.level) {
    return { level: state.level, pending: null };
  }
  if (state.pending === candidate) {
    return { level: candidate, pending: null };
  }
  return { level: state.level, pending: candidate };
};
// --------------------------------- end of source-owned rules ---------------------------------
