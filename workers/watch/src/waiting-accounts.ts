import { leftIn, patternOf, statesIn, withReady } from "./capture-format.ts";
import type { RouteState } from "./capture-format.ts";
import { minute } from "./page-quarters.ts";
import type { Reading } from "./readings.ts";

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

/** One account in each minute. A month of minutes repeats a few layouts, and they
 * already say it, so each minute only holds the number of its layout. */
interface Timeline {
  readonly layouts: readonly (Account | undefined)[];
  readonly at: Uint32Array;
}
const accountAt = ({ at, layouts }: Timeline, i: number) =>
  layouts[at[i] ?? layouts.length];

// One model family's week can be empty for days, and says nothing about a refusal
// of the other models. Codex limits have no name and hold for all of them.
const everyModel = (name: string | undefined) =>
  name === undefined || name === "five_hour" || name === "seven_day";

/** A limit with less than one percent left explains the wait. With more accounts,
 * or the same work on others, it might not have run empty, so the plan must not
 * take the wait for given. */
const ranEmpty = (row: Reading | undefined, key: string) =>
  row !== undefined &&
  leftIn(row, key).some(
    ({ claudeWindow, limit, remaining }) =>
      everyModel(claudeWindow) && limit !== null && remaining < limit / 100
  );

/** The minutes in which one account waits, with the ready ones between two waits
 * in which it took nothing. */
const waitsOf = (rows: readonly Reading[], key: string, line: Timeline) => {
  const waits: number[] = [];
  for (let i = 0; i < rows.length; i += 1) {
    if (accountAt(line, i)?.waits !== true) {
      continue;
    }
    const from = waits.at(-1) ?? i;
    const [since, now] = [rows[from]?.at ?? 0, rows[i]?.at ?? 0];
    if (
      i > from + 1 &&
      now - since <= nextTry &&
      tookNothing(rows.slice(from, i + 1), key)
    ) {
      for (let ready = from + 1; ready < i; ready += 1) {
        if (accountAt(line, ready)?.read === true) {
          waits.push(ready);
        }
      }
    }
    waits.push(i);
  }
  return waits;
};

/** After a refusal an account takes no new request for a while. The capture
 * stores that as not healthy, although its use and its limits are read as
 * always. The plan needs both, so here it counts as healthy, and beside that it
 * is marked as waiting. */
export const markWaiting = (
  providers: readonly string[],
  rows: readonly Reading[]
): readonly Reading[] => {
  const numbers = new Map<object, number>();
  const layouts: ReadonlyMap<string, Account>[] = [];
  const at = new Uint32Array(rows.length);
  for (const [i, row] of rows.entries()) {
    const layout = patternOf(row) ?? row;
    const number = numbers.get(layout) ?? layouts.length;
    if (number === layouts.length) {
      numbers.set(layout, number);
      layouts.push(accountsOf(row, providers));
    }
    at[i] = number;
  }
  const waiting = new Set(
    layouts.flatMap((accounts) =>
      [...accounts].flatMap(([key, { waits }]) => (waits ? [key] : []))
    )
  );
  const ready = new Map<number, Map<string, ReadonlySet<string>>>();
  const marks = new Map<number, Set<string>>();
  for (const key of waiting) {
    const line = { at, layouts: layouts.map((accounts) => accounts.get(key)) };
    // What a provider refuses for good shows only while the account is ready: in
    // the last such minute, or else in the first one.
    const readyAt = (i: number) => {
      const own = accountAt(line, i);
      return own?.read === true && !own.waits ? own.refused : undefined;
    };
    let next = 0;
    while (next < at.length && !readyAt(next)) {
      next += 1;
    }
    let refused = readyAt(next) ?? new Set<string>();
    for (const i of waitsOf(rows, key, line)) {
      for (; next <= i; next += 1) {
        refused = readyAt(next) ?? refused;
      }
      if (accountAt(line, i)?.waits === true) {
        const own = ready.get(i) ?? new Map<string, ReadonlySet<string>>();
        ready.set(i, own.set(key, refused));
      }
      if (!ranEmpty(rows[i], key)) {
        const own = marks.get(i) ?? new Set<string>();
        marks.set(i, own.add(key));
      }
    }
  }
  const mark = withReady();
  return rows.map((row, i) => {
    const [own, waits] = [ready.get(i), marks.get(i)];
    return own || waits ? mark(row, own ?? new Map(), waits ?? new Set()) : row;
  });
};
