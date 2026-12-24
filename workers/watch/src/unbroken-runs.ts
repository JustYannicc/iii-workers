import { aggregateHistory } from "./history.ts";
import type { AggregateHistoryOptions, HistoryAggregate } from "./history.ts";
import type { ProjectionProvider, ProjectionReplay } from "./projection.ts";

export interface UnbrokenRun {
  readonly training: HistoryAggregate;
  readonly prior: ProjectionProvider;
  readonly from: number;
  readonly to: number;
  /** It ends with the last calendar week, so it may raise a warning. */
  readonly latest: boolean;
}

/**
 * Every unbroken run of two or more complete weeks. An incomplete week proves
 * nothing, so each run is planned as if it were the whole history.
 */
export const unbrokenRuns = (options: AggregateHistoryOptions) => {
  const { periods: weeks } = aggregateHistory({ ...options, readings: [] });
  const cache = new Map<number, HistoryAggregate>();
  const through = (last: number, to: number) => {
    const training =
      cache.get(last) ??
      aggregateHistory({
        ...options,
        now: to,
        periodCount: last + 1,
        readings: options.readings.filter((row) => row.at < to),
        sinceLastGap: true,
      });
    cache.set(last, training);
    return training;
  };
  return (provider: string): readonly UnbrokenRun[] => {
    const runs: UnbrokenRun[] = [];
    let last = weeks.length - 1;
    while (last > 0) {
      const to = weeks[last]?.to;
      if (to === undefined) {
        break;
      }
      const training = through(last, to);
      const prior = training.providers.find((p) => p.provider === provider);
      const count = prior?.periods.length ?? 0;
      const from = weeks[last - count + 1]?.from;
      if (prior && count >= 2 && from !== undefined) {
        const latest = last === weeks.length - 1;
        runs.push({ from, latest, prior, to, training });
      }
      // The week before a run can be complete too, if only the step from
      // one to the other is missing.
      last -= Math.max(1, count);
    }
    return runs;
  };
};

/**
 * A run starts with whatever balance an earlier, perhaps larger, team left.
 * Placing its requests one by one could therefore ask for more accounts than
 * the full history. Its totals per week and per limit period cannot.
 */
export const totalsOnly =
  (replay: ProjectionReplay): ProjectionReplay =>
  (trial) => {
    const result = replay(trial);
    return result.weeklyGap > 0 || result.peakGap > 0
      ? result
      : { bindingAt: null, feasible: true, peakGap: 0, weeklyGap: 0 };
  };
