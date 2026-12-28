// Limits on how often agents may call a function: per minute and per day, per engine, counted in
// iii's state so a restart keeps the day's count. A call counts when the guard admits it: one the
// guard refuses does not count, one that fails after admission does. Each limited glob keeps two
// keys, `rate/minute/<glob>` and `rate/day/<glob>`, each `<window> <count>`, so a new window starts from one
// without anything to clean up.
import { Effect, Schema } from "effect";
import { KeyValueStore } from "effect/persistence";
import { call } from "iii-effect";
import { stateSwap } from "iii-effect/state";

import { SCOPE } from "./classes.ts";
import { matchesGlob } from "./globs.ts";

/** Where the counters live in the guard's state scope, beside the person's choices. */
export const RATE_PREFIX = "rate/";

export const dayKey = (functions: string) => `${RATE_PREFIX}day/${functions}`;

/** One limit as the settings hold it. */
export interface RateLimit {
  readonly functions: string;
  readonly perMinute?: number | undefined;
  readonly perDay?: number | undefined;
}

/** The minute and the day a moment falls in, in UTC: `2026-12-15T10:42` and `2026-12-15`. */
export const windowsOf = (now: Date) => {
  const minute = now.toISOString().slice(0, 16);
  return { day: minute.slice(0, 10), minute };
};

/** A counter's value in `window`: the count stored for that window, or zero for any other. */
export const countIn = (stored: string | undefined, window: string): number => {
  if (stored === undefined) {
    return 0;
  }
  const [at, count] = stored.split(" ");
  const n = Number(count);
  return at === window && Number.isInteger(n) && n >= 0 ? n : 0;
};

/** Why a call is refused, with when the limit resets. */
export const refusal = (
  functionId: string,
  limit: RateLimit,
  which: "minute" | "day"
) =>
  which === "minute"
    ? `${functionId} reached its limit of ${limit.perMinute} calls a minute for agents (agent-guard rateLimits: ${limit.functions}); it resets at the start of the next minute.`
    : `${functionId} reached its limit of ${limit.perDay} calls a day for agents (agent-guard rateLimits: ${limit.functions}); it resets at 00:00 UTC.`;

/** A counter whose creation lost the race every time: the guard refuses the call. */
export class CounterContended extends Schema.TaggedError<CounterContended>()(
  "CounterContended",
  { key: Schema.String, attempts: Schema.Int }
) {
  override get message() {
    return `${this.key}: lost the race to create it ${this.attempts} times`;
  }
}

/** How often a first use may lose the race to create a counter before the call is refused. */
const CREATE_ATTEMPTS = 10;

/**
 * Counts one call in `key`'s window unless the window is full. Answers whether it counted. A key
 * that does not exist yet is created at one by compare-and-set against "absent", so of several
 * first calls at once only one creates it; the others count through the compare-and-set of
 * `modify`, as every later call does. A lost race goes round again; one lost every time fails.
 */
const take = (key: string, window: string, max: number) =>
  Effect.gen(function* takeOne() {
    const kv = yield* KeyValueStore.KeyValueStore;
    for (let attempt = 0; attempt < CREATE_ATTEMPTS; attempt += 1) {
      let full = false;
      const next = yield* kv.modify(key, (stored) => {
        const n = countIn(stored, window);
        full = n >= max;
        return full ? stored : `${window} ${n + 1}`;
      });
      if (next !== undefined) {
        return !full;
      }
      if (max < 1) {
        return false;
      }
      const created = yield* call(stateSwap, {
        key,
        scope: SCOPE,
        value: `${window} 1`,
      });
      if (created.swapped) {
        return true;
      }
    }
    return yield* Effect.fail(
      new CounterContended({ attempts: CREATE_ATTEMPTS, key })
    );
  });

/** Gives back one call counted in `key`'s window, when a later limit refused the call after all. */
const giveBack = (key: string, window: string) =>
  Effect.gen(function* giveOne() {
    const kv = yield* KeyValueStore.KeyValueStore;
    yield* kv.modify(key, (stored) => {
      const n = countIn(stored, window);
      return n > 0 ? `${window} ${n - 1}` : stored;
    });
  });

/**
 * Admits one agent call of `functionId` against the first limit whose glob matches it, counting it
 * when admitted. Answers undefined when the call may go on, else why it is refused. A function no
 * limit names is not counted.
 */
export const admit = (
  limits: readonly RateLimit[],
  functionId: string,
  namespace: string | undefined,
  now: Date
) =>
  Effect.gen(function* admitOne() {
    const limit = limits.find((each) =>
      matchesGlob(each.functions, functionId, namespace)
    );
    let refused: string | undefined;
    if (limit !== undefined) {
      const { minute, day } = windowsOf(now);
      const minuteKey = `${RATE_PREFIX}minute/${limit.functions}`;
      const daily = dayKey(limit.functions);
      const minuteCounted =
        limit.perMinute === undefined ||
        (yield* take(minuteKey, minute, limit.perMinute));
      if (minuteCounted) {
        const dayCounted =
          limit.perDay === undefined || (yield* take(daily, day, limit.perDay));
        if (!dayCounted) {
          if (limit.perMinute !== undefined) {
            yield* giveBack(minuteKey, minute);
          }
          refused = refusal(functionId, limit, "day");
        }
      } else {
        refused = refusal(functionId, limit, "minute");
      }
    }
    return refused;
  });
