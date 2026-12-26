import { Clock, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { EvlogLogger } from "iii-effect";
import { fenced } from "iii-effect-adapters/generation";
import type { Generation } from "iii-effect-adapters/generation";
import { privateSql } from "iii-effect-adapters/private-sql";
import { schedule } from "iii-effect-adapters/schedule";
import { operations } from "ledger/queries";

import { alerts, pausedRecoveries, timeAlerts } from "./alarms.ts";
import type { HealthSample } from "./alarms.ts";
import { aliases } from "./aliases.ts";
import { expire } from "./collector.ts";
import { queueWeek } from "./digest.ts";
import { bindDestination } from "./dispatch.ts";
import { isInvalidCapture } from "./failure.ts";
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
import { monitorHealth } from "./monitor-health.ts";
import type { MonitorRead } from "./monitor-plan.ts";
import { unverifiedReadings } from "./monitor-readings.ts";
import { sampleCapacity } from "./monitor-sample.ts";
import { Publishing } from "./notice.ts";
import type { Target } from "./notice.ts";
import { PlanTimeout } from "./planning-inputs.ts";
import { planningPressure } from "./planning-pressure.ts";
import { initializePolicy, savePolicy } from "./policy.ts";
import type { PolicyValues } from "./policy.ts";
import { exceedsFailureRate } from "./projection.ts";
import { plan } from "./queries.ts";
import { collectReadiness, initializeReadiness } from "./readiness.ts";
import { DEFAULT_MAX_SAMPLE_GAP_MS } from "./readings.ts";
import { whenSamplingExpected, inactiveSampling } from "./sampling-mode.ts";
import type { InventoryInput } from "./scheduled-inventory.ts";
import { settings } from "./settings.ts";
import { PlanTooLarge } from "./stored-reading.ts";
import { checkUsageSeals } from "./usage-seals.ts";

const minute = 60_000;
const day = 1440 * minute;
const quarter = 15 * minute;
export interface Monitor {
  readonly token: Generation;
  readonly readPlan?: MonitorRead;
  readonly planning?: ReturnType<typeof planningPressure>;
  readonly policy: Omit<PolicyValues, "reserve" | "failureRate">;
  readonly healthFile: string;
  readonly availabilityFile?: string | undefined;
  readonly delivery: Target | null;
  readonly observe?: ((sample: HealthSample) => void) | undefined;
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

const emptyPlan = {
  projection: { asOf: null, enrolled: null, stages: [] },
  breaches: new Set<string>(),
};

const evaluateMinute = (
  config: Monitor,
  now: number,
  report: ReturnType<typeof monitorHealth>["report"],
  pressure: ReturnType<typeof planningPressure>
) =>
  Effect.gen(function* checkReadings() {
    const log = yield* EvlogLogger;
    const { token } = config;
    const names = yield* aliases;
    const { reserve, failureRate, retentionDays } = yield* settings.get;
    const at = Math.floor(now / minute) * minute;
    yield* collectReadiness(token, config.availabilityFile, retentionDays);
    const policy = { ...config.policy, reserve, failureRate };
    yield* fenced(token, savePolicy(policy));
    const finish = Effect.gen(function* maintainHistory() {
      if (config.delivery) {
        yield* queueWeek(token, config.delivery, policy.zone, now);
      }
      yield* fenced(token, expire(now - retentionDays * day));
    });
    const mode = yield* inactiveSampling(token);
    if (mode) {
      // A running monitor is not a successful quota capture. Do not plan,
      // advance the quota clock or replay a previous generation's rows.
      pressure.off(now);
      yield* report({ checkedAt: now, healthy: true, mode });
      yield* checkUsageSeals(token, at, config.delivery !== null);
      yield* finish;
      return true;
    }
    const {
      status,
      planningWarning,
      planningInventory,
      unconfirmed,
      writerSilent,
      routes,
      current,
      input,
      expected,
      missing,
      cutoff,
      healthy,
    } = yield* sampleCapacity(config, now);
    pressure.inventory(now, planningInventory);
    yield* report({ checkedAt: now, healthy });
    if (planningWarning !== null) {
      log.set({ planningWarning });
    }

    const failures = yield* failuresAt(now, failureRate).pipe(
      Effect.orElseSucceed(() => null)
    );
    if (!missing && !writerSilent && failures !== null) {
      yield* checkUsageSeals(token, at, config.delivery !== null);
    }
    const read = Effect.gen(function* readScheduledPlan() {
      if (config.readPlan) {
        return yield* config.readPlan(policy.annualLimit, cutoff, (timing) => {
          pressure.record(now, timing);
        });
      }
      return yield* plan({ teamSizes: [] }, "scheduled", cutoff);
    });
    const forecast = yield* read.pipe(
      Effect.catch((error) => {
        if (isInvalidCapture(error)) {
          log.set({ planningFailure: "invalid_watch_capture" });
        }
        if (error instanceof PlanTooLarge) {
          log.set({ planningFailure: "size_limit" });
          if (error.limit) {
            log.set({ planningLimit: error.limit });
          }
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
    const signals: Signal[] = alerts(evidence).filter(
      (s) => s.kind !== "readings" || !unconfirmed.has(s.provider)
    );
    const connected = new Set<string>();
    // Disconnected by an administrator on purpose: one audit record, then
    // quiet. No disconnect alarm, and an earlier one closes without a notice.
    const withdrawn = new Set<string>();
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
      if (first.hold) {
        if (first.hold.kind === "admin_disconnected") {
          withdrawn.add(key);
        } else if (
          first.hold.kind === "needs_reconciliation" &&
          first.hold.occurrence !== undefined
        ) {
          signals.push({
            provider: first.provider,
            kind: "disconnected",
            key,
            severity: "critical",
            occurrence: first.hold.occurrence,
            details:
              "Credential renewal was interrupted. Disconnect it with pools admin disconnect, then sign in again.",
          });
        }
      } else if (group.some((r) => r.connected)) {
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
    yield* whenSamplingExpected(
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
          withdrawn,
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
    yield* finish;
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
    return forecast !== emptyPlan && failures !== null;
  });

export const checkMinute = (config: Monitor) => {
  const pressure = config.planning ?? planningPressure();
  const health = monitorHealth(config, pressure);
  const sampleOnly = (now: number) =>
    Effect.gen(function* overlappingMinute() {
      const log = yield* EvlogLogger;
      log.set({ watch: { skipped: "previous run still running" } });
      const mode = yield* inactiveSampling(config.token);
      if (mode) {
        pressure.off(now);
        yield* health.report({ checkedAt: now, healthy: true, mode });
      } else {
        const { healthy, planningInventory } = yield* sampleCapacity(
          config,
          now
        );
        pressure.inventory(now, planningInventory);
        yield* health.report({ checkedAt: now, healthy });
      }
      return false;
    });
  return Effect.acquireUseRelease(
    Clock.currentTimeMillis.pipe(
      Effect.map((now) => {
        pressure.begin(now);
        return { now, overlap: health.begin() };
      })
    ),
    ({ now, overlap }) =>
      overlap
        ? sampleOnly(now)
        : evaluateMinute(config, now, health.report, pressure),
    ({ overlap }, exit) => health.finish(overlap, exit)
  ).pipe(Effect.asVoid);
};

class CheckFailed extends Schema.TaggedError<CheckFailed>()(
  "CheckFailed",
  {}
) {}
export const monitor = (
  config: Monitor & { readonly readPlan: MonitorRead }
) => {
  const tick = checkMinute(config);
  return schedule(
    {
      id: "watch::sample",
      cron: "15 * * * * *",
      manual: "refuse",
      // Watch skips the second evaluation but still owes a fresh heartbeat.
      overlap: "allow",
      error: CheckFailed,
      description:
        "Evaluate private quota readings, publish health and record incidents.",
    },
    () =>
      tick.pipe(
        privateSql,
        Effect.catchCause(() => Effect.fail(new CheckFailed()))
      )
  ).layer;
};
