// How long a service wants to be left alone. It counts requests by account, not by watch: once it
// refuses one of ten watches of an account, the other nine must not go on asking.
import type { LookFailure } from "./watch-options.ts";

/** Whose requests a service counts together, and until when each of them is to wait. */
export interface Quota<Thing> {
  readonly of: (thing: Thing) => string;
  readonly until: Map<string, number>;
}

/** One wait for all things of an account. A worker with several watches gives each the same one. */
export const quotaPerAccount = (): Quota<{
  readonly account?: string | undefined;
}> => ({ of: ({ account }) => account ?? "", until: new Map() });

// A wait holds everything on the account, so one absurd answer must not do so for years.
const MOST_SECONDS = 24 * 60 * 60;

/** How long the service asked to be left alone, in milliseconds: a day at most. */
export const restAfter = ({ retry_after }: LookFailure) =>
  Math.min(retry_after ?? 0, MOST_SECONDS) * 1000;

/** Why nothing is asked for the next `ms`. */
export const askedForRest = (ms: number) =>
  `the service asked to be left alone for ${Math.ceil(ms / 1000)} more seconds`;

export const resting = <Thing>({ of, until }: Quota<Thing>) => ({
  /** How long the service still wants to be left alone about the thing, in milliseconds. */
  msOf: (thing: Thing, now: number) =>
    Math.max((until.get(of(thing)) ?? 0) - now, 0),
  /** Notes what a failure at `now` asked for; a shorter wait does not cut a longer one short. */
  note: (thing: Thing, now: number, failure: LookFailure) => {
    const key = of(thing);
    until.set(key, Math.max(until.get(key) ?? 0, now + restAfter(failure)));
  },
});
