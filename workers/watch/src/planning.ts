import { Schema } from "effect";

import { aggregateHistory } from "./history.ts";
import type { EnrollmentTimeline, OperationalBucket } from "./history.ts";
import {
  compatibleInventory,
  freshAtClose,
  planSignature,
} from "./planning-cutoff.ts";
import type { PolicyValues } from "./policy.ts";
import { growthBreach, projectCapacity } from "./projection.ts";
import type { ProjectionInput, ProjectionReplay } from "./projection.ts";
import { replayPosition } from "./reading-order.ts";
import type { Reading } from "./readings.ts";
import { makeCoincidentReplay } from "./replay.ts";
import { ProjectInput } from "./report.ts";

export interface Evidence {
  readonly now: number;
  readonly roster: EnrollmentTimeline;
  readonly counters: readonly OperationalBucket[];
  readonly history: readonly Reading[];
  readonly policy: PolicyValues;
}

// Match the collector's timestamp key. Conflicting copies are not a
// trustworthy measurement and must never become a purchase estimate.
export const orderedReadings = (input: readonly Reading[]) => {
  const history: Reading[] = [];
  let conflict = false;
  for (const row of input.toSorted((a, b) => a.at - b.at)) {
    if (
      row.unavailable === true ||
      row.routes.some((route) => route.unavailable === true)
    ) {
      conflict = true;
    }
    const last = history.at(-1);
    if (last?.at === row.at) {
      conflict ||=
        JSON.stringify(last.routes) !== JSON.stringify(row.routes) ||
        last.routes.some((route, i) => {
          const other = row.routes[i];
          return !other || replayPosition(route) !== replayPosition(other);
        });
    } else {
      history.push(row);
    }
  }
  return { history, conflict };
};

export const enrolledAt = (roster: EnrollmentTimeline) => (at: number) => {
  let total = 0;
  for (const row of roster.intervals) {
    if (row.from <= at && (row.to === null || row.to > at)) {
      total += row.enrolled;
    }
  }
  return total;
};

export { planSignature } from "./planning-cutoff.ts";

const comparableInventory = (
  samples: readonly Reading[],
  current: Reading,
  provider: string,
  reference: string | undefined
) => {
  const inventory = Map.groupBy(
    current.routes.filter((r) => r.provider === provider),
    (r) => r.account
  );
  const template =
    reference === undefined ? undefined : inventory.get(reference);
  const expected = template ? planSignature(template) : undefined;
  const needed = new Set<string>();
  for (const row of samples) {
    const present = new Set<string>();
    for (const route of row.routes) {
      if (route.provider !== provider) {
        continue;
      }
      if (!route.connected || !route.healthy) {
        return false;
      }
      present.add(route.account);
    }
    if (present.size < inventory.size) {
      if (reference === undefined || !present.has(reference)) {
        return false;
      }
      for (const account of inventory.keys()) {
        if (!present.has(account)) {
          needed.add(account);
        }
      }
    }
  }
  for (const account of needed) {
    const routes = inventory.get(account);
    if (!routes || planSignature(routes) !== expected) {
      return false;
    }
  }
  return true;
};

// Internal stress calculation over synthetic evidence. Never feed this
// result to the report reader, monitor or notification queue.
export const planWithHistory = (
  evidence: Evidence,
  additions: readonly number[]
) => {
  const { teamSizes } = Schema.decodeUnknownSync(ProjectInput)({
    teamSizes: additions,
  });
  const { now, policy, roster, counters } = evidence;
  const { history, conflict } = orderedReadings(
    evidence.history.filter((row) => row.at <= now)
  );
  const aggregate = aggregateHistory({
    now,
    periodCount: 4,
    coincident: true,
    providers: policy.prices,
    timezone: policy.zone,
    weekStartsOn: policy.weekStartsOn,
    otherMonthlyUsd: policy.otherMonthlyUsd,
    enrollment: roster,
    operations: counters,
    readings: history,
  });
  const cutoff = aggregate.currentWeek.from;
  const opening = history.find((row) => row.at >= cutoff);
  const checks = new Map<string, ProjectionReplay>();
  const providers = aggregate.providers.map((provider) => {
    const start = aggregate.periods.at(-provider.periods.length)?.from;
    const last = history.at(-1);
    const withheld = { ...provider, periods: [], unknownLimit: true };
    if (
      start === undefined ||
      !last ||
      conflict ||
      provider.paid === 0 ||
      provider.stale ||
      provider.resetsAmbiguous ||
      provider.blockedWorkUnquantified ||
      provider.unknownLimit ||
      provider.periods.length < 2 ||
      provider.periods.some((period) => !period.complete)
    ) {
      return withheld;
    }
    // The boundary sample supplies today's inventory. It cannot contribute
    // work or a new route to a completed week.
    const samples = history.filter((row) => row.at >= start && row.at < cutoff);
    const end = samples.at(-1);
    if (!end || !freshAtClose(provider.provider, end, cutoff)) {
      return withheld;
    }
    const reference = policy.prices.find(
      (p) => p.provider === provider.provider
    )?.equivalentAccount;
    const eligible = last.routes.some(
      (r) =>
        r.provider === provider.provider &&
        r.account === reference &&
        r.billing === "quota" &&
        r.healthy &&
        r.connected
    );
    const template = eligible ? reference : undefined;
    if (
      !compatibleInventory(provider.provider, end, opening, last, template) ||
      !comparableInventory(samples, last, provider.provider, template)
    ) {
      return withheld;
    }
    const replay = makeCoincidentReplay(
      provider,
      samples,
      enrolledAt(roster),
      template,
      last
    );
    if (!replay) {
      return withheld;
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
      growthBreach(request, provider, verify)?.breach === true ? [provider] : []
    )
  );
  return { projection, breaches, aggregate };
};

export const buildPlan = (evidence: Evidence, additions: readonly number[]) => {
  const { projection, breaches } = planWithHistory(evidence, additions);
  return { projection, breaches };
};
