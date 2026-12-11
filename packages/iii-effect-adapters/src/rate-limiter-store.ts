// Effect's `RateLimiterStore` on iii's `state` worker: one state key per limiter key, updated with
// read, compute, compare-and-set. The arithmetic is Effect's memory store (effect 4.2.1).
import { randomBytes } from "node:crypto";

import { Clock, Duration, Effect, Layer, Option, Schema } from "effect";
import { RateLimiter } from "effect/persistence";
import { call } from "iii-effect";
import type { CallFailed, IIIWorker } from "iii-effect";
import { stateGet, stateSwap } from "iii-effect/state";

/** Where the counters live and how hard a consume fights for its key. */
export interface Options {
  /** The state scope that holds one key per limiter key. */
  readonly scope: string;
  /**
   * Compare-and-sets one consume may lose before it fails with `RateLimitStoreError`; default 100.
   * Each round of a burst has one winner, so a burst of n consumers on one key needs at most n.
   */
  readonly maxAttempts?: number;
}

// Records are stored as JSON text, so compare-and-set compares the exact text that was read
// rather than numbers that two JSON parsers might round differently. `by` is the id of the
// attempt that wrote the record and `recent` the ids of the writes before it, so a write whose
// answer was lost is recognised even after other consumes wrote on top of it.
const By = Schema.optionalKey(Schema.String);
const Recent = Schema.optionalKey(Schema.Array(Schema.String));
const FixedWindow = Schema.fromJsonString(
  Schema.Struct({
    by: By,
    count: Schema.Finite,
    expiresAt: Schema.Finite,
    recent: Recent,
  })
);
const Bucket = Schema.fromJsonString(
  Schema.Struct({
    by: By,
    expiresAt: Schema.Finite,
    lastRefill: Schema.Finite,
    recent: Recent,
    tokens: Schema.Finite,
  })
);

interface Stamped {
  readonly by?: string;
  readonly recent?: readonly string[];
}

type Stored<S extends Schema.Codec<Stamped, string>> = S["Type"];

// Earlier writes a record remembers: a consume whose answer was lost counts twice only if more
// than this many consumes wrote on top of it before it read the key again.
const RECENT = 32;

// `record` with the stamp of `from` as it was read, or, with `by`, as written by attempt `by`.
const stamp = <T extends Stamped>(
  record: T,
  from: Stamped | undefined,
  by?: string
): T => {
  if (by === undefined) {
    return {
      ...record,
      ...(from?.by === undefined ? {} : { by: from.by }),
      ...(from?.recent === undefined ? {} : { recent: from.recent }),
    };
  }
  const recent = [
    ...(from?.by === undefined ? [] : [from.by]),
    ...(from?.recent ?? []),
  ].slice(0, RECENT);
  return { ...record, by, ...(recent.length === 0 ? {} : { recent }) };
};

const wrote = (record: Stamped, id: string) =>
  record.by === id || (record.recent ?? []).includes(id);

interface Step<S, A> {
  /** What to store; `undefined` leaves the record as it is. */
  readonly next: S | undefined;
  readonly result: A;
}

// Each state call may take this long before the consume fails with a store error: a hung engine
// call must not hang the caller.
const CALL_TIMEOUT = "5 seconds";

const storeError = (message: string, cause?: unknown) =>
  new RateLimiter.RateLimiterError({
    reason: new RateLimiter.RateLimitStoreError({
      message,
      ...(cause === undefined ? {} : { cause }),
    }),
  });

const engineError = (cause: CallFailed) =>
  storeError(
    `${cause.functionId} failed (${cause.code}): ${cause.message}`,
    cause
  );

const unsupported = (method: string) =>
  Effect.fail(storeError(`${method} is not implemented on iii's state`));

/**
 * A `RateLimiterStore` whose counters live in `options.scope`, shared by every worker on the engine.
 * A consume is one `state::get` and one `state::compare-and-set`, plus one compare-and-set per lost
 * race. Under a burst that adds up and nothing makes it fair: two processes each firing 25 consumes
 * at once at one key, on iii 0.27.1, cost 16 to 18 compare-and-sets per consume (three runs, fixed
 * window and token bucket). Each state call times out after 5 seconds. A compare-and-set whose
 * answer timed out is checked with one `state::get`: the record names the attempt that wrote it and
 * the 32 writes before it, so a write that landed counts once, even under other consumes' writes,
 * and one that did not is tried again; a retry that meets the earlier write, landed late, stops
 * there. It counts twice only if more than 32 other consumes wrote before that read or retry (a late
 * write cannot land after the retry's: it expects the record the retry replaced). Any other timeout fails
 * the consume with `RateLimitStoreError`, and its write may have been applied. Shown in tests with
 * a stand-in state worker, not on an engine.
 *
 * Adaptive limiting is not implemented: `adaptiveConsume` and `adaptiveFeedback` fail with
 * `RateLimitStoreError`, so `HttpClient.withRateLimiter` needs `disableAdaptiveLearning: true`.
 */
