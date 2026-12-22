import { patternOf } from "./capture-format.ts";
import { refusal } from "./claude-inventory.ts";
import { claudePlan } from "./claude-plan.ts";
import { gaugeSpeed } from "./gauge-speed.ts";
import { aggregateHistory, currentHistory } from "./history.ts";
import { compatibleInventory, freshAtClose } from "./planning-cutoff.ts";
import { enrolledAt } from "./planning.ts";
import type { Evidence } from "./planning.ts";
import type {
  ProjectionInput,
  ProjectionReplay,
  ProjectionProvider,
} from "./projection.ts";
import { makeReplay } from "./replay.ts";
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

// The gauge, forecast and scheduled monitor use the same verified evidence.
// Only the gauge can start again after the last incomplete week.
export const prepareCapacity = (
  { history, now, policy, roster, counters }: Evidence,
  teamSizes: readonly number[],
  gauge: boolean,
  minima = false
) => {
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
  const end = closed.at(-1);
  const checks = new Map<string, ProjectionReplay>();
  const providers = aggregate.providers.map((current) => {
    const named = deferClaude && current.provider === "claude";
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
      !usableWeeks(prior, named) ||
      start === undefined ||
      current.stale ||
      !freshAtClose(current.provider, end, cutoff)
    ) {
      return {
        ...current,
        incomparable: named ? false : current.incomparable,
        periods: [],
        unknownLimit: true,
      };
    }
    const provider = { ...current, periods: prior.periods };
    const replaySamples = closed.filter((row) => row.at >= start);
    const reference = policy.prices.find(
      (p) => p.provider === provider.provider
    )?.equivalentAccount;
    const template = referenceFor(inventoryNow, provider.provider, reference);
    if (
      !compatibleInventory(
        provider.provider,
        end,
        history.find((row) => row.at >= cutoff),
        inventoryNow,
        template
      )
    ) {
      return named
        ? {
            ...provider,
            unknownLimit: true,
            unavailableReason: refusal.terms.reason,
          }
        : { ...provider, unknownLimit: true };
    }
    const verified = (plan: ProjectionProvider, replay: ProjectionReplay) => {
      checks.set(provider.provider, replay);
      if (
        (!minima && !plan.blockedWorkUnquantified) ||
        (aggregate.currentEnrolled ?? 0) < 3 ||
        !enoughEnrolled(roster, start, cutoff)
      ) {
        return plan;
      }
      const minimum = minimumTemplate(
        inventoryNow,
        provider.provider,
        template,
        named
      );
      return {
        ...plan,
        ...(minimum && { minimumTemplate: minimum }),
        ...(plan.blockedWorkUnquantified &&
          (named || provider.provider !== "claude") &&
          inventoryNow.routes.every(
            (r) => r.provider !== provider.provider || r.billing === "quota"
          ) && { verifiedEnrollment: true as const }),
      };
    };
    if (named) {
      const plan = claudePlan(provider, {
        latest: inventoryNow,
        samples: replaySamples,
        training,
        roster,
        enrolledAt: enrolledAt(roster),
        template,
      });
      return plan.replay ? verified(plan.provider, plan.replay) : plan.provider;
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
    return verified(provider, replay);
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
    inventoryNow,
    now,
    speed: gauge ? gaugeSpeed(history, roster, policy.zone) : undefined,
  };
};
