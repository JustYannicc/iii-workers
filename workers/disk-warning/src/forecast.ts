type Samples = readonly { readonly at: number; readonly free: number }[];

const hour = 3_600_000;
export const day = 24 * hour;
export const comparisonWindow = 6 * hour;

// Close brief dips in free space. Each sample can rise only as far as
// readings on BOTH sides support. A sustained decline is unchanged.
const removeDips = (samples: Samples) =>
  samples.map((point, index) => {
    let before = point.free;
    let after = point.free;
    for (const other of samples.slice(Math.max(0, index - 8), index + 9)) {
      if (Math.abs(other.at - point.at) > 2 * hour) {
        continue;
      }
      if (other.at < point.at) {
        before = Math.max(before, other.free);
      } else {
        after = Math.max(after, other.free);
      }
    }
    return { at: point.at, free: Math.min(before, after) };
  });

// There are no future readings to confirm a dip at the current tick.
// Use the median of matching half-hour comparisons over the last six
// hours. The absolute limits are always evaluated on the raw reading.
const dailyComparison = (samples: Samples, days: number) => {
  const last = samples.at(-1);
  if (!last) {
    return;
  }
  const changes: { start: number; end: number; loss: number }[] = [];
  for (const [end, point] of samples.entries()) {
    if (last.at - point.at > comparisonWindow + 60_000) {
      continue;
    }
    const start = samples.findIndex(
      (old) => Math.abs(point.at - old.at - days * day) < 60_000
    );
    const earlier = samples[start];
    if (earlier) {
      changes.push({ start, end, loss: earlier.free - point.free });
    }
  }
  // A gap now cannot be filled by yesterday's comparison at a different time.
  if (changes.at(-1)?.end !== samples.length - 1) {
    return;
  }
  changes.sort((a, b) => a.loss - b.loss);
  return changes[Math.floor((changes.length - 1) / 2)];
};

// A single build can span several ticks. Count it as a step only when
// nearly the whole loss remains after it and the rest of the window is
// flat. A spike that came back cannot cancel a genuine decline.
const isolatedStep = (points: Samples, loss: number) => {
  const [first] = points;
  const last = points.at(-1);
  if (!first || !last || points.length < 12) {
    return false;
  }
  const tolerance = loss / 10;
  const start = points.find(
    (point) => Math.abs(point.free - first.free) > tolerance
  );
  const end = points.findLast(
    (point) => Math.abs(point.free - last.free) > tolerance
  );
  return (
    start !== undefined &&
    end !== undefined &&
    end.at - start.at <= 2 * 3_600_000
  );
};

// Compare the same time of day across complete days. A recurring cleanup
// then counts toward net growth, while the last day can reveal growth
// after a one-off cleanup. Avoid projecting one isolated build indefinitely.
export const estimateDays = (raw: Samples) => {
  // Always pair original readings. Removing dips from yesterday alone
  // would make today's still-running job look like a full day of growth.
  const last = raw.at(-1);
  if (!last) {
    return { daysLeft: null, dayLoss: null };
  }
  let dayLoss: number | null = null;
  let rate = 0;
  for (const days of [1, 2, 3]) {
    const pair = dailyComparison(raw, days);
    if (!pair) {
      continue;
    }
    const { start, end, loss } = pair;
    if (days === 1) {
      dayLoss = loss;
    }
    if (
      loss <= 0 ||
      isolatedStep(removeDips(raw.slice(start, end + 1)), loss)
    ) {
      continue;
    }
    rate = Math.max(rate, loss / days);
  }
  return { daysLeft: rate > 0 ? last.free / rate : null, dayLoss };
};
