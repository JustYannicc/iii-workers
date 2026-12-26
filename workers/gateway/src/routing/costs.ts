// What a request usually takes from each limit of a subscription, learned from
// the provider's own readings. Only memory: a new Gateway starts at the most.
import type { Route, Window } from "pool-routing";

import type { Hold } from "./store.ts";

export interface KnownCost extends Pick<
  Route,
  "provider" | "account" | "model"
> {
  readonly bucket: string;
  readonly amount: number;
}
interface Reading {
  readonly at: number;
  readonly limits: ReadonlyMap<string, Window>;
}
interface Turn {
  readonly model: string;
  /** The reading it was admitted with, so it started after that. */
  readonly from: number;
  readonly at: number;
}
interface Account {
  readings: Reading[];
  turns: Turn[];
  known: Map<string, ReadonlyMap<string, number>>;
}

/** So many answers make an average. */
const enough = 50;
/** So many of the newest show that requests just became bigger. */
const recent = 10;
/** Providers report whole percents: a difference can hide almost one more. */
const rounding = ({ limit = 0 }: Partial<Window> = {}) =>
  Math.ceil(limit / 100);
/** No cost is learned below this share of the most. Figures that stand still
 * can be rounded or late, and an average hides the few big requests. */
const leastShare = 10;
/** A figure that did not move can still be late for answers this young. */
const lateMs = 60_000;
const dayMs = 86_400_000;
const mostReadings = 200;
const mostTurns = 1000;
/** A reset can be rounded to the minute, so it moves without a refill. */
const resetNoise = 60_000;

const samePeriod = (older?: Window, newer?: Window) =>
  older !== undefined &&
  newer !== undefined &&
  (older.resetAt === null || newer.resetAt === null
    ? older.resetAt === newer.resetAt
    : Math.abs(newer.resetAt - older.resetAt) <= resetNoise);

const continues = (older?: Window, newer?: Window) =>
  samePeriod(older, newer) &&
  (newer?.remaining ?? 0) <= (older?.remaining ?? 0);

const ran = (turns: readonly Turn[], from: number, to: number) =>
  turns.filter((turn) => turn.from >= from && turn.at < to).length;

interface Use {
  readonly answers: number;
  /** Those of them a late figure would show by now. */
  readonly older: number;
  readonly used: number;
  readonly hidden: number;
}
const none: Use = { answers: 0, older: 0, used: 0, hidden: 0 };
const sum = (a: Use, b: Use): Use => ({
  answers: a.answers + b.answers,
  older: a.older + b.older,
  used: a.used + b.used,
  hidden: a.hidden + b.hidden,
});

// Standing still tells only about answers that a late figure would show.
const telling = ({ answers, older, used }: Use) => (used > 0 ? answers : older);

/** What one limit lost over the shortest stretch up to the newest reading in
 * which this many answers ran. A refill ends a part: what was used across it is
 * unknown, and so are the answers that ran across it. */
const measured = (
  bucket: string,
  readings: readonly Reading[],
  turns: readonly Turn[],
  enoughAnswers: number
): Use => {
  const late = (readings.at(-1)?.at ?? 0) - lateMs;
  let done = none;
  let part = none;
  let end = readings.at(-1);
  let next = end;
  for (const start of readings.slice(0, -1).toReversed()) {
    const before = start.limits.get(bucket);
    if (!end || !continues(before, next?.limits.get(bucket))) {
      done = sum(done, part);
      part = none;
      end = start;
    } else {
      const after = end.limits.get(bucket);
      const answers = ran(turns, start.at, end.at);
      part =
        answers === 0
          ? none
          : {
              answers,
              older: ran(turns, start.at, Math.min(end.at, late)),
              used: (before?.remaining ?? 0) - (after?.remaining ?? 0),
              hidden: rounding(after),
            };
      const total = sum(done, part);
      if (telling(total) >= enoughAnswers) {
        break;
      }
    }
    next = start;
  }
  return sum(done, part);
};

const costOf = (
  bucket: string,
  readings: readonly Reading[],
  turns: readonly Turn[]
) => {
  const all = measured(bucket, readings, turns, enough);
  const answers = telling(all);
  if (answers === 0) {
    return;
  }
  const newest = measured(bucket, readings, turns, recent);
  return Math.ceil(
    Math.max(
      (all.used + all.hidden) / answers,
      newest.used / Math.max(1, newest.answers)
    )
  );
};

