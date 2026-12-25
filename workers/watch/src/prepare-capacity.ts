import { includesProvider, patternOf } from "./capture-format.ts";
import { refusal } from "./claude-inventory.ts";
import { claudePlan } from "./claude-plan.ts";
import { punctualCodex } from "./codex-dates.ts";
import { gaugeSpeed } from "./gauge-speed.ts";
import { aggregateHistory, currentHistory } from "./history.ts";
import type { HistoryAggregate } from "./history.ts";
import { compatibleInventory, freshAtClose } from "./planning-cutoff.ts";
import { enrolledAt } from "./planning.ts";
import type { Evidence } from "./planning.ts";
import type {
  BoundRun,
  ProjectionInput,
  ProjectionReplay,
  ProjectionProvider,
} from "./projection.ts";
import { makeReplay } from "./replay.ts";
import { totalsOnly, unbrokenRuns } from "./unbroken-runs.ts";
import type { UnbrokenRun } from "./unbroken-runs.ts";
import { enoughEnrolled, minimumTemplate } from "./weekly-minimum.ts";

const referenceFor = (
  row: Evidence["history"][number],
  provider: string,
  reference: string | undefined
) =>
  row.routes.some(
    (r) =>
      r.provider === provider &&
      r.account === reference &&
      r.billing === "quota" &&
      r.healthy &&
      r.connected
  )
    ? reference
    : undefined;

const usableWeeks = (prior: ProjectionProvider, named: boolean) =>
  prior.periods.length > 0 &&
  (named || !prior.unknownLimit) &&
  !prior.resetsAmbiguous &&
  prior.periods.every((period) => period.complete);

interface Planned {
  readonly plan: ProjectionProvider;
  readonly replay?: ProjectionReplay;
}

const allQuota = (row: Evidence["history"][number], provider: string) =>
  row.routes.every((r) => r.provider !== provider || r.billing === "quota");

// One run over all expected weeks means no week is missing. Whatever else
// withheld the plan keeps its own reason.
const missesWeek = (runs: readonly UnbrokenRun[], expected: number) =>
  runs[0]?.latest !== true || runs[0].prior.periods.length < expected;

