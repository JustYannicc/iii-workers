import { bridgeReadings } from "./bridged-readings.ts";
import {
  includesProvider,
  patternOf,
  withoutAccounts,
} from "./capture-format.ts";
import { refusal } from "./claude-inventory.ts";
import { claudePlan } from "./claude-plan.ts";
import type { UnreadPlan } from "./claude-usage.ts";
import { punctualCodex } from "./codex-dates.ts";
import { gaugeSpeed } from "./gauge-speed.ts";
import { aggregateHistory, currentHistory } from "./history.ts";
import type { HistoryAggregate } from "./history.ts";
import { restoreLost } from "./lost-accounts.ts";
import { compatibleInventory, freshAtClose } from "./planning-cutoff.ts";
import { enrolledAt } from "./planning.ts";
import type { Evidence } from "./planning.ts";
import type {
  BoundRun,
  ProjectionInput,
  ProjectionReplay,
  ProjectionProvider,
} from "./projection.ts";
import type { Reading } from "./readings.ts";
import { makeReplay } from "./replay.ts";
import { totalsOnly, unbrokenRuns } from "./unbroken-runs.ts";
import type { UnbrokenRun } from "./unbroken-runs.ts";
import { undatedAccounts, unreadAccounts } from "./unread-accounts.ts";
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

const unfit = { bindingAt: null, feasible: false, peakGap: 0, weeklyGap: 0 };

const usableWeeks = (prior: ProjectionProvider, named: boolean) =>
  prior.periods.length > 0 &&
  (named || !prior.unknownLimit) &&
  !prior.resetsAmbiguous &&
  prior.periods.every((period) => period.complete);

interface Planned {
  readonly plan: ProjectionProvider;
  readonly replay?: ProjectionReplay;
}

/** The readings one plan rests on. */
interface View {
  readonly closed: readonly Reading[];
  readonly latest: Reading | undefined;
  /** Each account that `closed` and `latest` leave out. */
  readonly unread: readonly UnreadPlan[];
  /** Some account is left out, also one that has gone since. */
  readonly partial?: true;
}

const modelsOf = (row: Reading, provider: string) => {
  const models = new Map<string, Set<string>>();
  for (const r of row.routes) {
    if (r.provider === provider) {
      const own = models.get(r.account) ?? new Set();
      models.set(r.account, own.add(r.model));
    }
  }
  return models;
};

// The limits of each account in a reading that has them.
const limitsOf = (row: Reading | undefined, provider: string) =>
  new Map(
    row?.routes.flatMap((r) =>
      r.provider === provider && r.windows.length > 0
        ? [[r.account, new Set(r.windows.map((w) => `${w.claudeWindow}`))]]
        : []
    )
  );

