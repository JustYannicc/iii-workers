import { randomUUID } from "node:crypto";

import { Clock, Effect, Layer, Option } from "effect";
import { SqlClient } from "effect/sql";
import { CurrentInvocation } from "iii-effect";
import { check, fenced, LeaseLost } from "iii-effect-adapters/generation";
import type { Generation } from "iii-effect-adapters/generation";
import { privateSql } from "iii-effect-adapters/private-sql";

import type { HealthSample } from "./alarms.ts";
import { heartbeat } from "./alarms.ts";
import { aliases } from "./aliases.ts";
import { lockDestination } from "./delivery-gate.ts";
import { deliver, digestActions, subjectOf } from "./delivery.ts";
import type { Target } from "./notice.ts";
import { acknowledge, claim } from "./outbox.ts";
import type { Delivery, DeliveryResult } from "./outbox.ts";
import { unchangedEvidence } from "./weekly-actions.ts";
import type { WeeklyEvidence } from "./weekly-actions.ts";

const nowMs = Effect.gen(function* databaseClock() {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{
    at: number;
  }>`SELECT floor(extract(epoch FROM clock_timestamp())*1000)::float8 AS at`;
  if (!row || !Number.isSafeInteger(row.at)) {
    return yield* new LeaseLost();
  }
  return row.at;
});

// Never redirect an existing queue, including live threads after a restart.
export const bindDestination = (target: Target) =>
  Effect.gen(function* bind() {
    const sql = yield* SqlClient.SqlClient;
    const names = yield* aliases;
    const pin = `notice:${names.policy(
      "destination",
      JSON.stringify([target.functionId, target.channel])
    )}`;
    yield* lockDestination;
    const prior = yield* sql<{
      version: string;
    }>`SELECT version FROM watch_migrations WHERE version LIKE 'notice:%'`;
    if (prior.length === 0) {
      if (
        (yield* sql`SELECT 1 FROM watch_outbox WHERE dedupe_key LIKE 'notice:%' LIMIT 1`)
          .length
      ) {
        return yield* new LeaseLost();
      }
      yield* sql`INSERT INTO watch_migrations(version) VALUES (${pin})`;
    } else if (prior.length !== 1 || prior[0]?.version !== pin) {
      return yield* new LeaseLost();
    }
  });

const take = (token: Generation) =>
  fenced(
    token,
    Effect.gen(function* lease() {
      yield* lockDestination;
      return yield* claim({
        notices: true,
        owner: randomUUID(),
        leaseMs: 30_000,
        now: yield* nowMs,
      });
    })
  );

// Count waits against both leases. A delayed database reply cannot extend
// the five seconds available to the receiver.
export const authorized = (
  token: Generation,
  item: Delivery,
  current?: WeeklyEvidence
) =>
  Effect.gen(function* beforeCall() {
    const sql = yield* SqlClient.SqlClient;
    const deadline = performance.now() + 1000;
    const unchanged = current
      ? unchangedEvidence(sql, current, yield* Clock.currentTimeMillis)
      : sql`true`;
    const rows = yield* sql<{
      unchanged: boolean;
    }>`SELECT ${unchanged} AS unchanged FROM watch_outbox o, pool_leases l
        WHERE l.pool=${token.pool} AND l.owner=${token.owner}
          AND l.generation=${token.generation}::bigint
          AND l.expires_at>clock_timestamp()+interval '6500 milliseconds'
          AND o.delivery_id=${item.eventId} AND o.status='claimed'
          AND o.lease_owner=${item.owner} AND o.attempts=${item.attempt}
          AND o.lease_until>extract(epoch FROM clock_timestamp())*1000+6500
        FOR KEY SHARE OF l FOR SHARE OF o`;
    if (rows.length !== 1 || performance.now() >= deadline) {
      return yield* new LeaseLost();
    }
    return rows[0]?.unchanged === true;
  }).pipe(Effect.timeout(1000));