// The gauge, forecast and scheduled monitor use the same verified evidence.
// Only a history without a missing week gives an exact answer. Otherwise
// each unbroken run gives a bound.
export const prepareCapacity = (
  { history: recorded, now, policy, roster, counters }: Evidence,
  teamSizes: readonly number[],
  gauge: boolean,
  minima = false
) => {
  const history = punctualCodex(recorded);
  const deferClaude = history.some(
    (row) => patternOf(row)?.providers.has("claude") === true
  );
  const options = {
    deferredProvider: deferClaude ? ("claude" as const) : undefined,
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
  // Never attribute a delta crossing the first verified count to the new team.
  const closed = history.filter(
    (row) => row.at >= roster.since && row.at < cutoff
  );
  const training = aggregateHistory({ ...options, readings: closed });
  const inventoryNow = history.at(-1);
  const checks = new Map<string, ProjectionReplay>();
  const equivalent = (name: string) =>
    policy.prices.find((p) => p.provider === name)?.equivalentAccount;
  const planWeeks = (
    current: Omit<ProjectionProvider, "periods">,
    weeks: HistoryAggregate,
    to: number,
    bounded: boolean
  ): Planned => {
    const { provider: name } = current;
    const named = deferClaude && name === "claude";
    const prior = weeks.providers.find((p) => p.provider === name);
    const start = prior && weeks.periods.at(-prior.periods.length)?.from;
    const end = closed.findLast((row) => row.at < to);
    // Check the source timestamps as well as the poll. A window may
    // reset exactly at the cutoff, but its observation must still be fresh.
    if (
      !inventoryNow ||
      !end ||
      !prior ||
      !usableWeeks(prior, named) ||
      start === undefined ||
      current.stale ||
      !freshAtClose(name, end, to)
    ) {
      return {
        plan: {
          ...current,
          incomparable: named ? false : current.incomparable,
          periods: [],
          unknownLimit: true,
        },
      };
    }
    const provider = { ...current, periods: prior.periods };
    const replaySamples = closed.filter(
      (row) => row.at >= start && row.at < to
    );
    const template = referenceFor(inventoryNow, name, equivalent(name));
    if (
      !compatibleInventory(
        name,
        end,
        // The totals of closed weeks do not depend on what followed them.
        bounded ? undefined : history.find((row) => row.at >= to),
        inventoryNow,
        template
      )
    ) {
      return {
        plan: {
          ...provider,
          unknownLimit: true,
          ...(named && { unavailableReason: refusal.terms.reason }),
        },
      };
    }
    const verified = (plan: ProjectionProvider) => {
      if (
        (!minima && !plan.blockedWorkUnquantified) ||
        (aggregate.currentEnrolled ?? 0) < 3 ||
        !enoughEnrolled(roster, start, cutoff)
      ) {
        return plan;
      }
      const minimum = minimumTemplate(inventoryNow, name, template, named);
      return {
        ...plan,
        ...(minimum && { minimumTemplate: minimum }),
        ...(plan.blockedWorkUnquantified &&
          (named || name !== "claude") &&
          allQuota(inventoryNow, name) && {
            verifiedEnrollment: true as const,
          }),
      };
    };
    if (named) {
      const { provider: plan, replay } = claudePlan(provider, {
        latest: inventoryNow,
        samples: replaySamples,
        training: weeks,
        roster,
        enrolledAt: enrolledAt(roster),
        template,
        readOn: to < cutoff,
      });
      return replay ? { plan: verified(plan), replay } : { plan };
    }
    const replay = makeReplay(
      provider,
      replaySamples,
      enrolledAt(roster),
      template,
      inventoryNow,
      gauge || bounded ? start : undefined
    );
    return replay
      ? { plan: verified(provider), replay }
      : { plan: { ...provider, unknownLimit: true } };
  };
  const runsOf = unbrokenRuns({ ...options, readings: closed });
  // Every reading of a usable run has today's plan. Take the supply from
  // today's reading alone, so an older plan cannot choose its counters.
  const today = currentHistory({
    ...options,
    readings: inventoryNow ? [inventoryNow] : [],
  });
  // The planner sizes nothing after a bad first reading in this week. A run
  // still has its minimum then, but sends no warning.
  const opensWell = (row: Evidence["history"][number], name: string) => {
    const end = closed.at(-1);
    return (
      end !== undefined &&
      compatibleInventory(
        name,
        end,
        history.find((item) => item.at >= cutoff),
        row,
        referenceFor(row, name, equivalent(name))
      )
    );
  };
  const boundsFor = (name: string): readonly BoundRun[] => {
    const current = today.providers.find((p) => p.provider === name);
    if (
      !current ||
      !inventoryNow ||
      (aggregate.currentEnrolled ?? 0) < 3 ||
      (name === "claude" && !deferClaude) ||
      !allQuota(inventoryNow, name)
    ) {
      return [];
    }
    return runsOf(name).flatMap(
      ({ from, latest, prior, to, training: weeks }) => {
        if (!enoughEnrolled(roster, from, cutoff)) {
          return [];
        }
        const { blockedWorkUnquantified } = prior;
        const { plan, replay } = planWeeks(
          { ...current, blockedWorkUnquantified },
          weeks,
          to,
          true
        );
        return replay
          ? [
              {
                mayWarn: latest && opensWell(inventoryNow, name),
                provider: plan,
                replay: totalsOnly(replay),
              },
            ]
          : [];
      }
    );
  };
  const providers = aggregate.providers.map((current): ProjectionProvider => {
    const { provider: name } = current;
    const { plan, replay } = planWeeks(current, training, cutoff, false);
    const since = closed.find((row) => includesProvider(row, name))?.at;
    const expected = training.periods.filter(
      (week) => since !== undefined && week.from >= since
    ).length;
    if (replay && plan.periods.length >= expected) {
      checks.set(name, replay);
      return plan;
    }
    if (expected < 2 || !missesWeek(runsOf(name), expected)) {
      return plan;
    }
    const runs = boundsFor(name);
    if (runs.length) {
      return { ...current, periods: [], runs };
    }
    // Only the gauge gets here with a replay. It dropped a week, and there
    // is no bound to show for it.
    return replay ? { ...current, periods: [], unknownLimit: true } : plan;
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
  return {
    request,
    verify,
    inventoryNow: recorded.at(-1),
    now,
    speed: gauge ? gaugeSpeed(recorded, roster, policy.zone) : undefined,
  };
};
