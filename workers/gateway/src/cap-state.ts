import { randomUUID } from "node:crypto";

import { Clock, Effect, Semaphore } from "effect";

import { CapReadFailure } from "./cap-contract.ts";
import type { CapSummary } from "./cap-contract.ts";
import { turnPrices } from "./cap-prices.ts";
import type { UsageBound } from "./cap-request.ts";
import { keyOf, read, recover, unavailable, updateMarker } from "./cap-row.ts";
import type { MarkerUpdate, Reservations } from "./cap-row.ts";
import type { KeyCap } from "./cap-settings.ts";
import { chargeOf, emptyTally, reached, splitSpend } from "./cap-tally.ts";
import type { CapLimit, SavedCharge } from "./cap-tally.ts";
import { readTurn } from "./cap-usage.ts";
import { present } from "./fields.ts";
import { settings } from "./settings.ts";
import type { TurnFacts } from "./turn-contract.ts";
import { addUsageDays, usageDay, usageDayStart } from "./usage/calendar.ts";

export { CAP_SCOPE } from "./cap-row.ts";

const resetAt = (day: string, zone: string) =>
  usageDayStart(addUsageDays(day, 1), zone);
const exhausted = (limit: CapLimit, resetsAt: number, now: number) =>
  ({
    code: "cap_reached",
    limit,
    resetsAt,
    retryAfter: Math.max(1, Math.ceil((resetsAt - now) / 1000)),
    status: 429,
  }) as const;

export type RefusedAdmission =
  | ReturnType<typeof exhausted>
  | typeof unavailable;

const today = (cap: KeyCap) =>
  Effect.gen(function* currentRow() {
    const { row, save } = yield* read(keyOf(cap));
    const now = yield* Clock.currentTimeMillis;
    const day = usageDay(now, cap.timeZone);
    if (row !== undefined && row.day > day) {
      return yield* Effect.fail(unavailable);
    }
    const current = row?.day === day ? row : undefined;
    const pending = current?.pending ?? [];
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
      exhausted: reached(cap, tally, pending.length) !== undefined,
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

interface Activity extends Reservations {
  readonly lock: Semaphore.Semaphore;
  day: string;
}

// Called under the key's lock. If a turn is admitted, its reservation and
// any recovered charges share one compare-and-set.
const prepare = (cap: KeyCap, activity: Activity) =>
  Effect.gen(function* prepareKey() {
    const current = yield* today(cap);
    const { day, missing, now, save } = current;
    if (activity.day !== day) {
      activity.live.clear();
      activity.finished.clear();
      activity.day = "";
    } else if (missing) {
      return yield* Effect.fail(unavailable);
    }
    if (!missing) {
      activity.day = day;
    }
    const row = recover(current, activity);
    if (row.pending.length !== activity.live.size) {
      return yield* Effect.fail(unavailable);
    }
    // Clear outcomes only after the row reflects them. A lost reply
    // leaves nothing to reapply if the marker is already gone.
    const persist = (next: typeof row) =>
      save(next).pipe(
        Effect.andThen(
          Effect.sync(() => {
            activity.finished.clear();
          })
        )
      );
    const repair =
      row.pending.length === current.pending.length
        ? Effect.void
        : persist(row);
    return { row, now, save: persist, repair };
  });

export const makeCaps = Effect.gen(function* makeCaps() {
  const prices = yield* turnPrices;
  const active = new Map<string, Activity>();
  const activityFor = (key: string) => {
    const activity = active.get(key) ?? {
      lock: Semaphore.makeUnsafe(1),
      day: "",
      live: new Set<string>(),
      finished: new Map<string, "release" | SavedCharge>(),
      nextId: randomUUID(),
    };
    active.set(key, activity);
    return activity;
  };

  const activate = (cap: KeyCap) => {
    const activity = activityFor(keyOf(cap));
    return prepare(cap, activity).pipe(
      Effect.flatMap(({ repair }) => repair),
      Semaphore.withPermit(activity.lock),
      Effect.catchCause(() =>
        Effect.logWarning("The gateway could not recover a daily cap.", {
          label: cap.label,
        })
      )
    );
  };

  const reserve = (cap: KeyCap) => {
    const key = keyOf(cap);
    const activity = activityFor(key);
    return Effect.gen(function* admit() {
      const { row, now, save, repair } = yield* prepare(cap, activity);
      const { day, tally, pending } = row;
      const limit = reached(cap, tally, pending.length);
      if (limit !== undefined) {
        yield* repair;
        yield* Effect.logInfo("A daily client cap was reached.", {
          label: cap.label,
        });
        return exhausted(limit, resetAt(day, cap.timeZone), now);
      }

      // Keep the deadline for older readers. Age alone cannot settle a live turn.
      const { streamTotalMinutes } = yield* settings.get;
      // Reuse this id until the write is acknowledged. While it is still
      // nextId, no request with this reservation has reached the proxy.
      const id = activity.nextId;
      const expiresAt = now + (streamTotalMinutes + 3) * 60_000;
      yield* save({ day, tally, pending: [...pending, { id, expiresAt }] });
      activity.day = day;
      activity.nextId = randomUUID();
      activity.live.add(id);

      const update = (action: MarkerUpdate) =>
        Effect.gen(function* write() {
          if (activity.day !== day) {
            return;
          }
          if (action === "release" || "commit" in action) {
            activity.live.delete(id);
            activity.finished.set(
              id,
              action === "release" ? action : action.commit
            );
          }
          yield* updateMarker(key, day, id, action);
          activity.finished.delete(id);
        }).pipe(Semaphore.withPermit(activity.lock));

      const checkpoint = (charge: SavedCharge) =>
        update({ save: charge }).pipe(
          Effect.catchCause(() =>
            Effect.logWarning(
              "The gateway could not save a pending cap charge.",
              {
                label: cap.label,
              }
            )
          )
        );

      const finish = (
        facts?: TurnFacts,
        bound: UsageBound = {},
        record?: (turn: TurnFacts) => void
      ) =>
        Effect.gen(function* settle() {
          if (facts === undefined) {
            yield* update("release");
            return;
          }
          // Preserve reported counts even if a cold catalogue never answers.
          // Never hold the admission lock while waiting for prices.
          const provisional = yield* readTurn(
            facts,
            bound,
            Effect.succeed(undefined)
          );
          yield* checkpoint(chargeOf(provisional));
          const turn = yield* readTurn(facts, bound, prices);
          record?.(turn.facts);
          const charge = chargeOf(turn);
          yield* checkpoint(charge);
          yield* update({ commit: charge });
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
  return Object.assign(reserve, { activate });
});
