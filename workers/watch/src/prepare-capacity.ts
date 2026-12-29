import { keepApart, seatShare } from "./apart-accounts.ts";
import {
  includesProvider,
  patternOf,
  withoutAccounts,
} from "./capture-format.ts";
import { limitName, refusal } from "./claude-inventory.ts";
import { claudePlan } from "./claude-plan.ts";
import type { UnreadPlan } from "./claude-usage.ts";
import { punctualCodex } from "./codex-dates.ts";
import { gaugeSpeed } from "./gauge-speed.ts";
import {
  aggregateHistory,
  completedWeeks,
  currentHistory,
  operationHasBlocked,
} from "./history.ts";
import type { HistoryAggregate } from "./history.ts";
import { planReadings } from "./plan-readings.ts";
import { compatibleInventory, freshAtClose } from "./planning-cutoff.ts";
import { enrolledAt } from "./planning.ts";
import type { Evidence } from "./planning.ts";
import type {
  BoundRun,
  ProjectionInput,
  ProjectionReplay,
  ProjectionProvider,
} from "./projection.ts";
import { DEFAULT_MAX_SAMPLE_GAP_MS } from "./readings.ts";
import type { Reading } from "./readings.ts";
import { makeReplay } from "./replay.ts";
import { settleBalances } from "./settled-balances.ts";
import { fillShortGaps } from "./short-gaps.ts";
import { totalsOnly, unbrokenRuns } from "./unbroken-runs.ts";
import type { UnbrokenRun } from "./unbroken-runs.ts";
import {
  isDisconnected,
  undatedAccounts,
  unreadAccounts,
} from "./unread-accounts.ts";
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
        ? [
            [
              r.account,
              new Set(r.windows.map((w) => `${limitName(provider, w)}`)),
            ],
          ]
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

