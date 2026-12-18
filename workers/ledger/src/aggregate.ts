import { bounds } from "./contracts.ts";
import type { Turn } from "./contracts.ts";
import { comparePrices } from "./prices.ts";
import type { Cost } from "./prices.ts";
import type { Totals } from "./report.ts";

export interface Priced {
  readonly turn: Turn;
  readonly estimate: number | null;
  readonly cost: Cost | null;
  readonly stale: boolean;
}

const zero = (): number | null => 0;
const histogram = () => bounds.map(() => 0);

export const empty = () => ({
  attempts: 0,
  requests: 0,
  failures: 0,
  throttles: 0,
  blocked: 0,
  input: zero(),
  cacheRead: zero(),
  cacheWrite: zero(),
  output: zero(),
  actualUsd: zero(),
  estimatedUsd: zero(),
  allFreshUsd: zero(),
  cacheSavingsUsd: zero(),
  peakStreams: zero(),
  generationMs: zero(),
  latency: histogram(),
  wait: histogram(),
  stalePrices: false,
});
export type Summary = ReturnType<typeof empty>;

const sum = (x: number | null, y: number | null) =>
  x === null || y === null ? null : x + y;

const peak = (x: number | null, y: number | null) =>
  x === null || y === null ? null : Math.max(x, y);

const addTime = (counts: number[], ms: Turn["latencyMs"]) => {
  if (ms !== null) {
    const index = bounds.indexOf(ms);
    counts[index] = (counts[index] ?? 0) + 1;
  }
};

export const accumulate = (
  target: Summary,
  { turn, estimate, stale, cost }: Priced
) => {
  target.attempts += 1;
  target.requests += Number(turn.final);
  target.throttles += Number(turn.status === "throttled");
  target.failures += Number(turn.final && turn.status !== "ok");
  target.blocked += Number(
    turn.final && (turn.status === "denied" || turn.status === "throttled")
  );
  target.input = sum(target.input, turn.input);
  target.output = sum(target.output, turn.output);
  target.cacheRead = sum(target.cacheRead, turn.cacheRead);
  target.cacheWrite = sum(target.cacheWrite, turn.cacheWrite);
  target.peakStreams = peak(target.peakStreams, turn.peakStreams);
  target.actualUsd = sum(target.actualUsd, turn.actualUsd);
  target.estimatedUsd = sum(target.estimatedUsd, estimate);
  const prices = comparePrices(turn, cost);
  const matched = prices?.estimatedUsd === estimate ? prices : null;
  target.allFreshUsd = sum(target.allFreshUsd, matched?.allFreshUsd ?? null);
  target.cacheSavingsUsd = sum(
    target.cacheSavingsUsd,
    matched?.cacheSavingsUsd ?? null
  );
  target.stalePrices ||= stale;
  target.generationMs = sum(target.generationMs, turn.generationMs);
  if (turn.final) {
    addTime(target.latency, turn.latencyMs);
    addTime(target.wait, turn.waitMs);
  }
};

export const merge = (target: Summary, part: Summary) => {
  for (const key of [
    "attempts",
    "requests",
    "throttles",
    "failures",
    "blocked",
  ] as const) {
    target[key] += part[key];
  }
  for (const key of [
    "input",
    "output",
    "cacheRead",
    "cacheWrite",
    "generationMs",
    "actualUsd",
    "estimatedUsd",
    "allFreshUsd",
    "cacheSavingsUsd",
  ] as const) {
    // Older sealed summaries have no cache price comparison.
    target[key] = sum(target[key], part[key] ?? null);
  }
  target.peakStreams = peak(target.peakStreams, part.peakStreams);
  target.stalePrices ||= part.stalePrices;
  for (const key of ["latency", "wait"] as const) {
    target[key] = target[key].map((count, i) => count + (part[key][i] ?? 0));
  }
  return target;
};

const ratio = (x: number | null, y: number | null) =>
  x === null || y === null || y === 0 ? null : x / y;

const percentile = (counts: number[], share: number) => {
  let remaining = Math.ceil(counts.reduce((a, b) => a + b, 0) * share);
  if (!remaining) {
    return null;
  }
  for (const [i, count] of counts.entries()) {
    remaining -= count;
    if (remaining <= 0) {
      return bounds[i] ?? null;
    }
  }
  return null;
};

export const totals = (summary: Summary): Totals => {
  const { latency, wait, generationMs, ...values } = summary;
  return {
    ...values,
    cacheShare: ratio(values.cacheRead, values.input),
    errorRate: ratio(values.failures, values.requests),
    p50Ms: percentile(latency, 0.5),
    p95Ms: percentile(latency, 0.95),
    p95WaitMs: percentile(wait, 0.95),
    tokensPerSecond: ratio(
      values.output,
      generationMs === null ? null : generationMs / 1000
    ),
  };
};
