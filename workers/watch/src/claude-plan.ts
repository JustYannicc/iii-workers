import { inventory, limit, refusal, session } from "./claude-inventory.ts";
import type { Frame, Refusal } from "./claude-inventory.ts";
import { replayClaude } from "./claude-replay.ts";
import type { StartsWithUse } from "./claude-replay.ts";
import { measureUsage } from "./claude-usage.ts";
import type { Step, UnreadPlan } from "./claude-usage.ts";
import { enrollmentExposure } from "./history.ts";
import type { HistoryAggregate, EnrollmentTimeline } from "./history.ts";
import {
  measurePeaks,
  usageOf,
  weeklyShortfall,
  weightedTotal,
  withWeeklyRate,
} from "./projection.ts";
import type {
  ProjectionProvider,
  ProjectionReplay,
  ProjectionReplayRequest,
} from "./projection.ts";
import type { Reading } from "./readings.ts";
import { weekAlone } from "./week-alone.ts";

interface Plan {
  readonly provider: ProjectionProvider;
  readonly replay?: ProjectionReplay;
}
interface Inputs {
  readonly latest: Reading;
  readonly samples: readonly Reading[];
  readonly training: HistoryAggregate;
  readonly roster: EnrollmentTimeline;
  readonly enrolledAt: (at: number) => number;
  readonly template: string | undefined;
  /** Training ends before the last closed week. */
  readonly readOn: boolean;
  /** Each account left out of the readings. It counts with its whole
   * allowance, so the plan can only ask for too few accounts. */
  readonly unread: readonly UnreadPlan[];
  /** The work has to fit under each of these clocks. Unset for Claude's. */
  readonly clocks?: readonly StartsWithUse[] | undefined;
}

// A mixed or common shortfall cannot establish that Fable alone ran out.
const limitingWeek = (weeklyGap: number, peakGap: number, onlyFable: boolean) =>
  weeklyGap === 0 && peakGap > 0 && onlyFable
    ? { limitingWeek: "fable" as const }
    : {};

type Clocks = readonly (StartsWithUse | undefined)[];

const firstMiss = (
  steps: readonly Step[],
  trial: ProjectionReplayRequest,
  template: number,
  clocks: Clocks,
  waits: boolean
) => {
  // Work that has fewer accounts to go to is placed differently, and now and
  // then that takes fewer accounts. So it has to fit without the waits too.
  const ways = waits ? [false, true] : [false];
  for (const clock of clocks) {
    for (const ignoresWaits of ways) {
      const miss = replayClaude(steps, trial, template, clock, ignoresWaits);
      if (miss) {
        return miss;
      }
    }
  }
  return null;
};

const replayFor = (
  provider: ProjectionProvider,
  frames: readonly Frame[],
  usage: Exclude<ReturnType<typeof measureUsage>, Refusal>,
  reference: string | undefined,
  clocks: Clocks = [undefined]
): ProjectionReplay => {
  const slots = frames[0]?.slots ?? [];
  const template = slots.findIndex((s) => s.account === reference);
  const models = slots[template]?.models;
  const waits = frames.some((frame) => frame.slots.some((s) => s.waits));
  return (trial) => {
    const extra = trial.accountCount - provider.paid;
    const weeklyGap =
      weeklyShortfall(
        usageOf(trial),
        provider,
        trial.reserve,
        provider,
        extra,
        template === -1 ? [] : [limit]
      ) ?? 0;
    const measure = measurePeaks(provider, false, trial.reserve, extra);
    let peakGap = 0;
    let bindingAt: number | null = null;
    let missing = false;
    let onlyFable = true;
    for (const peak of trial.peaks) {
      const matches =
        peak.models?.some((model) => models?.includes(model) === true) === true;
      const { gap, at } = measure(peak, peak.capacityPerAccount, matches);
      if (gap > 0 && !matches) {
        missing = true;
      }
      if (gap > 0 && !peak.fableWeek) {
        onlyFable = false;
      }
      if (gap > peakGap) {
        peakGap = gap;
        bindingAt = at;
      }
    }
    if (weeklyGap > 0 || peakGap > 0 || (extra > 0 && template === -1)) {
      const result = {
        feasible: false,
        weeklyGap,
        peakGap,
        bindingAt,
        ...limitingWeek(weeklyGap, peakGap, onlyFable),
      };
      return missing || template === -1
        ? { ...result, blocked: "template" }
        : result;
    }
    const miss = firstMiss(usage.steps, trial, template, clocks, waits);
    const result = {
      feasible: miss === null,
      weeklyGap,
      peakGap,
      bindingAt: miss?.at ?? null,
    };
    return miss?.blocked ? { ...result, blocked: miss.blocked } : result;
  };
};