const key = ({ provider, account }: Pick<Route, "provider" | "account">) =>
  JSON.stringify([provider, account]);

const learnable = ({ billing }: Route, { unit }: Window) =>
  billing === "quota" && unit === "basis_points";

/** `most` is what a request books on a limit nobody knows enough about, and
 * the upper bound of everything learned. */
export const learnCosts = (most: number) => {
  const accounts = new Map<string, Account>();
  const least = Math.ceil(most / leastShare);
  const learned = (account: Account, model: string) => {
    const before = account.known.get(model);
    if (before) {
      return before;
    }
    const turns = account.turns.filter((turn) => turn.model === model);
    const costs = new Map<string, number>();
    for (const bucket of account.readings.at(-1)?.limits.keys() ?? []) {
      const cost = costOf(bucket, account.readings, turns);
      if (cost !== undefined) {
        costs.set(bucket, Math.max(least, cost));
      }
    }
    account.known.set(model, costs);
    return costs;
  };
  const cost = (route: Route, window: Window) => {
    if (!learnable(route, window)) {
      return;
    }
    const account = accounts.get(key(route));
    const known = account && learned(account, route.model).get(window.bucket);
    return Math.min(most, known ?? most);
  };
  return {
    most,
    cost,
    /** What is known to be below the most. For the pool itself only: it tells
     * how one account is used, so no answer, log or report may name it. */
    known: (routes: readonly Route[]): readonly KnownCost[] =>
      routes.flatMap((route) =>
        route.windows.flatMap((window) => {
          const amount = cost(route, window) ?? most;
          const { provider, account, model } = route;
          return amount < most
            ? [{ provider, account, model, bucket: window.bucket, amount }]
            : [];
        })
      ),
    /** Takes in the readings of a list of accounts. Repeats change nothing. */
    read: (routes: readonly Route[]) => {
      for (const route of routes) {
        const { billing, connected, healthy, windows } = route;
        if (billing !== "quota" || !connected || !healthy || !windows.length) {
          continue;
        }
        // Keys that share a balance can be read at different times.
        const at = Math.min(...windows.map((w) => w.observedAt));
        const id = key(route);
        const account = accounts.get(id) ?? {
          readings: [],
          turns: [],
          known: new Map(),
        };
        accounts.set(id, account);
        if (at <= (account.readings.at(-1)?.at ?? 0)) {
          continue;
        }
        const limits = new Map(windows.map((w) => [w.bucket, w]));
        const last = account.readings.at(-1)?.limits;
        // No period goes on: another subscription may have signed in here. An
        // unused limit has no date on either of them, so it proves nothing.
        const dated = windows.filter((w) => w.resetAt !== null);
        const signs = dated.length > 0 ? dated : windows;
        const known = signs.some((w) => samePeriod(last?.get(w.bucket), w))
          ? account.readings.filter((reading) => at - reading.at < dayMs)
          : [];
        account.readings = [...known, { at, limits }].slice(-mostReadings);
        const oldest = account.readings[0]?.at ?? at;
        account.turns = account.turns.filter((turn) => turn.from >= oldest);
        account.known = new Map();
      }
    },
    /** A whole answer that ended at `at`. Errors and broken answers would make
     * requests look cheaper than they are. */
    answered: (hold: Hold, at: number) => {
      const account = accounts.get(key(hold));
      if (account && hold.estimates.length > 0) {
        const from = Math.min(...hold.estimates.map((e) => e.observedAt));
        account.turns = [
          ...account.turns,
          { model: hold.model, from, at },
        ].slice(-mostTurns);
      }
    },
  };
};
export type Costs = ReturnType<typeof learnCosts>;

/** The same answers from a copy that crossed to another thread. */
export const copiedCosts = (known: readonly KnownCost[], most: number) => {
  const amounts = new Map(
    known.map((c) => [JSON.stringify([key(c), c.model, c.bucket]), c.amount])
  );
  return (route: Route, window: Window) =>
    learnable(route, window)
      ? (amounts.get(
          JSON.stringify([key(route), route.model, window.bucket])
        ) ?? most)
      : undefined;
};