const sameAccounts = (a: Reading, b: Reading, provider: string) => {
  const own = modelsOf(a, provider);
  const other = modelsOf(b, provider);
  return own.size === other.size && [...own.keys()].every((k) => other.has(k));
};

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
  minima = false,
  followLost = true,
  late = () => false
) => {
  const readings = bridgeReadings(recorded);
  const punctual = punctualCodex(readings);
  const followed = followLost ? restoreLost(punctual) : undefined;
  const history = followed?.history ?? punctual;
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
  const closedIn = (rows: readonly Reading[]) =>
    rows.filter((row) => row.at >= roster.since && row.at < cutoff);
  const closed = closedIn(history);
  const training = aggregateHistory({ ...options, readings: closed });
  const inventoryNow = history.at(-1);
  const everything: View = { closed, latest: inventoryNow, unread: [] };
  // For each week, the use of lost accounts that may belong to another one, or
  // that is only estimated.
  const unsureIn = (name: string) =>
    training.periods.map(({ from, to }) => {
      let less = 0;
      let more = 0;
      for (const doubt of followed?.doubts ?? []) {
        if (doubt.provider === name && doubt.from < to && doubt.to >= from) {
          const inside = doubt.from >= from && doubt.to < to;
          const { certain, missing = false, used } = doubt;
          less += missing || (inside && certain) ? 0 : used;
          more += inside && !missing ? 0 : used;
        }
      }
      return { less, more };
    });
  const follows = (name: string) => followed?.follows(name, cutoff) === true;
  // The weeks without any estimate, for every minimum. Growth in them could
  // come from a minute that nobody saw, so a minimum leaves it out.
  let kept: View | undefined;
  const measuredView = () => {
    kept ??= {
      ...everything,
      closed: closedIn(restoreLost(punctual, { estimated: false }).history),
      partial: true,
    };
    return kept;
  };
  const checks = new Map<string, ProjectionReplay>();
  // An unread account can be the one the prices name. Another with the same
  // models stands for the same plan.
  const equivalent = (name: string, latest: Reading | undefined) => {
    const named = policy.prices.find(
      (p) => p.provider === name
    )?.equivalentAccount;
    const wanted =
      inventoryNow && named !== undefined
        ? modelsOf(inventoryNow, name).get(named)
        : undefined;
    if (!latest || latest === inventoryNow || !wanted) {
      return named;
    }
    const own = modelsOf(latest, name);
    return named !== undefined && own.has(named)
      ? named
      : [...own].find(
          ([, models]) =>
            models.size === wanted.size &&
            [...models].every((m) => wanted.has(m))
        )?.[0];
  };
  // A first reading that lacks an account says as little about how the week
  // opened as one that is missing.
  const openingAt = (name: string, from: number) => {
    const row = history.find((item) => item.at >= from);
    return row && unreadAccounts(row, name).size === 0 ? row : undefined;
  };
  const planWeeks = (
    current: Omit<ProjectionProvider, "periods">,
    weeks: HistoryAggregate,
    to: number,
    bounded: boolean,
    view: View
  ): Planned => {
    const { provider: name } = current;
    const named = deferClaude && name === "claude";
    const prior = weeks.providers.find((p) => p.provider === name);
    const start = prior && weeks.periods.at(-prior.periods.length)?.from;
    const { latest } = view;
    const end = view.closed.findLast((row) => row.at < to);
    // Check the source timestamps as well as the poll. A window may
    // reset exactly at the cutoff, but its observation must still be fresh.
    if (
      !latest ||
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
    const replaySamples = view.closed.filter(
      (row) => row.at >= start && row.at < to
    );
    const template = referenceFor(latest, name, equivalent(name, latest));
    if (
      !compatibleInventory(
        name,
        end,
        // The totals of closed weeks do not depend on what followed them.
        bounded ? undefined : openingAt(name, to),
        latest,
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
      const minimum = minimumTemplate(latest, name, template, named);
      return {
        ...plan,
        ...(minimum && { minimumTemplate: minimum }),
        ...(plan.blockedWorkUnquantified &&
          (named || name !== "claude") &&
          allQuota(latest, name) && {
            verifiedEnrollment: true as const,
          }),
      };
    };
    if (named) {
      const { provider: plan, replay } = claudePlan(provider, {
        latest,
        samples: replaySamples,
        training: weeks,
        roster,
        enrolledAt: enrolledAt(roster),
        template,
        readOn: to < cutoff,
        unread: view.unread,
      });
      return replay ? { plan: verified(plan), replay } : { plan };
    }
    const replay = makeReplay(
      provider,
      replaySamples,
      enrolledAt(roster),
      template,
      latest,
      gauge || bounded ? start : undefined
    );
    return replay
      ? { plan: verified(provider), replay }
      : { plan: { ...provider, unknownLimit: true } };
  };
  const runsOf = unbrokenRuns({ ...options, readings: closed });
  // Every reading of a usable run has today's plan. Take the supply from
  // today's reading alone, so an older plan cannot choose its counters.
  const inventoryOf = (row: Reading | undefined) =>
    currentHistory({
      ...options,
      now: row === undefined || row.at === inventoryNow?.at ? now : row.at,
      readings: row ? [row] : [],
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
        referenceFor(row, name, equivalent(name, row))
      )
    );
  };
  const boundsFor = (
    name: string,
    view: View,
    runs: readonly UnbrokenRun[]
  ): readonly BoundRun[] => {
    const { latest: row, partial, unread } = view;
    const current = inventoryOf(row).providers.find((p) => p.provider === name);
    if (
      !current ||
      !row ||
      (aggregate.currentEnrolled ?? 0) < 3 ||
      (name === "claude" && !deferClaude) ||
      !allQuota(row, name)
    ) {
      return [];
    }
    const supply = {
      ...current,
      healthy: current.healthy + unread.length,
      paid: current.paid + unread.length,
      ...(partial && { partial }),
    };
    return runs.flatMap(({ from, latest, prior, to, training: weeks }) => {
      if (!enoughEnrolled(roster, from, cutoff)) {
        return [];
      }
      const { blockedWorkUnquantified } = prior;
      const { plan, replay } = planWeeks(
        { ...supply, blockedWorkUnquantified },
        weeks,
        to,
        true,
        view
      );
      return replay
        ? [
            {
              mayWarn: view === everything && latest && opensWell(row, name),
              provider: plan,
              replay: totalsOnly(replay),
              weeks: weeks.periods
                .slice(-plan.periods.length)
                .map((week) => week.from),
            },
          ]
        : [];
    });
  };
  // Accounts that some minute of the training weeks lacks, or whose limit in
  // use has no date yet when a week closes. No cycle can take that use.
  const leftOut = (name: string) => {
    const left = new Set<string>();
    const add = (accounts: ReadonlySet<string>) => {
      for (const account of accounts) {
        left.add(account);
      }
    };
    for (const row of closed) {
      if (row.at >= (training.periods[0]?.from ?? cutoff)) {
        add(unreadAccounts(row, name));
      }
    }
    for (const { to } of training.periods) {
      const last = closed.findLast((row) => row.at < to);
      if (last) {
        add(undatedAccounts(last, name));
      }
    }
    return left;
  };
  // An account that could not be read costs its own figures. Weeks read in
  // full still count, with the last reading that has every account. Beside
  // them, the other accounts alone prove a minimum.
  const partialBounds = (
    name: string,
    missing: ReadonlySet<string>,
    left: ReadonlySet<string>
  ) => {
    if (!inventoryNow) {
      return [];
    }
    const known = missing.size
      ? history.findLast(
          (row) =>
            row.unavailable !== true &&
            unreadAccounts(row, name).size === 0 &&
            sameAccounts(row, inventoryNow, name)
        )
      : inventoryNow;
    const base = follows(name) ? measuredView() : everything;
    const whole = missing.size ? { ...base, latest: known } : base;
    const runs =
      base === everything
        ? runsOf
        : unbrokenRuns({ ...options, readings: base.closed });
    const bounds = known ? boundsFor(name, whole, runs(name)) : [];
    const absent = new Set([...missing, ...left]);
    // Only Claude's counters are alike enough to count an account unseen.
    if (name !== "claude" || !deferClaude || absent.size === 0) {
      return bounds;
    }
    const strip = withoutAccounts(name, absent);
    const models = modelsOf(inventoryNow, name);
    const limits = limitsOf(known, name);
    const rest: View = {
      closed: base.closed.map(strip),
      latest: strip(inventoryNow),
      partial: true,
      unread: [...absent].flatMap((account) => {
        const own = models.get(account);
        return own ? [{ limits: limits.get(account), models: own }] : [];
      }),
    };
    return [
      ...bounds,
      ...boundsFor(
        name,
        rest,
        unbrokenRuns({ ...options, readings: rest.closed })(name)
      ),
    ];
  };
  // Beside a bound, count only the accounts that the latest reading has.
  const boundedBy = (
    current: Omit<ProjectionProvider, "periods">,
    runs: readonly BoundRun[],
    missing: ReadonlySet<string>
  ): ProjectionProvider => {
    if (missing.size === 0 || !inventoryNow) {
      return { ...current, periods: [], runs };
    }
    const { provider: name } = current;
    const read = inventoryOf(
      withoutAccounts(name, missing)(inventoryNow)
    ).providers.find((p) => p.provider === name);
    return {
      ...current,
      healthy: read?.healthy ?? 0,
      periods: [],
      runs,
      stale: read?.stale ?? true,
      unread: missing,
    };
  };
  // Without any account read there is nothing to prove a bound with.
  const noneRead = (name: string, missing: ReadonlySet<string>) =>
    inventoryNow !== undefined &&
    missing.size > 0 &&
    missing.size === modelsOf(inventoryNow, name).size;
  const measuredPlan = (current: Omit<ProjectionProvider, "periods">) => {
    const view = measuredView();
    const weeks = aggregateHistory({ ...options, readings: view.closed });
    const least = { ...current, partial: true as const };
    return planWeeks(least, weeks, cutoff, false, view).plan;
  };
  // Routing places work differently once an account has a running limit. When
  // nobody can know whether one had just begun, a count has to be enough for
  // both. Several such accounts all had, or none had: no mixture is planned.
  // Every pool with a lost account does the same work and has the same time, or
  // running out of it would show that somebody had started.
  const planTwice = (current: Omit<ProjectionProvider, "periods">): Planned => {
    const first = planWeeks(current, training, cutoff, false, everything);
    const { replay } = first;
    const claude = current.provider === "claude";
    if (!replay || !claude || !follows("claude")) {
      return first;
    }
    const rows = restoreLost(punctual, { begun: false }).history;
    const latest = rows.at(-1);
    const view = { ...everything, closed: closedIn(rows), latest };
    const second = planWeeks(current, training, cutoff, true, view);
    const { replay: other } = second;
    return other
      ? {
          plan: first.plan,
          replay: (trial) => {
            if (late()) {
              return { ...unfit, blocked: "time" };
            }
            const result = replay(trial);
            return result.feasible ? other(trial) : result;
          },
        }
      : second;
  };
  const providers = aggregate.providers.map((current): ProjectionProvider => {
    const { provider: name } = current;
    const { plan, replay } = planTwice(current);
    const since = closed.find((row) => includesProvider(row, name))?.at;
    const expected = training.periods.filter(
      (week) => since !== undefined && week.from >= since
    ).length;
    const missing = inventoryNow
      ? unreadAccounts(inventoryNow, name)
      : new Set<string>();
    const exact = replay !== undefined && plan.periods.length >= expected;
    if (exact) {
      checks.set(name, replay);
    }
    const ranged = (): ProjectionProvider =>
      exact && follows(name)
        ? {
            ...plan,
            measured: () => measuredPlan(current),
            unsure: unsureIn(name).slice(-plan.periods.length),
          }
        : plan;
    if (
      (exact && missing.size === 0) ||
      expected < 2 ||
      noneRead(name, missing)
    ) {
      return ranged();
    }
    const left = leftOut(name);
    if (missing.size + left.size === 0 && !missesWeek(runsOf(name), expected)) {
      return ranged();
    }
    const runs = partialBounds(name, missing, left);
    if (runs.length) {
      return boundedBy(current, runs, missing);
    }
    // Only the gauge gets here with a replay. It dropped a week, and there
    // is no bound to show for it.
    return replay && !exact
      ? { ...current, periods: [], unknownLimit: true }
      : ranged();
  });
  // An account whose models have changed meanwhile is not among the healthy.
  const filledIn = (name: string) =>
    [...(followed?.out(name, "lost") ?? [])].filter(
      (account) =>
        inventoryNow?.routes.some(
          (r) => r.account === account && r.windows.length > 0
        ) === true
    ).length;
  const request: ProjectionInput = {
    asOf: inventoryNow?.at ?? null,
    enrolled: aggregate.currentEnrolled,
    reserve: policy.reserve,
    otherMonthlyUsd: aggregate.otherMonthlyUsd,
    teamSizes,
    providers: providers.map((row) => ({
      ...row,
      lost: filledIn(row.provider),
      waiting: followed?.out(row.provider, "waiting").size ?? 0,
    })),
  };
  const verify: ProjectionReplay = (trial) =>
    checks.get(trial.provider)?.(trial) ?? unfit;
  return {
    request,
    verify,
    inventoryNow: readings.at(-1),
    out: followed?.out,
    now,
    speed: gauge ? gaugeSpeed(readings, roster, policy.zone) : undefined,
  };
};
