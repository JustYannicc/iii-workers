// A single row per key and time zone. The state worker publishes the row key on changes,
// so derive a separate id and never send it the client's digest or label.
import { Clock, Effect, Schema, Semaphore } from "effect";
import { call } from "iii-effect";
import { make } from "iii-effect-adapters/key-value-store";
import { stateSwap } from "iii-effect/state";

import type { KeyCap } from "./cap-settings.ts";
import {
  addTurn,
  emptyTally,
  reached,
  Tally,
  turnPrices,
} from "./cap-usage.ts";
import type { TurnFacts } from "./turn-contract.ts";
import {
  addUsageDays,
  usageDay,
  usageDayStart,
  validUsageDay,
} from "./usage/calendar.ts";
import { digest } from "./usage/history-ids.ts";

export const CAP_SCOPE = "gateway.caps";

const Row = Schema.fromJsonString(
  Schema.Struct({
    day: Schema.String.check(Schema.makeFilter(validUsageDay)),
    pending: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    tally: Tally,
  })
);
const decode = Schema.decodeEffect(Row);
const encode = Schema.encodeEffect(Row);

const unavailable = {
  code: "cap_unavailable",
  retryAfter: 10,
  status: 503,
} as const;

const exhausted = (day: string, zone: string, now: number) => {
  const end = usageDayStart(addUsageDays(day, 1), zone);
  return {
    code: "cap_reached",
    retryAfter: Math.max(1, Math.ceil((end - now) / 1000)),
    status: 429,
  } as const;
};

interface Activity {
  readonly lock: Semaphore.Semaphore;
  day: string;
  pending: number;
}

export const makeCaps = Effect.gen(function* makeCaps() {
  const store = yield* make({ scope: CAP_SCOPE });
  const prices = yield* turnPrices;
  const active = new Map<string, Activity>();

  const read = (key: string) =>
    Effect.gen(function* readRow() {
      const expected = yield* store.get(key);
      const row = expected === undefined ? undefined : yield* decode(expected);
      // Include creation in the comparison. A late write must never undo a newer tally.
      const save = (next: typeof Row.Type) =>
        Effect.gen(function* saveRow() {
          const value = yield* encode(next);
          const { swapped } = yield* call(stateSwap, {
            expected,
            scope: CAP_SCOPE,
            key,
            value,
          });
          if (!swapped) {
            return yield* Effect.fail(unavailable);
          }
        });
      return { row, save };
    });

  return (cap: KeyCap) => {
    const key = digest(CAP_SCOPE, cap.sha256.toLowerCase(), cap.timeZone);
    const activity = active.get(key) ?? {
      lock: Semaphore.makeUnsafe(1),
      day: "",
      pending: 0,
    };
    active.set(key, activity);

    // Serialize only state changes for this key. Parallel turns may all pass the last check.
    return Effect.gen(function* admit() {
      const { row, save } = yield* read(key);
      const now = yield* Clock.currentTimeMillis;
      const day = usageDay(now, cap.timeZone);
      const current =
        row?.day === day ? row : { day, pending: 0, tally: emptyTally };
      const pending = activity.day === day ? activity.pending : 0;
      // An absent row is normal on first use, but never after seeing today's state.
      const lost = activity.day === day && row?.day !== day;
      if (
        lost ||
        (row !== undefined && row.day > day) ||
        current.pending !== pending
      ) {
        return unavailable;
      }
      if (row?.day === day) {
        activity.day = day;
        activity.pending = pending;
      }
      if (reached(cap, current.tally)) {
        return exhausted(day, cap.timeZone, now);
      }

      // This marker spends nothing. An interrupted turn or a failed final write leaves
      // more markers than live turns, even across a restart. Never assume it was free.
      yield* save({ ...current, pending: pending + 1 });
      activity.day = day;
      activity.pending = pending + 1;
      const finish = (facts?: TurnFacts) =>
        Effect.gen(function* settle() {
          if (activity.day !== day) {
            return;
          }
          activity.pending -= 1;
          const latest = yield* read(key);
          if (latest.row?.day !== day || latest.row.pending === 0) {
            return yield* Effect.fail(unavailable);
          }
          // A caller that left during admission never reached the proxy.
          const tally =
            facts === undefined
              ? latest.row.tally
              : yield* addTurn(latest.row.tally, facts, prices);
          yield* latest.save({ day, pending: latest.row.pending - 1, tally });
        }).pipe(
          Effect.catchCause(() =>
            Effect.logWarning("The gateway could not settle a capped turn.")
          ),
          Semaphore.withPermit(activity.lock)
        );
      return { finish };
    }).pipe(
      Semaphore.withPermit(activity.lock),
      Effect.catchCause(() => Effect.succeed(unavailable))
    );
  };
});
