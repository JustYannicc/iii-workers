/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What this engine spends of YouTube's quota today, kept in iii's state so every copy of the worker
// and every account count against one budget: units for the shared 10,000, searches for their own
// bucket of 100. A request is counted before it is sent, and refused when it would go past the
// daily_units or daily_searches setting. The look behind the events counts against a share of the
// units of its own (look_share_percent), so the rest stays for the calls a person or an agent
// makes. The day is the API's: it turns at midnight Pacific time.
// https://developers.google.com/youtube/v3/determine_quota_cost
import { ServiceUnavailable } from "connect/contracts";
import { Clock, Context, DateTime, Effect, Schema } from "effect";
import { call } from "iii-effect";
import { stateGet, stateSwap } from "iii-effect/state";

import { QuotaBudgetSpent } from "./errors.ts";
import { settings } from "./settings.ts";

export const BUDGET_SCOPE = "youtube.quota";
const KEY = "today";

/** Who a request is for: a call someone made, or the look behind the events. */
export const Spender = Context.Reference<"call" | "look">("youtube/Spender", {
  defaultValue: () => "call",
});

/** Requests made inside `effect` count against the look's share of the units. */
export const asLook = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.provideService(effect, Spender, "look");

const Spent = Schema.Struct({
  day: Schema.String,
  /** The units of `units` the look spent. */
  looked: Schema.Int.pipe(Schema.withDecodingDefaultKey(Effect.succeed(0))),
  searches: Schema.Int,
  units: Schema.Int,
});
type Spent = typeof Spent.Type;

const PACIFIC = new Intl.DateTimeFormat("en-CA", {
  day: "2-digit",
  month: "2-digit",
  timeZone: "America/Los_Angeles",
  year: "numeric",
});

/** The API's day for a moment, as YYYY-MM-DD in Pacific time. */
export const apiDay = (ms: number) => PACIFIC.format(ms);

/** How long from a moment until the API's day turns, at midnight Pacific time, in ms. */
export const untilDayTurns = (ms: number) => {
  const now = DateTime.makeZonedUnsafe(ms, {
    timeZone: "America/Los_Angeles",
  });
  const midnight = DateTime.add(DateTime.startOf(now, "day"), { days: 1 });
  return DateTime.toEpochMillis(midnight) - ms;
};

// Two copies counting at once: the one whose compare-and-set lost reads again. More tries than
// any engine has copies racing.
const MOST_TRIES = 50;

const unavailable = (message: string) =>
  new ServiceUnavailable({
    reason: `iii's state did not answer, so today's YouTube budget could not be counted: ${message}`,
    service: "youtube",
  });

/** What one more request would make the day, or the budget it would go past. */
const after = (
  today: Spent,
  kind: "units" | "searches",
  cost: number,
  spender: "call" | "look",
  limits: { units: number; searches: number; look: number }
): Spent | QuotaBudgetSpent => {
  const next: Spent = {
    ...today,
    [kind]: today[kind] + cost,
    looked: today.looked + (spender === "look" && kind === "units" ? cost : 0),
  };
  if (next[kind] > limits[kind]) {
    return new QuotaBudgetSpent({
      budget: limits[kind],
      day: today.day,
      kind,
      spent: today[kind],
    });
  }
  if (next.looked > limits.look) {
    return new QuotaBudgetSpent({
      budget: limits.look,
      day: today.day,
      kind: "look_units",
      spent: today.looked,
    });
  }
  return next;
};

/**
 * Count `cost` of `kind` against today's budget before a request is sent, and answer what is
 * counted today; fail with QuotaBudgetSpent, counting nothing, when it would go past the setting,
 * or, for the look behind the events, past its share.
 */
export const spend = (kind: "units" | "searches", cost: number) =>
  Effect.gen(function* spending() {
    const { daily_searches, daily_units, look_share_percent } =
      yield* settings.get;
    const spender = yield* Spender;
    const limits = {
      look: Math.floor((daily_units * look_share_percent) / 100),
      searches: daily_searches,
      units: daily_units,
    };
    for (let tries = 0; tries < MOST_TRIES; tries += 1) {
      const day = apiDay(yield* Clock.currentTimeMillis);
      const stored: unknown = yield* call(stateGet, {
        key: KEY,
        scope: BUDGET_SCOPE,
      }).pipe(Effect.mapError(({ message }) => unavailable(message)));
      const known = Schema.decodeUnknownOption(Spent)(stored);
      const today: Spent =
        known._tag === "Some" && known.value.day === day
          ? known.value
          : { day, looked: 0, searches: 0, units: 0 };
      const next = after(today, kind, cost, spender, limits);
      if (next instanceof QuotaBudgetSpent) {
        return yield* next;
      }
      const { swapped } = yield* call(stateSwap, {
        ...(stored === null || stored === undefined
          ? {}
          : { expected: stored }),
        key: KEY,
        scope: BUDGET_SCOPE,
        value: next,
      }).pipe(Effect.mapError(({ message }) => unavailable(message)));
      if (swapped) {
        return next[kind];
      }
    }
    return yield* unavailable(
      "it changed under every one of the tries to count this request."
    );
  });