export const settle = (
  token: Generation,
  item: Delivery,
  result: DeliveryResult
) =>
  fenced(
    token,
    Effect.gen(function* finish() {
      const sql = yield* SqlClient.SqlClient;
      yield* lockDestination;
      yield* sql`SELECT 1 FROM watch_outbox WHERE delivery_id=${item.eventId} FOR UPDATE`;
      const now = yield* nowMs;
      const accepted = yield* acknowledge({ ...item, now, result });
      if (accepted && item.incidentId !== null && result.kind === "sent") {
        yield* sql`UPDATE watch_incidents SET last_notified_at=GREATEST(last_notified_at,${now})
        WHERE incident_id=${item.incidentId}`;
      }
      if (accepted && (yield* nowMs) >= item.leaseUntil) {
        return yield* new LeaseLost();
      }
      return accepted;
    })
  );

export const dispatchOne = (
  token: Generation,
  target: Target,
  stopping?: AbortSignal
) =>
  Effect.gen(function* dispatch() {
    const sql = yield* SqlClient.SqlClient;
    if (
      sql.driver !== "pg" ||
      (yield* CurrentInvocation) !== undefined ||
      Option.isSome(yield* Effect.serviceOption(sql.transactionService))
    ) {
      return yield* new LeaseLost();
    }
    const stopped = () => stopping?.aborted === true;
    if (stopped()) {
      return;
    }
    const item = yield* take(token);
    if (!item || stopped()) {
      return;
    }
    const about = yield* subjectOf(item);
    const current =
      item.kind === "digest"
        ? yield* Effect.option(digestActions(target))
        : Option.some(undefined);
    if (
      Option.isNone(current) ||
      !(yield* authorized(token, item, current.value))
    ) {
      yield* settle(token, item, { kind: "failed", failure: "transient" });
      return;
    }
    // The claim may have committed while TERM was pending. Leave it for
    // lease recovery instead of dispatching after the generation stops.
    if (stopped()) {
      return;
    }
    const result = yield* deliver(
      item,
      target,
      about,
      current.value?.current,
      stopping
    );
    yield* settle(token, item, result);
  }).pipe(privateSql);

export const deliveryFailed = Effect.gen(function* inspect() {
  const sql = yield* SqlClient.SqlClient;
  const now = yield* nowMs;
  const rows =
    yield* sql`SELECT 1 FROM watch_outbox WHERE dedupe_key LIKE 'notice:%' AND status<>'sent'
    AND (failed_at IS NOT NULL OR status='dead' OR (status='claimed' AND lease_until<=${now})
      OR available_at<=${now - 30_000}) LIMIT 1`;
  return rows.length > 0;
});

// Keep the sampling timestamp even when the sender is still running.
// Neither a stuck destination nor a dead sampler can fake a fresh reading.
export const deliveryService = (
  token: Generation,
  target: Target,
  file: string,
  stopping?: AbortSignal
) => {
  let polled: number;
  const markProgress = Effect.sync(() => {
    polled = performance.now();
  });
  let sample: HealthSample | undefined;
  const send = dispatchOne(token, target, stopping).pipe(
    Effect.tap(markProgress),
    // Swallowed on purpose: failed polls leave the stall timer running so deliveryFailed flags a stuck sender.
    Effect.ignoreCause,
    Effect.andThen(Effect.sleep(1000)),
    Effect.forever,
    Effect.forkScoped,
    Effect.tap((fiber) => {
      if (!stopping) {
        return Effect.void;
      }
      // Also cancel a call still waiting for the engine to know our name.
      const stop = () => {
        fiber.interruptUnsafe();
      };
      return Effect.acquireRelease(
        Effect.sync(() => {
          if (stopping.aborted) {
            stop();
          } else {
            stopping.addEventListener("abort", stop, { once: true });
          }
        }),
        () =>
          Effect.sync(() => {
            stopping.removeEventListener("abort", stop);
          })
      );
    })
  );
  const publish = Effect.gen(function* publishHealth() {
    const current = sample;
    if (!current) {
      return;
    }
    const failed = yield* deliveryFailed.pipe(
      Effect.timeout(1000),
      Effect.catchCause(() => Effect.succeed(true))
    );
    yield* check(token);
    yield* heartbeat(file, {
      ...current,
      deliveryFailed: failed || performance.now() - polled >= 30_000,
    });
  }).pipe(
    privateSql,
    Effect.ignoreCause,
    Effect.andThen(Effect.sleep(5000)),
    Effect.forever,
    Effect.forkScoped
  );
  return {
    layer: Layer.effectDiscard(
      markProgress.pipe(Effect.andThen(Effect.all([send, publish])))
    ),
    observe: (reading: HealthSample) => {
      sample = reading;
    },
  };
};
