import { Clock, Effect, Schema } from "effect";
import { SqlClient, SqlError } from "effect/sql";
import { privateSql } from "iii-effect-adapters/private-sql";

import { readings } from "./collector.ts";
import type { RecordedMinute } from "./contracts.ts";
import { WatchUnavailable } from "./failure.ts";
import { gaugeView } from "./gauge-projection.ts";
import { aggregateHistory, currentHistory } from "./history.ts";
import type { EnrollmentTimeline } from "./history.ts";
import { openIncidents } from "./incidents.ts";
import { monitorReadings } from "./monitor-readings.ts";
import { boundary, firstClose, minute } from "./page-quarters.ts";
import { compatibleInventory, freshAtClose } from "./planning-cutoff.ts";
import { planningEvidence, PlanTimeout } from "./planning-inputs.ts";
import { growthBreach, projectCapacity } from "./projection.ts";
import type { ProjectionInput, ProjectionReplay } from "./projection.ts";
import { DEFAULT_MAX_SAMPLE_GAP_MS } from "./readings.ts";
import { makeReplay } from "./replay.ts";
import { ProjectInput } from "./report.ts";
import type { InventoryInput } from "./scheduled-inventory.ts";

const snapshot = <A, E>(read: Effect.Effect<A, E, SqlClient.SqlClient>) =>
  Effect.gen(function* consistentRead() {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql.withTransaction(
      sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY`.pipe(
        Effect.andThen(read)
      )
    );
  });

type View = "scheduled" | "latest";

// Both scheduled reads treat failed regular captures as missed ticks
// while the last measured minute is fresh. Its timestamp still fences
// recovery. Reports and stored history keep every failed capture.
const forView = (
  samples: readonly (typeof RecordedMinute.Type)[],
  now: number,
  view: View
) => {
  if (
    view !== "scheduled" ||
    samples.findLast((row) => row.regular === true)?.unavailable !== true
  ) {
    return samples;
  }
  const last = samples.findLast(
    (row) => row.regular === true && row.unavailable !== true
  );
  if (
    !last ||
    now - last.at >= DEFAULT_MAX_SAMPLE_GAP_MS ||
    !last.routes.some((route) => route.unavailable !== true)
  ) {
    return samples;
  }
  return samples.filter(
    (row) =>
      row.at <= last.at || row.regular !== true || row.unavailable !== true
  );
};

export const latestForMonitor = (
  expected?: InventoryInput,
  view: View = "latest",
  cutoff?: number
) =>
  Effect.gen(function* inspectCapacity() {
    const now = cutoff ?? (yield* Clock.currentTimeMillis);
    // Keep a full hour of burn history even for the oldest fresh capture.
    const samples = yield* readings(
      now - 60 * minute - DEFAULT_MAX_SAMPLE_GAP_MS,
      now
    );
    const incidents = yield* openIncidents;
    const through =
      expected && "declarations" in expected
        ? yield* Clock.currentTimeMillis
        : now;
    return monitorReadings(
      forView(samples, through, view),
      now,
      expected,
      incidents,
      through
    );
  });

export const latest = latestForMonitor();

const scheduledHistory = (from: number, now: number) =>
  Effect.gen(function* loadHistory() {
    // Extra quota samples can inform replay but cannot advance the monitor.
    const samples = yield* readings(from, now);
    const scheduled = samples.filter((sample) => sample.regular === true);
    return scheduled.length > 0
      ? scheduled
      : samples.filter((sample) => sample.regular === undefined);
  });

// Admission probes can depend on restricted balances and task replacement.
// Reading the operational history is not part of a status request.
const statusSnapshot = <A, E>(read: Effect.Effect<A, E, SqlClient.SqlClient>) =>
  snapshot(read).pipe(
    privateSql,
    Effect.mapError(
      () => new WatchUnavailable({ message: "Provider status unavailable" })
    )
  );

// The admin read keeps the full forecast and incident timestamps.
export const readStatus = () =>
  statusSnapshot(latest.pipe(Effect.map(({ status }) => status)));

// Read at most 48 hours of closing minutes and the fresh live
// inventory from one snapshot. The two ranges never overlap.
export const readPageStatus = () =>
  statusSnapshot(
    Effect.gen(function* loadPage() {
      const now = yield* Clock.currentTimeMillis;
      const recent = now - DEFAULT_MAX_SAMPLE_GAP_MS + 1;
      const live = yield* scheduledHistory(recent, now);
      const latestSuccess = live.findLast((row) => row.unavailable !== true);
      if (!latestSuccess || latestSuccess.routes.length === 0) {
        return { history: live, now, incidents: yield* openIncidents };
      }
      const earlier = yield* readings(
        firstClose(now) - minute + 1,
        Math.min(recent - 1, boundary(now)),
        "closes"
      );
      const history = [
        ...earlier.filter((row) => row.regular === true),
        ...live,
      ];
      return { history, now, incidents: yield* openIncidents };
    })
  );

export interface PlanningCutoff {
  readonly through: number;
  readonly capture: number | null;
}

const enrolledAt = (roster: EnrollmentTimeline) => (at: number) => {
  let total = 0;
  for (const row of roster.intervals) {
    if (row.from <= at && (row.to === null || row.to > at)) {
      total += row.enrolled;
    }
  }
  return total;
};

const prepare = (
  input: ProjectInput,
  view: View | "gauges",
  cutoffForTick?: PlanningCutoff
) =>
  Effect.gen(function* buildProjection() {
    const { teamSizes } =
      yield* Schema.decodeUnknownEffect(ProjectInput)(input);
    const {
      now,
      policy,
      roster,
      counters,
      history: recorded,
    } = yield* snapshot(planningEvidence(cutoffForTick?.through));
    // A failed regular capture hides the gauge even when the monitor
    // can still use the preceding minute. Extra samples only aid replay.
    const gauge = view === "gauges";
    const selected = gauge
      ? recorded.slice(
          0,
          recorded.findLastIndex((row) => row.regular === true) + 1
        )
      : forView(recorded, now, view);
    // A late commit can appear even below the original time bound.
    // It cannot supply reserve or budget evidence for another capture.
    if (cutoffForTick && cutoffForTick.capture !== null) {
      const latestCapture =
        selected.findLast((row) => row.regular === true) ??
        selected.findLast((row) => row.regular === undefined);
      if (latestCapture?.at !== cutoffForTick.capture) {
        return yield* new WatchUnavailable({
          message: "Projection unavailable",
        });
      }
    }
    // An extra sample after the tick's regular capture can aid a later
    // replay. It cannot replace the inventory that earned this observation.
    const capture = cutoffForTick?.capture;
    const history =
      capture === undefined ||
      capture === null ||
      selected.at(-1)?.at === capture
        ? selected
        : selected.filter((row) => row.at <= capture);
    const options = {
      now,
      periodCount: 4,
      sinceLastGap: gauge,
      providers: policy.prices,
      timezone: policy.zone,
      weekStartsOn: policy.weekStartsOn,
      otherMonthlyUsd: policy.otherMonthlyUsd,
      enrollment: roster,
      operations: counters,
    };
    // Keep current inventory, enrollment and pricing. Compute demand only
    // from closed readings: a quota cycle can span the week boundary and
    // otherwise spread the next debit back across the last minute.
    const aggregate = currentHistory({ ...options, readings: history });
    const cutoff = aggregate.currentWeek.from;
    const closed = history.filter((row) => row.at < cutoff);
    const training = aggregateHistory({ ...options, readings: closed });
    const inventoryNow = history.at(-1);
    const end = closed.at(-1);
    const checks = new Map<string, ProjectionReplay>();
    const providers = aggregate.providers.map((current) => {
      const prior = training.providers.find(
        (p) => p.provider === current.provider
      );
      const start = prior && training.periods.at(-prior.periods.length)?.from;
      // Check the source timestamps as well as the poll. A window may
      // reset exactly at the cutoff, but its observation must still be fresh.
      if (
        !inventoryNow ||
        !end ||
        !prior ||
        !prior.periods.length ||
        start === undefined ||
        current.stale ||
        prior.unknownLimit ||
        prior.resetsAmbiguous ||
        prior.periods.some((period) => !period.complete) ||
        !freshAtClose(current.provider, end, cutoff)
      ) {
        return { ...current, periods: [], unknownLimit: true };
      }
      const provider = { ...current, periods: prior.periods };
      const replaySamples = closed.filter((row) => row.at >= start);
      const reference = policy.prices.find(
        (p) => p.provider === provider.provider
      )?.equivalentAccount;
      const eligible = inventoryNow.routes.some(
        (r) =>
          r.provider === provider.provider &&
          r.account === reference &&
          r.billing === "quota" &&
          r.healthy &&
          r.connected
      );
      const template = eligible ? reference : undefined;
      if (
        !compatibleInventory(
          provider.provider,
          end,
          history[closed.length],
          inventoryNow,
          template
        )
      ) {
        return { ...provider, unknownLimit: true };
      }
      const replay = makeReplay(
        provider,
        replaySamples,
        enrolledAt(roster),
        template,
        inventoryNow,
        gauge ? start : undefined
      );
      if (!replay) {
        return { ...provider, unknownLimit: true };
      }
      checks.set(provider.provider, replay);
      return provider;
    });
    const request: ProjectionInput = {
      asOf: inventoryNow?.at ?? null,
      enrolled: aggregate.currentEnrolled,
      reserve: policy.reserve,
      otherMonthlyUsd: aggregate.otherMonthlyUsd,
      teamSizes,
      providers,
    };
    const verify: ProjectionReplay = (trial) =>
      checks.get(trial.provider)?.(trial) ?? {
        feasible: false,
        weeklyGap: 0,
        peakGap: 0,
        bindingAt: null,
      };
    return { request, verify, inventoryNow, now };
  });

export const readGauges = prepare({ teamSizes: [] }, "gauges").pipe(
  Effect.map(gaugeView),
  Effect.mapError((failure) =>
    failure instanceof PlanTimeout ||
    (SqlError.isSqlError(failure) &&
      failure.reason._tag === "StatementTimeoutError")
      ? new PlanTimeout()
      : new WatchUnavailable({ message: "Projection unavailable" })
  ),
  privateSql
);

export const plan = (
  input: ProjectInput,
  view: View = "latest",
  cutoff?: PlanningCutoff
) =>
  Effect.gen(function* buildPlan() {
    const { request, verify } = yield* prepare(input, view, cutoff);
    const { providers } = request;
    const projection = projectCapacity(request, verify);
    const breaches = new Set(
      providers.flatMap(({ provider }) =>
        growthBreach(request, provider, verify)?.breach === true
          ? [provider]
          : []
      )
    );
    return { projection, breaches };
  });
export const readProject = (input: ProjectInput) =>
  plan(input).pipe(
    Effect.map((row) => row.projection),
    privateSql,
    Effect.mapError(
      () => new WatchUnavailable({ message: "Projection unavailable" })
    )
  );
