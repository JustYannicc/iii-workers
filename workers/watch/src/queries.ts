import { Clock, Effect, Schema } from "effect";
import { SqlClient, SqlError } from "effect/sql";
import type { PlanningReport } from "health-contract/planning-status";
import { privateSql } from "iii-effect-adapters/private-sql";

import type { ForecastRequest } from "./capacity-forecast.ts";
import { readings } from "./collector.ts";
import type { RecordedMinute } from "./contracts.ts";
import { LONGEST_BETWEEN_MS } from "./ended-limits.ts";
import { WatchUnavailable } from "./failure.ts";
import { gaugeView, reserveByDial } from "./gauge-projection.ts";
import { gaugePlan } from "./gauge-reuse.ts";
import type { GaugePlan } from "./gauge-reuse.ts";
import { openIncidents } from "./incidents.ts";
import { limitSnapshot } from "./live-limits-source.ts";
import { monitorReadings } from "./monitor-readings.ts";
import { boundary, firstClose, minute } from "./page-quarters.ts";
import { planningEvidence, PlanTimeout } from "./planning-inputs.ts";
import { prepareCapacity } from "./prepare-capacity.ts";
import { growthBreach, projectCapacity } from "./projection.ts";
import { DEFAULT_MAX_SAMPLE_GAP_MS } from "./readings.ts";
import { ProjectInput } from "./report.ts";
import type { InventoryInput } from "./scheduled-inventory.ts";

export const snapshot = <A, E>(
  read: Effect.Effect<A, E, SqlClient.SqlClient>
) =>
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

export const readLiveLimits = statusSnapshot(limitSnapshot);

// The admin read keeps the full forecast and incident timestamps.
export const readStatus = (
  localPlanning?: (now: number) => PlanningReport | undefined
) =>
  Effect.gen(function* adminStatus() {
    const status = yield* statusSnapshot(
      latest.pipe(Effect.map((row) => row.status))
    );
    const planning = localPlanning?.(yield* Clock.currentTimeMillis);
    return planning ? { ...status, planning } : status;
  });

// Read at most 48 hours of closing minutes and the fresh live
// inventory from one snapshot. The two ranges never overlap.
export const readPageStatus = () =>
  statusSnapshot(
    Effect.gen(function* loadPage() {
      const now = yield* Clock.currentTimeMillis;
      const fresh = now - DEFAULT_MAX_SAMPLE_GAP_MS + 1;
      const recent = fresh - LONGEST_BETWEEN_MS;
      const live = yield* scheduledHistory(recent, now);
      const latestSuccess = live.findLast(
        (row) => row.at >= fresh && row.unavailable !== true
      );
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

const prepare = (
  input: ForecastRequest,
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
    } = yield* snapshot(
      planningEvidence(cutoffForTick?.through, input.admittedThrough)
    );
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
    if (roster.enrollment !== undefined) {
      return roster;
    }
    const prepared = prepareCapacity(
      { now, policy, roster, counters, history },
      teamSizes,
      gauge,
      input.minimumMode !== undefined
    );
    if (prepared.request.enrolled === null) {
      return { enrollment: "unobserved" } as const;
    }
    return { ...prepared, cutoff: roster.cutoff, policy, roster };
  });

export const readGaugePlan = prepare({ teamSizes: [] }, "gauges").pipe(
  Effect.map((result): GaugePlan => {
    if ("enrollment" in result) {
      return { view: { enrollment: result.enrollment, providers: [] } };
    }
    const view = gaugeView(result);
    const answer =
      result.cutoff !== null &&
      view.providers.some((row) => row.state === "learning")
        ? { ...view, learningSince: result.cutoff }
        : view;
    return gaugePlan(answer, result, result.captured);
  }),
  Effect.mapError((failure) =>
    failure instanceof PlanTimeout ||
    (SqlError.isSqlError(failure) &&
      failure.reason._tag === "StatementTimeoutError")
      ? new PlanTimeout()
      : new WatchUnavailable({ message: "Projection unavailable" })
  ),
  privateSql
);

export const readGauges = readGaugePlan.pipe(Effect.map((row) => row.view));

const buildPlan = (
  input: ForecastRequest,
  view: View | "forecast",
  cutoff?: PlanningCutoff
) =>
  Effect.gen(function* projectSnapshot() {
    const result = yield* prepare(
      input,
      view === "forecast" ? "latest" : view,
      cutoff
    );
    if ("enrollment" in result) {
      return {
        projection: {
          enrollment: result.enrollment,
          asOf: null,
          enrolled: null,
          stages: [],
        },
        belowReserve: [],
        breaches: new Set<string>(),
        nearReserve: [],
      };
    }
    const { request, verify } = result;
    const { providers } = request;
    const projection = projectCapacity(request, verify, input.minimumMode);
    const breaches = new Set<string>();
    const belowReserve: string[] = [];
    const nearReserve: string[] = [];
    if (view !== "forecast") {
      for (const source of providers) {
        const { provider } = source;
        const { below, near } = reserveByDial(request, source, verify);
        if (below) {
          belowReserve.push(provider);
        }
        if (near) {
          nearReserve.push(provider);
        }
        if (growthBreach(request, provider, verify)?.breach === true) {
          breaches.add(provider);
        }
      }
    }
    const learning = projection.stages[0]?.providers.some(
      (row) => row.quality === "learning"
    );
    return {
      projection:
        result.cutoff !== null && learning === true
          ? { ...projection, learningSince: result.cutoff }
          : projection,
      belowReserve,
      breaches,
      nearReserve,
    };
  });
export const plan = (
  input: ProjectInput,
  view: View = "latest",
  cutoff?: PlanningCutoff
) => buildPlan(input, view, cutoff);

export const readProject = (input: ForecastRequest) =>
  buildPlan(input, "forecast").pipe(
    Effect.map((row) => row.projection),
    privateSql,
    Effect.mapError(
      () => new WatchUnavailable({ message: "Projection unavailable" })
    )
  );