// The named reason speaks of Claude. The planner's own say it for others.
const changedTerms = (provider: string, counted: boolean) =>
  counted && provider === "claude"
    ? { unavailableReason: refusal.terms.reason }
    : {};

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
  const {
    clocks,
    countsCodex,
    newest,
    rows: captured,
  } = planReadings(recorded);
  const { others, rows: readings, seats } = keepApart(captured);
  const apart = seats.size;
  // Both the plan and the share of the seats rest on settled balances. The
  // speed settles its own few minutes.
  const { rows: settled } = settleBalances(captured);
  const { rows: balances } = keepApart(settled);
  // Where each limit is counted by itself, every period already has one date.
  const balanced = countsCodex ? balances : punctualCodex(balances);
  // Percentages of different ceilings share no amount. The plan counts each of
  // these limits by itself.
  const counted = new Set<string>();
  if (
    balanced.some((row) => patternOf(row)?.providers.has("claude") === true)
  ) {
    counted.add("claude");
  }
  if (countsCodex) {
    counted.add("codex");
  }
  const {
    least,
    rows: history,
    vouched,
  } = fillShortGaps(balanced, {
    counted,
    counters,
    reserve: policy.reserve,
    seen: readings,
    weeks: completedWeeks(now, 4, policy.zone, policy.weekStartsOn),
  });
  const options = {
    vouched,
    deferred: counted,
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
  const isClosed = (row: Reading) => row.at >= roster.since && row.at < cutoff;
  const closed = history.filter(isClosed);
  const training = aggregateHistory({ ...options, readings: closed });
  const inventoryNow = history.at(-1);
  const everything: View = { closed, latest: inventoryNow, unread: [] };
  // A bound promises "at least", so nothing estimated for a gap goes in.
  const proven: View =
    least === history
      ? everything
      : { ...everything, closed: least.filter(isClosed) };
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
    const named = counted.has(name);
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
          ...changedTerms(name, named),
        },
      };
    }
    const verified = (given: ProjectionProvider) => {
      const plan =
        given.largeRequests && enoughEnrolled(roster, start, cutoff)
          ? { ...given, enoughPeople: true as const }
          : given;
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
        clocks: name === "claude" ? undefined : clocks,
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
      (name === "claude" && !counted.has(name)) ||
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
              mayWarn: view === proven && latest && opensWell(row, name),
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
    const whole = missing.size ? { ...proven, latest: known } : proven;
    const bounds = known ? boundsFor(name, whole, runsOf(name)) : [];
    const absent = new Set([...missing, ...left]);
    // Only limits of one size are alike enough to count an account unseen.
    if (!counted.has(name) || absent.size === 0) {
      return bounds;
    }
    const strip = withoutAccounts(name, absent);
    const models = modelsOf(inventoryNow, name);
    const limits = limitsOf(known, name);
    const rest: View = {
      closed: proven.closed.map(strip),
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
  const planned = aggregate.providers.map((current): ProjectionProvider => {
    const { provider: name } = current;
    if (name === "claude" && apart > 0 && !others) {
      const unavailableReason = refusal.weekless.reason;
      return { ...current, periods: [], unavailableReason };
    }
    const { plan, replay } = planWeeks(
      current,
      training,
      cutoff,
      false,
      everything
    );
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
    if (
      (exact && missing.size === 0) ||
      expected < 2 ||
      noneRead(name, missing)
    ) {
      return plan;
    }
    const left = leftOut(name);
    if (missing.size + left.size === 0 && !missesWeek(runsOf(name), expected)) {
      return plan;
    }
    const runs = partialBounds(name, missing, left);
    if (runs.length) {
      return boundedBy(current, runs, missing);
    }
    // Only the gauge gets here with a replay. It dropped a week, and there
    // is no bound to show for it.
    return replay && !exact
      ? { ...current, periods: [], unknownLimit: true }
      : plan;
  });
  // The use per person lacks the work of the seats kept apart. For the team of
  // a complete week they have done their share, for a larger one nobody knows.
  // What a little growth adds to that share lands on the others. It may take
  // half of their reserve.
  const share =
    apart > 0 ? seatShare({ captured, settled }, seats, training.periods) : 0;
  const growth = share === 0 ? 0.1 : Math.min(0.1, policy.reserve / 2 / share);
  const outgrown = ({ periods, runs }: ProjectionProvider) => {
    const weeks = runs?.flatMap((run) => run.provider.periods) ?? periods;
    const teams = weeks.flatMap((w) => (w.complete ? [w.personWeeks] : []));
    return (
      // Fewer give no figures.
      teams.length >= 2 &&
      (aggregate.currentEnrolled ?? 0) > (1 + growth) * Math.max(...teams)
    );
  };
  // The plan counts an account that waits after a refusal. A person is told how
  // many take a request now.
  const takeOne =
    newest &&
    inventoryOf(withoutAccounts("claude", others ? seats : new Set())(newest))
      .providers;
  const servingOf = ({ healthy, provider: name }: ProjectionProvider) => {
    const serving = takeOne?.find((p) => p.provider === name)?.healthy;
    return serving !== undefined && serving < healthy ? { serving } : {};
  };
  // The planner has one reason for every missing week. Tell what is behind it.
  const causeOf = ({ provider: name, stale }: ProjectionProvider) => {
    const accounts = Map.groupBy(
      inventoryNow?.routes.filter((r) => r.provider === name) ?? [],
      (r) => r.account
    );
    if (
      inventoryNow &&
      inventoryNow.unavailable !== true &&
      now - inventoryNow.at < DEFAULT_MAX_SAMPLE_GAP_MS &&
      [...accounts.values()].some(isDisconnected)
    ) {
      return { cause: "disconnected" as const };
    }
    const since = closed.find((row) => includesProvider(row, name))?.at;
    const weeks = training.periods.flatMap((week) => {
      const own = week.providers[name];
      return own && since !== undefined && week.from >= since
        ? [{ ...own, enrolmentKnown: week.personDays !== null }]
        : [];
    });
    if (
      stale ||
      // A younger pool needs its second week, whatever is missing.
      weeks.length < 2 ||
      weeks.some((w) => operationHasBlocked(w.operations, name))
    ) {
      return {};
    }
    // One that only waits after a refusal was read, and is none of these.
    if (inventoryNow && unreadAccounts(inventoryNow, name).size > 0) {
      return { cause: "unread" as const };
    }
    // Two complete weeks can still lack the minutes between them.
    const brokenAt = (at: number) => {
      const last = closed.findLast((row) => row.at < at);
      const next = closed.find((row) => row.at >= at);
      return (
        last !== undefined &&
        next !== undefined &&
        next.at - last.at >= DEFAULT_MAX_SAMPLE_GAP_MS
      );
    };
    const missing =
      weeks.some((w) => w.enrolmentKnown && !w.complete) ||
      weeks.slice(1).some((w) => brokenAt(w.from));
    return missing ? { cause: "gap" as const } : {};
  };
  const providers = planned.map((row) => ({
    ...row,
    ...servingOf(row),
    ...causeOf(row),
    ...(row.provider === "claude" &&
      apart > 0 && {
        apart,
        ...(outgrown(row) && { outgrown: true as const }),
      }),
  }));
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
    inventoryNow: readings.at(-1),
    /** The same minute with every account. */
    captured: captured.at(-1),
    now,
    speed: gauge ? gaugeSpeed(readings, roster, policy.zone) : undefined,
  };
};
