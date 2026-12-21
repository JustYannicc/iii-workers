import { Clock, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { EvlogLogger } from "iii-effect";
import { check, fenced } from "iii-effect-adapters/generation";
import type { Generation } from "iii-effect-adapters/generation";
import { privateSql } from "iii-effect-adapters/private-sql";
import { schedule } from "iii-effect-adapters/schedule";
import { operations } from "ledger/queries";

import { alerts, heartbeat, pausedRecoveries, timeAlerts } from "./alarms.ts";
import { aliases } from "./aliases.ts";
import { expire } from "./collector.ts";
import { queueWeek } from "./digest.ts";
import {
  bindDestination,
  deliveryFailed as notificationFailure,
} from "./dispatch.ts";
import {
  evaluate,
  initialize,
  observeLateFailures,
  openIncidents,
} from "./incidents.ts";
import type { Signal } from "./incidents.ts";
import {
  agreeing,
  authorizedInventory,
  initializeInventoryHead,
} from "./inventory-head.ts";
import { PlanTimeout } from "./monitor-plan.ts";
import type { MonitorRead } from "./monitor-plan.ts";
import { inventoryKnown, unverifiedReadings } from "./monitor-readings.ts";
import { Publishing } from "./notice.ts";
import type { Target } from "./notice.ts";
import { initializePolicy, savePolicy } from "./policy.ts";
import type { PolicyValues } from "./policy.ts";
import { exceedsFailureRate } from "./projection.ts";
import { latestForMonitor, plan } from "./queries.ts";
import { collectReadiness, initializeReadiness } from "./readiness.ts";
import { DEFAULT_MAX_SAMPLE_GAP_MS } from "./readings.ts";
import { scopeOf } from "./scheduled-inventory.ts";
import type { InventoryInput } from "./scheduled-inventory.ts";
import { settings } from "./settings.ts";
import { PlanTooLarge } from "./stored-reading.ts";

const minute = 60_000;
const day = 1440 * minute;
const quarter = 15 * minute;
export interface Monitor {
  readonly token: Generation;
  readonly readPlan?: MonitorRead;
  readonly policy: Omit<PolicyValues, "reserve" | "failureRate">;
  readonly healthFile: string;
  readonly availabilityFile?: string | undefined;
  readonly delivery: Target | null;
  readonly observe?:
    | ((sample: { healthy: boolean; checkedAt: number }) => void)
    | undefined;
  readonly inventory?: Effect.Effect<InventoryInput> | undefined;
}

export const setup = (config: Monitor) =>
  fenced(
    config.token,
    Effect.gen(function* createTables() {
      yield* aliases;
      yield* initialize;
      if (config.delivery) {
        yield* bindDestination(config.delivery);
      }
      yield* initializePolicy;
      yield* initializeInventoryHead;
      yield* initializeReadiness(config.token);
    })
  );

const failuresAt = (now: number, threshold: number) =>
  Effect.gen(function* failures() {
    const to = Math.floor(now / quarter) * quarter;
    const rows = yield* operations({ from: to - quarter, to });
    return new Map(
      rows
        .filter((row) => row.requests > 0)
        .map(
          (row) =>
            [
              row.provider,
              exceedsFailureRate(row.failures, row.requests, threshold),
            ] as const
        )
    );
  });

// Missed captures still advance the heartbeat alarm. A second tick observing
// the same capture must never advance warning or recovery streaks.
const advanceCapture = (at: number) =>
  Effect.gen(function* recordCapture() {
    const sql = yield* SqlClient.SqlClient;
    const advanced =
      yield* sql`INSERT INTO watch_evaluation_clock (provider,at_ms) VALUES ('/capture',${at})
      ON CONFLICT (provider) DO UPDATE SET at_ms = excluded.at_ms
      WHERE excluded.at_ms > watch_evaluation_clock.at_ms RETURNING at_ms`;
    return advanced.length > 0;
  });

const outstandingFailure = Effect.gen(function* deliveryAlarm() {
  const sql = yield* SqlClient.SqlClient;
  const failed =
    yield* sql`SELECT 1 FROM watch_outbox WHERE status <> 'sent' AND failed_at IS NOT NULL LIMIT 1`;
  return failed.length > 0;
});

const emptyPlan = {
  projection: { asOf: null, enrolled: null, stages: [] },
  breaches: new Set<string>(),
};

export const checkMinute = (config: Monitor) =>
  Effect.gen(function* checkReadings() {
    const log = yield* EvlogLogger;
    const { token, healthFile } = config;
    const names = yield* aliases;
    const { reserve, failureRate, retentionDays } = yield* settings.get;
    const now = yield* Clock.currentTimeMillis;
    const at = Math.floor(now / minute) * minute;
    yield* collectReadiness(token, config.availabilityFile, retentionDays);
    const policy = { ...config.policy, reserve, failureRate };
    yield* fenced(token, savePolicy(policy));
    // Only the file the inventory head names may count. A restored or
    // superseded file holds its providers like a missing one.
    const input = config.inventory
      ? yield* authorizedInventory(yield* config.inventory)
      : undefined;
    const expected = scopeOf(input);
    const { status, routes, current } = yield* latestForMonitor(
      input,
      "scheduled"
    );
    const missing =
      status.providers.length === 0 ||
      status.asOf === null ||
      now - status.asOf >= DEFAULT_MAX_SAMPLE_GAP_MS;

    yield* check(token);
    const healthy =
      !missing &&
      inventoryKnown(status, expected) &&
      !status.providers.some(
        (p) =>
          p.state === "exhausted" ||
          p.state === "disconnected" ||
          p.state === "stale"
      ) &&
      (!expected ||
        expected.size === 0 ||
        unverifiedReadings(current, input, yield* Clock.currentTimeMillis)
          .size === 0);
    if (!config.delivery) {
      yield* heartbeat(healthFile, {
        checkedAt: now,
        healthy,
        deliveryFailed: yield* outstandingFailure,
      });
    }

    const failures = yield* failuresAt(now, failureRate).pipe(
      Effect.orElseSucceed(() => null)
    );
    const read = Effect.gen(function* readScheduledPlan() {
      if (config.readPlan) {
        return yield* config.readPlan(policy.annualLimit);
      }
      return yield* plan({ teamSizes: [] }, "scheduled");
    });
    const forecast = yield* read.pipe(
      Effect.catch((error) => {
        if (error instanceof PlanTooLarge) {
          log.set({ planningFailure: "size_limit" });
        } else if (error instanceof PlanTimeout) {
          log.set({ planningFailure: "timeout" });
        }
        return Effect.succeed(emptyPlan);
      })
    );
    const evidence = {
      status,
      ...forecast,
      failures,
      missing,
      annualLimit: policy.annualLimit,
    };
    const signals: Signal[] = [...alerts(evidence)];
    const connected = new Set<string>();
    for (const group of Map.groupBy(routes, (r) =>
      JSON.stringify([r.provider, r.account])
    ).values()) {
      const [first] = group;
      if (
        !first ||
        missing ||
        group.some(
          (r) =>
            r.observedAt > now ||
            now - r.observedAt >= DEFAULT_MAX_SAMPLE_GAP_MS
        )
      ) {
        continue;
      }
      const key = names.incident(first.provider, first.account);
      if (group.some((r) => r.connected)) {
        connected.add(key);
      } else {
        signals.push({
          provider: first.provider,
          kind: "disconnected",
          key,
          severity: "critical",
          details: "Check the account connection in Models.",
        });
      }
    }
    const observedProviders = [
      "pool",
      ...status.providers.map((p) => p.provider),
    ];
    yield* fenced(
      token,
      Effect.gen(function* recordObservations() {
        yield* aliases;
        const late = signals.filter(
          (signal) =>
            signal.kind === "failures" &&
            status.providers.some(
              (row) => row.provider === signal.provider && row.state !== "stale"
            )
        );
        const capture = status.asOf;
        if (missing || capture === null || !(yield* advanceCapture(capture))) {
          const elapsed = timeAlerts(signals);
          if (!missing && capture !== null && late.length > 0) {
            yield* observeLateFailures(at, capture, late);
            if (elapsed.length === 0) {
              return yield* openIncidents;
            }
          }
          if (elapsed.length === 0) {
            return status.incidents;
          }
          return yield* evaluate({
            at,
            signals: elapsed,
            observedProviders: [],
            paused: new Map([["pool", new Set(["budget"])]]),
            connected,
          });
        }
        // A delayed check may outlive a counter or its declaration.
        // Only current capacity evidence can raise or clear an alarm.
        // Read the file again and check it against the head under a shared
        // lock, so nothing can supersede it before the credit commits. A
        // publication since the first read counts where it declares the same.
        const recheck = config.inventory
          ? agreeing(input, yield* authorizedInventory(yield* config.inventory))
          : undefined;
        const unverified = unverifiedReadings(
          current,
          recheck,
          expected && expected.size > 0 ? yield* Clock.currentTimeMillis : now
        );
        return yield* evaluate({
          connected,
          at,
          signals: signals.filter(
            (signal) =>
              signal.kind !== "capacity" || !unverified.has(signal.provider)
          ),
          observedProviders,
          failureCaptures: new Map(
            late.map((signal) => [signal.provider, capture] as const)
          ),
          paused: pausedRecoveries({
            ...evidence,
            unverifiedReadings: unverified,
          }),
        });
      }).pipe(
        Effect.provideService(
          Publishing,
          config.delivery
            ? {
                now,
                capture: status.asOf,
                routes,
                projection: forecast.projection,
              }
            : null
        )
      )
    );
    if (config.delivery) {
      yield* queueWeek(token, config.delivery, policy.zone, now);
      yield* check(token);
      if (config.observe) {
        config.observe({ checkedAt: now, healthy });
      } else {
        yield* heartbeat(healthFile, {
          checkedAt: now,
          healthy,
          deliveryFailed: yield* notificationFailure,
        });
      }
    }
    // Any worker can read this event. Open incidents come from Ledger's
    // uncertified failure counts, and `healthy` from stream saturation, so
    // one person's requests can move either. The operator reads both in the
    // heartbeat file and in watch_incidents.
    log.set({
      watch: {
        providers: status.providers.length,
        planningAvailable: forecast !== emptyPlan,
      },
    });
    yield* fenced(token, expire(now - retentionDays * day));
  });

class CheckFailed extends Schema.TaggedError<CheckFailed>()(
  "CheckFailed",
  {}
) {}
export const monitor = (config: Monitor & { readonly readPlan: MonitorRead }) =>
  schedule(
    {
      id: "watch::sample",
      cron: "15 * * * * *",
      manual: "refuse",
      overlap: "skip",
      error: CheckFailed,
      description:
        "Evaluate private quota readings, publish health and record incidents.",
    },
    () =>
      checkMinute(config).pipe(
        privateSql,
        Effect.catchCause(() => Effect.fail(new CheckFailed()))
      )
  ).layer;