const hasFiveHours = ({ routes }: Reading) =>
  routes.some(
    (r) =>
      r.provider === "codex" && r.windows.some((w) => w.periodMs === session)
  );

// Accounts that can't serve now. No limit is unknown then, and the planner has its
// own reason for them. A Claude account also counts as not healthy while one of
// its models is refused, so only one that took nothing for a day is meant.
const absentAccounts = (
  { healthy, paid, provider }: ProjectionProvider,
  latest: Reading
) =>
  provider === "claude"
    ? new Set(
        latest.routes.flatMap((r) =>
          r.provider === provider && r.waits === true && !r.healthy
            ? [r.account]
            : []
        )
      ).size
    : paid - healthy;

export const claudePlan = (
  current: ProjectionProvider,
  {
    latest,
    samples,
    training,
    roster,
    enrolledAt,
    template,
    readOn,
    unread,
    clocks,
  }: Inputs
): Plan => {
  const ranges = training.periods.slice(-current.periods.length);
  // With a five-hour limit the order of large requests decides the exact number,
  // so the forecast names what the week alone needs. That holds even where
  // nothing can be placed. Claude's number is judged by itself.
  const largeRequests = current.provider === "codex" && hasFiveHours(latest);
  const shown = largeRequests ? weekAlone(samples, ranges) : [];
  // The named reasons speak of Claude. The planner's own say it for others.
  const decline = (refused: Refusal): Plan => ({
    provider: {
      ...current,
      ...(largeRequests && {
        largeRequests,
        periods: current.periods.map((period, i) => ({
          ...period,
          shownBurn: shown[i] ?? 0,
        })),
        // Each limit counted by itself is a percentage, so this one is known.
        weeklyCapacityPerAccount: limit,
      }),
      ...(current.provider === "claude"
        ? { unavailableReason: refused.reason }
        : { resetsAmbiguous: refused === refusal.reset }),
      unknownLimit: refused !== refusal.reset,
    },
  });
  const inspect = inventory(latest, current.provider);
  const absent = absentAccounts(current, latest);
  if ("reason" in inspect && absent > 0) {
    const known = {
      incomparable: false,
      resetsAmbiguous: false,
    };
    return {
      provider: {
        ...current,
        ...known,
        healthy: current.paid - absent,
        periods: current.periods.map((period) => ({ ...period, ...known })),
        unknownLimit: false,
      },
    };
  }
  if ("reason" in inspect) {
    return decline(inspect);
  }
  const now = inspect(latest, 1);
  if ("reason" in now) {
    return decline(now);
  }
  const frames: Frame[] = [];
  for (const sample of samples) {
    const enrolled = enrolledAt(sample.at);
    if (!Number.isSafeInteger(enrolled) || enrolled <= 0) {
      return decline(refusal.enrollment);
    }
    const frame = inspect(sample, enrolled);
    if ("reason" in frame) {
      return decline(frame);
    }
    frames.push(frame);
  }
  const usage = measureUsage(
    frames,
    ranges,
    enrolledAt,
    readOn,
    unread,
    current.provider === "codex"
  );
  if ("reason" in usage) {
    return decline(usage);
  }
  const supply = {
    healthy: now.slots.length + unread.length,
    healthyModels: [
      ...now.slots.map((slot) => new Set(slot.models)),
      ...unread.map((plan) => plan.models),
    ],
    weeklyLimits: [...now.slots, ...unread].map(() => limit),
  };
  const periods = current.periods.map((period, i) => {
    const range = ranges[i];
    const data = usage.weeks[i];
    if (!data || !range) {
      throw new RangeError("Missing quota week");
    }
    const burn = weightedTotal();
    burn.add(data.burn, 1, 1);
    const days = weightedTotal();
    enrollmentExposure(roster, range.from, range.to, training.timezone, days);
    return withWeeklyRate(
      {
        ...period,
        ...data,
        ...(largeRequests && { shownBurn: shown[i] ?? 0 }),
        ...supply,
        incomparable: false,
        resetsAmbiguous: false,
      },
      { days, burn }
    );
  });
  const provider = {
    ...current,
    periods,
    ...(largeRequests && { largeRequests }),
    ...(clocks?.length === 1 && { periodsKnown: true as const }),
    incomparable: false,
    resetsAmbiguous: false,
    unknownLimit: false,
    ...supply,
    weeklyCapacityPerAccount: limit,
    weeklyByAccount: new Map(now.slots.map((s) => [s.account, [limit]])),
  };
  return {
    provider,
    replay: replayFor(provider, frames, usage, template, clocks),
  };
};
