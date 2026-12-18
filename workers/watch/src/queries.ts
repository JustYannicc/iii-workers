import { enrollment } from "access/queries";
import { Clock, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
// Private database reads. The calling service verifies the administrator
// before invoking these functions. None is registered on the worker port.
import { privateSql } from "iii-effect-adapters/private-sql";
import { operations } from "ledger/queries";

import { readings } from "./collector.ts";
import { WatchUnavailable } from "./failure.ts";
import { aggregateHistory } from "./history.ts";
import type { EnrollmentTimeline } from "./history.ts";
import { openIncidents } from "./incidents.ts";
import { readPolicy } from "./policy.ts";
import { growthBreach, projectCapacity } from "./projection.ts";
import type { ProjectionInput, ProjectionReplay } from "./projection.ts";
import { readReadiness } from "./readiness.ts";
import { makeReplay } from "./replay.ts";
import { ProjectInput } from "./report.ts";
import type { Status } from "./report.ts";
import { forecast } from "./runway.ts";

const quarter = 900_000;
const day = 86_400_000;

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
  const history = yield* readings(now - 3_720_000, now);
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
  return { status: state, routes: history.at(-1)?.routes ?? [] };
});
export const readStatus = () =>
  snapshot(
    Effect.gen(function* statusWithReadiness() {
      const { status } = yield* latest;
      const readiness = yield* readReadiness;
      return readiness === undefined ? status : { ...status, readiness };
    })
  ).pipe(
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

export const plan = (input: ProjectInput) =>
  Effect.gen(function* buildProjection() {
    const { teamSizes } =
      yield* Schema.decodeUnknownEffect(ProjectInput)(input);
    const { now, policy, roster, counters, history } = yield* evidence;
    const aggregate = aggregateHistory({
      now,
      periodCount: 4,
      providers: policy.prices,
      timezone: policy.zone,
      weekStartsOn: policy.weekStartsOn,
      otherMonthlyUsd: policy.otherMonthlyUsd,
      enrollment: roster,
      operations: counters,
      readings: history,
    });
    const checks = new Map<string, ProjectionReplay>();
    const providers = aggregate.providers.map((provider) => {
      const start = aggregate.periods.find(
        (p) => p.providers[provider.provider]?.complete === true
      )?.from;
      if (start === undefined) {
        return { ...provider, unknownLimit: true };
      }
      const samples = history.filter(
        (row) => row.at >= start && row.at <= aggregate.currentWeek.from
      );
      const reference = policy.prices.find(
        (p) => p.provider === provider.provider
      )?.equivalentAccount;
      const eligible =
        history
          .at(-1)
          ?.routes.some(
            (r) =>
              r.provider === provider.provider &&
              r.account === reference &&
              r.billing === "quota" &&
              r.healthy &&
              r.connected
          ) === true;
      const replay = makeReplay(
        provider,
        samples,
        enrolledAt(roster),
        eligible ? reference : undefined,
        history.at(-1)
      );
      if (!replay) {
        return { ...provider, unknownLimit: true };
      }
      checks.set(provider.provider, replay);
      return provider;
    });
    const request: ProjectionInput = {
      asOf: history.at(-1)?.at ?? null,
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
