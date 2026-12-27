// When the lists that are observed are looked at: each at its own pace, which is how long a page's list is
// good for, and none before a limit is over. A list somebody just began to observe is looked at at once.
import { Clock, Effect } from "effect";
import { isObserved, observerArgs } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import type { ChangeEvent } from "./announce.ts";
import { asksLists } from "./change.ts";
import type { ChangeArgs, changeArgs } from "./change.ts";
import { deskOf } from "./desk.ts";
import type { Kept, Rounds } from "./desk.ts";
import type { ItemsFailed } from "./format.ts";
import { stamp, willPass } from "./kept.ts";
import type { Got, Known } from "./kept.ts";

/** How often it is looked whether one is due. That asks the service nothing. */
const EVERY = "5 seconds";
/** Until the next try where there was nothing to look at, such as no account, in milliseconds. */
const AGAIN = 60_000;
/** How old the list on a page can be when it begins to observe: kept for others until then. */
const JUST_GIVEN = 130_000;
/** It is taken to be this much older than it is, should the service's clock be behind. */
const CLOCKS_MS = 30_000;

const asksOf = (observers: readonly ChangeArgs[]) =>
  JSON.stringify(
    observers
      .map(({ kinds, places }) => JSON.stringify([kinds, places]))
      .toSorted()
  );

/** The lists that are due, by their keys. With more than fit in a round, each is good for longer. */
const dueIn = ({ turns }: Rounds, now: number, most: number) => {
  const stretch = Math.max(1, turns.size / most);
  return new Map(
    [...turns].filter(([, { at, wait }]) => now >= at + wait * stretch)
  );
};

/** Runs `round` whenever a list is due, and `idle` while nobody observes one. */
export const roundsOf = <R1, R2>(
  event: ChangeEvent,
  args: ReturnType<typeof changeArgs>,
  {
    idle,
    most = Number.POSITIVE_INFINITY,
    round,
  }: {
    readonly idle: Effect.Effect<void, never, R1>;
    readonly most?: number;
    readonly round: Effect.Effect<void, never, R2>;
  }
): Effect.Effect<never, never, IIIWorker | R1 | R2> =>
  Effect.gen(function* lookIfDue() {
    const { rounds } = yield* deskOf;
    const observers = (yield* observerArgs(event, args)).filter(asksLists);
    if (observers.length === 0 || !(yield* isObserved(event))) {
      rounds.asks = "";
      rounds.turns.clear();
      yield* idle;
    } else {
      const now = yield* Clock.currentTimeMillis;
      const asks = asksOf(observers);
      if (
        asks !== rounds.asks ||
        (now >= rounds.notBefore &&
          (rounds.turns.size === 0 || dueIn(rounds, now, most).size > 0))
      ) {
        rounds.asks = asks;
        rounds.notBefore = now + AGAIN;
        yield* round;
      }
    }
    yield* Effect.sleep(EVERY);
  }).pipe(Effect.forever);

/**
 * Of all lists that are observed those that are due, the one not looked at for longest first and `most` at
 * once. `left` is how many are due too and wait for the next round.
 */
export const dueOf = <L extends { readonly key: string }>(
  lists: readonly L[],
  most = Number.POSITIVE_INFINITY
) =>
  Effect.gen(function* findDue() {
    const { rounds } = yield* deskOf;
    const { turns } = rounds;
    const now = yield* Clock.currentTimeMillis;
    const keys = new Set(lists.map(({ key }) => key));
    for (const key of turns.keys()) {
      if (!keys.has(key)) {
        turns.delete(key);
      }
    }
    for (const key of keys) {
      if (!turns.has(key)) {
        turns.set(key, { at: 0, wait: 0 });
      }
    }
    if (turns.size > 0) {
      rounds.notBefore = 0;
    }
    const turnsDue = dueIn(rounds, now, most);
    const lastOf = ({ key }: L) => turnsDue.get(key)?.at ?? 0;
    const due = lists
      .filter(({ key }) => turnsDue.has(key))
      .toSorted((a, b) => lastOf(a) - lastOf(b));
    return { due: due.slice(0, most), left: Math.max(0, due.length - most) };
  });

/** A list was looked at, or could not be now: the next look is after `wait` milliseconds. */
export const lookedAt = (key: string, wait: number) =>
  Effect.gen(function* noteTurn() {
    const { rounds } = yield* deskOf;
    rounds.turns.set(key, { at: yield* Clock.currentTimeMillis, wait });
  });

/** Looks at a list again after `wait` milliseconds, if that is sooner than it would be. */
export const lookSooner = (key: string, wait: number) =>
  Effect.gen(function* moveTurn() {
    const { turns } = (yield* deskOf).rounds;
    const turn = turns.get(key);
    if (turn !== undefined) {
      const until = (yield* Clock.currentTimeMillis) + wait - turn.at;
      turns.set(key, { ...turn, wait: Math.min(turn.wait, until) });
    }
  });

/** Remembers that this source gave a page no new list, for as long as that passes by itself. */
export const owes = ({ source }: Kept) =>
  Effect.gen(function* noteOwed() {
    (yield* deskOf).owed.add(source);
  });
/** A list as a page gets it. When it is an older one, or none, the page is told once there is a new one. */
export const owing =
  (who: Kept) =>
  <A, R>(read: Effect.Effect<Got<A>, ItemsFailed, R>) =>
    read.pipe(
      Effect.tap(({ late }) => (late === undefined ? Effect.void : owes(who))),
      Effect.tapError((failure) =>
        willPass(failure) ? owes(who) : Effect.void
      )
    );
/** Whether one of these answers again, of which a page was given no new list; once. */
export const isBack = (answered: Iterable<string>) =>
  Effect.gen(function* takeOwed() {
    const { owed } = yield* deskOf;
    let isAny = false;
    for (const source of answered) {
      isAny = owed.delete(source) || isAny;
    }
    return isAny;
  });

/**
 * From when on a change may be missing on a page: the oldest list that was given out of this source just
 * now, before anybody looked. Undefined when there is none.
 */
export const givenSince = (
  lists: readonly Known<unknown>[],
  { source }: Kept
) =>
  Effect.gen(function* findOldest() {
    const now = yield* Clock.currentTimeMillis;
    const times = lists.flatMap((one) =>
      one.source === source && one.at > now - JUST_GIVEN ? [one.at] : []
    );
    return times.length === 0
      ? undefined
      : stamp(Math.min(...times) - CLOCKS_MS);
  });