export const make = Effect.fnUntraced(function* makeStore(options: Options) {
  const worker = yield* Effect.context<IIIWorker>();
  const { scope } = options;
  const maxAttempts = options.maxAttempts ?? 100;
  // 0 would refuse every consume; a fraction or a negative never reaches 0 and never gives up.
  if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1) {
    return yield* Effect.die(
      new Error(
        `maxAttempts of the rate limiter store on ${scope} must be a whole number of at least 1`
      )
    );
  }

  const update = <S extends Schema.Codec<Stamped, string>, A>(
    codec: S,
    key: string,
    step: (current: Stored<S> | undefined, now: number) => Step<Stored<S>, A>
  ): Effect.Effect<A, RateLimiter.RateLimiterError> => {
    const decode = Schema.decodeUnknownEffect(codec);
    const read = Schema.decodeUnknownOption(codec);
    const encode = Schema.encodeSync(codec);
    const attempt = (
      stored: unknown,
      left: number,
      sent: readonly { readonly id: string; readonly result: A }[] = []
    ): Effect.Effect<A, RateLimiter.RateLimiterError | CallFailed, IIIWorker> =>
      Effect.gen(function* consumeOnce() {
        // Anything but our own record (a hand edit, another writer) is a store error, not a defect.
        const current =
          stored === null
            ? undefined
            : yield* decode(stored).pipe(
                Effect.mapError((cause) =>
                  storeError(`unreadable record at ${scope}/${key}`, cause)
                )
              );
        // An earlier write of this consume that timed out and landed after its read-back.
        const landed = sent.find(
          (earlier) => current !== undefined && wrote(current, earlier.id)
        );
        if (landed !== undefined) {
          return landed.result;
        }
        const now = yield* Clock.currentTimeMillis;
        const { next, result } = step(current, now);
        // Unchanged but for who wrote it last: nothing to store.
        if (next === undefined || encode(stamp(next, current)) === stored) {
          return result;
        }
        if (left === 0) {
          return yield* storeError(
            `gave up on ${scope}/${key} after ${maxAttempts} lost compare-and-set races`
          );
        }
        const id = randomBytes(9).toString("base64url");
        const text = encode(stamp(next, current, id));
        const swap = yield* call(
          stateSwap,
          {
            key,
            scope,
            value: text,
            ...(stored === null ? {} : { expected: stored }),
          },
          { timeout: CALL_TIMEOUT }
        ).pipe(
          // A timed-out answer may hide a swap that landed: then the record carries our id, as its
          // writer or among the writes before it.
          Effect.catchIf(
            (failed) => failed.code === "TIMEOUT",
            () =>
              call(stateGet, { key, scope }, { timeout: CALL_TIMEOUT }).pipe(
                Effect.map((found) => ({
                  current: found,
                  swapped:
                    found === text ||
                    Option.exists(read(found), (record) => wrote(record, id)),
                }))
              )
          )
        );
        // A lost race hands back the winner's record: start again from it, without another read.
        return swap.swapped
          ? result
          : yield* attempt(swap.current ?? null, left - 1, [
              ...sent,
              { id, result },
            ]);
      });
    return call(stateGet, { key, scope }, { timeout: CALL_TIMEOUT }).pipe(
      Effect.flatMap((stored) => attempt(stored, maxAttempts)),
      Effect.catchTag("CallFailed", (cause) => Effect.fail(engineError(cause))),
      Effect.provide(worker)
    );
  };

  return RateLimiter.RateLimiterStore.of({
    adaptiveConsume: () => unsupported("adaptiveConsume"),
    adaptiveFeedback: () => unsupported("adaptiveFeedback"),
    fixedWindow: (o) =>
      update(FixedWindow, `fixed/${o.key}`, (stored, now) => {
        const refill = Duration.toMillis(o.refillRate);
        const counter =
          stored !== undefined && stored.expiresAt > now
            ? stored
            : { count: 0, expiresAt: now };
        if (o.limit !== undefined && counter.count + o.tokens > o.limit) {
          return {
            next: undefined,
            result: [counter.count + o.tokens, counter.expiresAt - now],
          };
        }
        let { expiresAt } = counter;
        if (o.limit === undefined) {
          expiresAt += refill * o.tokens;
        } else if (expiresAt === now && o.tokens > 0) {
          // A capped window opens on its first positive admission and lasts the full window.
          expiresAt = now + refill * o.limit;
        }
        const count = counter.count + o.tokens;
        return { next: { count, expiresAt }, result: [count, expiresAt - now] };
      }),
    tokenBucket: (o) =>
      update(Bucket, `bucket/${o.key}`, (stored, now) => {
        const refill = Duration.toMillis(o.refillRate);
        let { lastRefill, tokens } =
          stored !== undefined && stored.expiresAt > now
            ? stored
            : { lastRefill: now, tokens: o.limit };
        const add = Math.floor((now - lastRefill) / refill);
        if (add > 0) {
          tokens = Math.min(o.limit, tokens + add);
          lastRefill += add * refill;
        }
        if (tokens >= o.limit) {
          lastRefill = now;
        }
        const after = tokens - o.tokens;
        if (o.allowOverflow || after >= 0) {
          tokens = after;
        }
        // A fully refilled bucket is indistinguishable from a fresh one.
        const expiresAt = lastRefill + Math.ceil(o.limit - tokens) * refill;
        return {
          next: { expiresAt, lastRefill, tokens },
          result: [after, Math.max(0, now - lastRefill)],
        };
      }),
  });
});

/**
 * `RateLimiterStore` on one state scope: limits hold across every worker on the engine. A consume
 * that loses `maxAttempts` races fails with `RateLimitStoreError` and consumes nothing.
 */
export const layer = (
  options: Options
): Layer.Layer<RateLimiter.RateLimiterStore, never, IIIWorker> =>
  Layer.effect(RateLimiter.RateLimiterStore)(make(options));
