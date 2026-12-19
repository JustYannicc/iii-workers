import { enrollment } from "access/queries";
import { Clock, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
// Private database reads. The calling service verifies the administrator
// before invoking these functions. None is registered on the worker port.
import { privateSql } from "iii-effect-adapters/private-sql";
import { operations } from "ledger/queries";

import { nextBoundary } from "./calendar.ts";
import { readings } from "./collector.ts";
import { WatchUnavailable } from "./failure.ts";
import { aggregateHistory } from "./history.ts";
import type { EnrollmentTimeline } from "./history.ts";
import { openIncidents } from "./incidents.ts";
import { planSignature } from "./planning.ts";
import { readPolicy } from "./policy.ts";
import { growthBreach, projectCapacity } from "./projection.ts";
import type { ProjectionInput, ProjectionReplay } from "./projection.ts";
import { consistentScopes, observedInTime } from "./readings.ts";
import type { Reading, WindowReading } from "./readings.ts";
import { makeReplay, routeKey } from "./replay.ts";
import { ProjectInput } from "./report.ts";
import type { Status } from "./report.ts";
import { forecast } from "./runway.ts";

const quarter = 900_000;
const day = 86_400_000;
const freshness = 120_000;

const snapshot = <A, E>(read: Effect.Effect<A, E, SqlClient.SqlClient>) =>
  Effect.gen(function* consistentRead() {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql.withTransaction(
      sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY`.pipe(
        Effect.andThen(read)
      )
    );
  });

export const latest = Effect.gen(function* inspectCapacity() {
  const now = yield* Clock.currentTimeMillis;
  // Extra quota samples can inform replay but cannot advance the monitor.
  const samples = yield* readings(now - 3_720_000, now);
  const scheduled = samples.filter((sample) => sample.regular === true);
  const history =
    scheduled.length > 0
      ? scheduled
      : samples.filter((sample) => sample.regular === undefined);
  const incidents = yield* openIncidents;
  const providers = new Set(
    history.at(-1)?.routes.map((route) => route.provider)
  );
  const state: Status = {
    asOf: history.at(-1)?.at ?? null,
    incidents,
    providers: [...providers].map((provider) => {
      const {
        deficit,
        exhaustionAt,
        healthy,
        nextResetAt,
        paid,
        state: health,
        unit,
      } = forecast(provider, history, now);
      return {
        deficit,
        exhaustionAt,
        healthy,
        nextResetAt,
        paid,
        provider,
        state: health,
        unit,
      };
    }),
  };
  // Missing evidence confirms neither a disconnect nor a recovery.
  const routes =
    history.at(-1)?.routes.filter((route) => route.unavailable !== true) ?? [];
  return { status: state, routes };
});

// Admission probes can depend on restricted balances and task replacement.
// Reading the operational history is not part of a status request.
export const readStatus = () =>
  snapshot(latest.pipe(Effect.map(({ status }) => status))).pipe(
    privateSql,
    Effect.mapError(
      () => new WatchUnavailable({ message: "Provider status unavailable" })
    )
  );

const evidence = snapshot(
  Effect.gen(function* readPlanningEvidence() {
    const now = yield* Clock.currentTimeMillis;
    const to = Math.floor(now / quarter) * quarter;
    const from = to - 36 * day;
    const policy = yield* readPolicy;
    const roster = yield* enrollment({ from, to: now + 1 });
    const counters = yield* operations({ from, to });
    const history = yield* readings(from, now);
    return { now, policy, roster, counters, history };
  })
);

const enrolledAt = (roster: EnrollmentTimeline) => (at: number) => {
  let total = 0;
  for (const row of roster.intervals) {
    if (row.from <= at && (row.to === null || row.to > at)) {
      total += row.enrolled;
    }
  }
  return total;
};

// Only the reset schedule crosses the cutoff. Opening balances can
// change in just one unit and need not form a replayable historical load.
const resetAtOpening = (window: WindowReading, at: number) => {
  const { resetAt, periodMs, cadence, timeZone } = window;
  if (resetAt === null || periodMs === null || periodMs <= 0 || !cadence) {
    return null;
  }
  if (resetAt > at) {
    return resetAt;
  }
  if (cadence === "fixed") {
    const cycles = 1 + Math.floor((at - resetAt) / periodMs);
    return resetAt + cycles * periodMs;
  }
  return nextBoundary(resetAt, cadence, timeZone);
};

// A new account can supply a historical slot only when the configured
// template was present at the close and carries the same plan today.
const compatibleInventory = (
  provider: string,
  closing: Reading,
  opening: Reading | undefined,
  inventoryNow: Reading,
  reference: string | undefined
) => {
  const inventory = (row: Reading) =>
    Map.groupBy(
      row.routes.filter((route) => route.provider === provider),
      (route) => route.account
    );
  const prior = inventory(closing);
  const template = reference === undefined ? undefined : prior.get(reference);
  for (const [account, routes] of inventory(inventoryNow)) {
    const expected = prior.get(account) ?? template;
    if (!expected || planSignature(routes) !== planSignature(expected)) {
      return false;
    }
  }
  if (!opening || opening.at - closing.at >= freshness) {
    return true;
  }
  const routes = opening.routes.filter((r) => r.provider === provider);
  if (
    opening.unavailable === true ||
    !routes.length ||
    !consistentScopes(routes)
  ) {
    return false;
  }
  const openingAccounts = inventory(opening);
  return routes.every((route) => {
    if (
      !route.connected ||
      route.unavailable === true ||
      !observedInTime(route, opening.at, opening.at, freshness)
    ) {
      return false;
    }
    if (!prior.has(route.account)) {
      return (
        template !== undefined &&
        planSignature(openingAccounts.get(route.account) ?? []) ===
          planSignature(template)
      );
    }
    const key = routeKey(route);
    const before = prior.get(route.account)?.find((r) => routeKey(r) === key);
    return (
      before !== undefined &&
      route.windows.every((window) => {
        const last = before.windows.find((w) => w.bucket === window.bucket);
        return (
          last !== undefined &&
          window.resetAt !== null &&
          resetAtOpening(last, opening.at) === window.resetAt
        );
      })
    );
  });
};

export const plan = (input: ProjectInput) =>
  Effect.gen(function* buildProjection() {
    const { teamSizes } =
      yield* Schema.decodeUnknownEffect(ProjectInput)(input);
    const { now, policy, roster, counters, history } = yield* evidence;
    const options = {
      now,
      periodCount: 4,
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
    const aggregate = aggregateHistory({ ...options, readings: history });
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
      // reset exactly at the cutoff, but its age must stay below two minutes.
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
        cutoff - end.at >= freshness ||
        end.routes.some(
          (route) =>
            route.provider === current.provider &&
            !observedInTime(route, end.at, cutoff - 1, freshness - 1)
        )
      ) {
        return { ...current, periods: [], unknownLimit: true };
      }
      const provider = { ...current, periods: prior.periods };
      const samples = closed.filter((row) => row.at >= start);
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
        samples,
        enrolledAt(roster),
        template,
        inventoryNow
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
