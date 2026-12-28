import { leftIn, patternOf, statesIn, withWaiting } from "../src/capture-format.ts";
import type { RouteState } from "../src/capture-format.ts";
import { minute } from "../src/page-quarters.ts";
import type { Reading } from "../src/readings.ts";

// Without a time from the provider the gateway tries an account again after a
// minute, so it looks ready until its next request. Ten minutes are a guess.
const nextTry = 10 * minute;

interface Account {
  readonly read: boolean;
  /** It takes no new request, although it is connected and was read. */
  readonly waits: boolean;
  /** The models it can't serve while it serves others. */
  readonly refused: ReadonlySet<string>;
}

const refuses = (state: RouteState) =>
  state.billing === "quota" &&
  state.connected &&
  !state.healthy &&
  state.unavailable !== true &&
  state.hold === undefined;

const accountsOf = (row: Reading, providers: readonly string[]) =>
  new Map(
    [
      ...Map.groupBy(
        statesIn(row).filter((s) => providers.includes(s.provider)),
        (s) => s.key
      ),
    ].map(([key, own]): [string, Account] => {
      const read = own.some((s) => s.read);
      const waits = read && own.every(refuses);
      const refused = waits ? [] : own.filter((s) => !s.healthy);
      return [
        key,
        { read, refused: new Set(refused.map((s) => s.model)), waits },
      ];
    })
  );

/** Whether an account took less than one percent of each limit in these minutes.
 * Providers report whole percents, so less can be rounding. A refill gives
 * nothing back. */
const tookNothing = (rows: readonly Reading[], key: string) => {
  const taken = new Map<string, number>();
  const last = new Map<string, number>();
  for (const row of rows) {
    for (const { bucket, limit, remaining } of leftIn(row, key)) {
      const fell = (last.get(bucket) ?? remaining) - remaining;
      const sum = (taken.get(bucket) ?? 0) + Math.max(0, fell);
      if (limit !== null && sum >= limit / 100) {
        return false;
      }
      taken.set(bucket, sum);
      last.set(bucket, remaining);
    }
  }
  return true;
};

/** The minutes in which one account waits, with the ready ones between two waits
 * in which it took nothing. */
const waitsOf = (
  rows: readonly Reading[],
  key: string,
  accountIn: (row: Reading) => Account | undefined
) => {
  const waits = new Set<number>();
  let last: number | undefined;
  for (const [i, row] of rows.entries()) {
    if (accountIn(row)?.waits !== true) {
      continue;
    }
    waits.add(i);
    const from = last ?? i;
    last = i;
    const since = rows[from];
    if (i === from + 1 || !since || row.at - since.at > nextTry) {
      continue;
    }
    const between = rows.slice(from, i + 1);
    if (tookNothing(between, key)) {
      for (const [n, each] of between.entries()) {
        if (accountIn(each)?.read === true) {
          waits.add(from + n);
        }
      }
    }
  }
  return waits;
};

/** After a refusal an account takes no new request for a while. The capture
 * stores that as not healthy, although its use and its limits are read as
 * always. The plan needs both, so here it counts as healthy and carries a mark. */
export const markWaiting = (
  providers: readonly string[],
  rows: readonly Reading[]
): readonly Reading[] => {
  // A month of minutes repeats a few layouts, and they already say it.
  const known = new Map<object, ReadonlyMap<string, Account>>();
  const accountsIn = (row: Reading) => {
    const layout = patternOf(row) ?? row;
    const accounts = known.get(layout) ?? accountsOf(row, providers);
    known.set(layout, accounts);
    return accounts;
  };
  const waiting = new Set<string>();
  for (const row of rows) {
    for (const [key, { waits }] of accountsIn(row)) {
      if (waits) {
        waiting.add(key);
      }
    }
  }
  const marks = new Map<number, Map<string, ReadonlySet<string>>>();
  for (const key of waiting) {
    const accountIn = (row: Reading) => accountsIn(row).get(key);
    const isReady = (row: Reading) => {
      const own = accountIn(row);
      return own?.read === true && !own.waits;
    };
    const waits = waitsOf(rows, key, accountIn);
    // A provider can refuse one model for good. While the account waits nothing
    // shows that, so the last ready minute tells, or else the first one.
    const ready = rows.find(isReady);
    let refused = ready && accountIn(ready)?.refused;
    for (const [i, row] of rows.entries()) {
      if (isReady(row)) {
        refused = accountIn(row)?.refused;
      }
      if (waits.has(i)) {
        const at = marks.get(i) ?? new Map<string, ReadonlySet<string>>();
        marks.set(i, at.set(key, refused ?? new Set()));
      }
    }
  }
  const mark = withWaiting();
  return rows.map((row, i) => {
    const own = marks.get(i);
    return own ? mark(row, own) : row;
  });
};
