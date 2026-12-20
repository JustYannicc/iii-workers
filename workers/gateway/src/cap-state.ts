// A single row per key and time zone. The state worker publishes the row key on changes,
// so derive a separate id and never send it the client's digest or label.
import { randomUUID } from "node:crypto";

import { Clock, Effect, Schema, Semaphore } from "effect";
import { call } from "iii-effect";
import { make } from "iii-effect-adapters/key-value-store";
import { stateSwap } from "iii-effect/state";

import { CapReadFailure } from "./cap-contract.ts";
import type { CapSummary } from "./cap-contract.ts";
import { turnPrices } from "./cap-prices.ts";
import type { UsageBound } from "./cap-request.ts";
import type { KeyCap } from "./cap-settings.ts";
import {
  addTurn,
  emptyTally,
  reached,
  splitSpend,
  Tally,
} from "./cap-tally.ts";
import { readTurn } from "./cap-usage.ts";
import type { Reading } from "./cap-usage.ts";
import { present } from "./fields.ts";
import { settings } from "./settings.ts";
import type { TurnFacts } from "./turn-contract.ts";
import {
  addUsageDays,
  usageDay,
  usageDayStart,
  validUsageDay,
} from "./usage/calendar.ts";
import { digest } from "./usage/history-ids.ts";

export const CAP_SCOPE = "gateway.caps";
const keyOf = (cap: KeyCap) =>
  digest(CAP_SCOPE, cap.sha256.toLowerCase(), cap.timeZone);
const Marker = Schema.Struct({ id: Schema.String, expiresAt: Schema.Int });
const Row = Schema.fromJsonString(
  Schema.Struct({
    day: Schema.String.check(Schema.makeFilter(validUsageDay)),
    pending: Schema.Array(Marker),
    tally: Tally,
  })
);
const decode = Schema.decodeEffect(Row);
const encode = Schema.encodeEffect(Row);
const storage = make({ scope: CAP_SCOPE });
const unavailable = {
  code: "cap_unavailable",
  retryAfter: 10,
  status: 503,
} as const;
const resetAt = (day: string, zone: string) =>
  usageDayStart(addUsageDays(day, 1), zone);
const exhausted = (day: string, zone: string, now: number) =>
  ({
    code: "cap_reached",
    retryAfter: Math.max(1, Math.ceil((resetAt(day, zone) - now) / 1000)),
    status: 429,
  }) as const;

const read = (key: string) =>
  Effect.gen(function* readRow() {
    const store = yield* storage;
    const expected = yield* store.get(key);
    const row = expected === undefined ? undefined : yield* decode(expected);
    // Compare creation as well as updates. A late write must never undo a newer tally.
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

const today = (cap: KeyCap) =>
  Effect.gen(function* currentRow() {
    const { row, save } = yield* read(keyOf(cap));
    const now = yield* Clock.currentTimeMillis;
    const day = usageDay(now, cap.timeZone);
    if (row !== undefined && row.day > day) {
      return yield* Effect.fail(unavailable);
    }
    const current = row?.day === day ? row : undefined;
    const pending =
      current?.pending.filter((marker) => marker.expiresAt > now) ?? [];
    return {
      day,
      now,
      save,
      pending,
      tally: current?.tally ?? emptyTally,
      missing: current === undefined,
    };
  });

// Reads do not admit a turn, repair state or expose the state key.
export const capSummary = (cap: KeyCap) =>
  Effect.gen(function* summary() {
    const { day, tally, pending } = yield* today(cap);
    const { period, timeZone, requests, tokens, costUsd } = cap;
    return {
      period,
      timeZone,
      limits: present({ requests, tokens, costUsd }),
      resetsAt: new Date(resetAt(day, timeZone)).toISOString(),
      ...splitSpend(tally),
      pending: pending.length,
      exhausted: reached(cap, tally, pending.length),
    } satisfies CapSummary;
  }).pipe(
    Effect.catchCause(() =>
      Effect.fail(
        new CapReadFailure({
          message: "The daily cap tally could not be read.",
        })
      )
    )
  );

interface Activity {
  readonly lock: Semaphore.Semaphore;
  day: string;
  readonly live: Map<string, number>;
}

export const makeCaps = Effect.gen(function* makeCaps() {
  const prices = yield* turnPrices;
  const active = new Map<string, Activity>();
  return (cap: KeyCap) => {
    const key = keyOf(cap);
    const activity = active.get(key) ?? {
      lock: Semaphore.makeUnsafe(1),
      day: "",
      live: new Map<string, number>(),
    };
    active.set(key, activity);

    return Effect.gen(function* admit() {
      const { day, now, save, pending, tally, missing } = yield* today(cap);
      if (activity.day !== day) {
        activity.live.clear();
        activity.day = "";
      }
      for (const [marker, deadline] of activity.live) {
        if (deadline <= now) {
          activity.live.delete(marker);
        }
      }
      if (
        (missing && activity.day === day) ||
        pending.some((marker) => !activity.live.has(marker.id)) ||
        pending.length !== activity.live.size
      ) {
        return yield* Effect.fail(unavailable);
      }
      if (!missing) {
        activity.day = day;
      }
      if (reached(cap, tally, pending.length)) {
        yield* Effect.logInfo("A daily client cap was reached.", {
          label: cap.label,
        });
        return exhausted(day, cap.timeZone, now);
      }

      // The extra time allows for a final catalogue request and state write.
      const { streamTotalMinutes } = yield* settings.get;
      const id = randomUUID();
      const expiresAt = now + (streamTotalMinutes + 3) * 60_000;
      yield* save({ day, tally, pending: [...pending, { id, expiresAt }] });
      activity.day = day;
      activity.live.set(id, expiresAt);

      const commit = (turn: Reading | undefined) =>
        Effect.gen(function* commitTurn() {
          activity.live.delete(id);
          if (activity.day !== day) {
            return;
          }
          const latest = yield* read(key);
          const { row } = latest;
          if (
            row?.day !== day ||
            !row.pending.some((marker) => marker.id === id)
          ) {
            return yield* Effect.fail(unavailable);
          }
          // A caller that left during admission never reached the proxy.
          yield* latest.save({
            day,
            pending: row.pending.filter((marker) => marker.id !== id),
            tally: turn === undefined ? row.tally : addTurn(row.tally, turn),
          });
        }).pipe(Semaphore.withPermit(activity.lock));

      const finish = (
        facts?: TurnFacts,
        bound: UsageBound = {},
        record?: (turn: TurnFacts) => void
      ) =>
        Effect.gen(function* settle() {
          // The reservation remains live while the price catalogue is in flight.
          const turn =
            facts === undefined
              ? undefined
              : yield* readTurn(facts, bound, prices);
          if (turn !== undefined) {
            record?.(turn.facts);
          }
          yield* commit(turn);
        }).pipe(
          Effect.catchCause(() => {
            activity.live.delete(id);
            return Effect.logWarning(
              "The gateway could not settle a capped turn.",
              { label: cap.label }
            );
          })
        );
      return { finish };
    }).pipe(
      Semaphore.withPermit(activity.lock),
      Effect.catchCause(() =>
        Effect.logWarning("The gateway could not check a cap.", {
          label: cap.label,
        }).pipe(Effect.as(unavailable))
      )
    );
  };
});
