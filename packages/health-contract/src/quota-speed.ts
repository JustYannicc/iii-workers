// Quota points per minute. The caller selects comparable windows and
// checks their coverage. Only a coarse multiple leaves the team worker.
export interface QuotaPoint {
  readonly at: number;
  readonly used: number;
}

export const usageRate = (points: readonly QuotaPoint[], recent: boolean) => {
  let rises = 0;
  let elapsed = 0;
  let spent = 0;
  let largest = 0;
  let duration = 0;
  for (const [i, point] of points.entries()) {
    if (i === 0) {
      continue;
    }
    const before = points[i - 1];
    if (!before || point.at <= before.at || point.used < before.used) {
      return;
    }
    const delta = point.used - before.used;
    const span = point.at - before.at;
    if (delta > 0) {
      rises += 1;
    }
    if (delta > largest) {
      largest = delta;
      duration = span;
    }
    spent += delta;
    elapsed += span;
  }
  // Don't extrapolate one large response, or a couple of rounded steps.
  if (rises < 3) {
    return;
  }
  const rate = recent
    ? (spent - largest) / (elapsed - duration)
    : spent / elapsed;
  return Number.isFinite(rate) && rate > 0 ? rate * 60_000 : undefined;
};

export const unusualSpeed = (current: number, history: readonly number[]) => {
  if (history.length < 3 || !Number.isFinite(current)) {
    return;
  }
  const rates = history.toSorted((a, b) => a - b);
  const low = rates[Math.floor((rates.length - 1) / 2)];
  const high = rates[Math.floor(rates.length / 2)];
  const peak = rates.at(-1);
  if (
    low === undefined ||
    high === undefined ||
    peak === undefined ||
    current < 1.25 * peak
  ) {
    return;
  }
  const multiple = (2 * current) / (low + high);
  return multiple >= 2 ? Math.min(10, Math.floor(multiple)) : undefined;
};
