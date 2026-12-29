import { quarter } from "../src/page-quarters.ts";
import type { Reading, RouteReading } from "../src/readings.ts";

// A stop of half an hour touches three quarters, and the one before it may
// not have been closed yet.
const mostInARow = 4;
// The gateway offers a request to two accounts before it refuses it.
const tried = 2;
const enoughLeft = 0.1;
// Whole percents show less than this as nothing.
const anyLeft = 0.01;

const quarterOf = (at: number) => Math.floor(at / quarter) * quarter;

/** The quarters without a sealed record that touch a gap, in a row. */
export const unsealedAround = (
  sealed: ReadonlySet<number>,
  from: number,
  to: number
): readonly number[] => {
  const missing: number[] = [];
  for (let own = quarterOf(from); own <= to; own += quarter) {
    if (!sealed.has(own)) {
      missing.push(own);
    }
  }
  // More than that is too many anyway.
  const grow = (start: number, step: number) => {
    let own = start;
    while (!sealed.has(own) && missing.length <= mostInARow) {
      own += step;
      if (!sealed.has(own)) {
        missing.push(own);
      }
    }
  };
  grow(quarterOf(from), -quarter);
  grow(quarterOf(to), quarter);
  return missing;
};

/** Whether a route takes a request that needs this share of each limit. */
const takes = (r: RouteReading, share: number) =>
  r.connected &&
  r.healthy &&
  r.waits !== true &&
  r.unavailable !== true &&
  r.streams < r.maxStreams &&
  r.windows.length > 0 &&
  r.windows.every(
    (w) => w.limit !== null && w.remaining - w.reserved >= w.limit * share
  );

const modelsIn = ({ routes }: Reading, provider: string) => [
  ...Map.groupBy(
    routes.filter((r) => r.provider === provider),
    (r) => r.model
  ),
];

// Two of them can have refused a request in between, whatever the others had.
const twoStopped = (
  provider: string,
  before: Reading | undefined,
  row: Reading
) => {
  const own = new Map(before && modelsIn(before, provider));
  return modelsIn(row, provider).some(([model, routes]) => {
    const took = new Set(
      own.get(model)?.flatMap((r) => (takes(r, anyLeft) ? [r.account] : []))
    );
    return (
      routes.filter((r) => took.has(r.account) && !takes(r, anyLeft)).length >=
      tried
    );
  });
};

const twoCould = (provider: string, row: Reading) => {
  const models = modelsIn(row, provider);
  return (
    models.length > 0 &&
    models.every(
      ([, routes]) => routes.filter((r) => takes(r, enoughLeft)).length >= tried
    )
  );
};

/** Whether the readings speak against anybody having been refused for lack of
 * room in these quarters: in each stored minute two accounts could take a
 * request for each model, and no two stopped between one and the next. The last reading before the quarters and the first one
 * after them count too, since a limit can run empty or refill in the seconds
 * between a reading and a quarter. Nobody can see here whether a request was
 * refused for another reason. The writer knows it, so its word can replace
 * this. The balances have to be the stored ones, with every booking, since the
 * gateway chose by those. */
export const hadRoom = (
  provider: string,
  quarters: readonly number[],
  stored: readonly Reading[]
) => {
  if (quarters.length === 0) {
    return true;
  }
  if (quarters.length > mostInARow) {
    return false;
  }
  const from = Math.min(...quarters);
  const to = Math.max(...quarters) + quarter;
  // A capture that failed is a part of the gap.
  const read = stored.filter((row) => row.unavailable !== true);
  const first = read.findLastIndex((row) => row.at < from);
  const last = read.findIndex((row) => row.at >= to);
  return read
    .slice(Math.max(0, first), last === -1 ? undefined : last + 1)
    .every(
      (row, i, all) =>
        twoCould(provider, row) && !twoStopped(provider, all[i - 1], row)
    );
};
