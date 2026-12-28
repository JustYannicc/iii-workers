import { leftIn, patternOf, statesIn, withWaiting } from "./capture-format.ts";
import type { RouteState } from "./capture-format.ts";
import type { WaitMark } from "./capture-layout.ts";
import { minute } from "./page-quarters.ts";
import type { Reading } from "./readings.ts";

// Guesses, not measured. Without a time from the provider the gateway tries an
// account again after a minute, so it looks ready until the next request.
const nextTry = 10 * minute;
const longest = 1440 * minute;
const fewestMinutes = 60;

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

/** Adds up what an account takes from each limit, from the newest minute back.
 * A limit that refills takes nothing back. */
const useBack = (key: string) => {
  const taken: number[] = [];
  let later: ReturnType<typeof leftIn> = [];
  return {
    add(row: Reading) {
      const left = leftIn(row, key);
      for (const [i, { remaining }] of left.entries()) {
        const next = later[i]?.remaining ?? remaining;
        taken[i] = (taken[i] ?? 0) + Math.max(0, remaining - next);
      }
      later = left;
      return left;
    },
    /** Providers report whole percents, and less than one can be rounding. */
    none: () =>
      later.every(
        ({ limit }, i) => (taken[i] ?? 0) < (limit ?? Infinity) / 100
      ),
  };
};

const hasRoom = (left: ReturnType<typeof leftIn>) =>
  left.every(({ free, limit }) => limit === null || free >= limit / 100);

/** One account through all minutes. */
const follow = (
  rows: readonly Reading[],
  key: string,
  accountIn: (row: Reading) => Account | undefined
) => {
  const waits = new Set<number>();
  const readBetween = (from: number, to: number) =>
    rows
      .slice(from, to)
      .flatMap((row, i) => (accountIn(row)?.read === true ? [from + i] : []));
  const usedNothing = (minutes: readonly number[]) => {
    const use = useBack(key);
    for (const i of minutes.toReversed()) {
      const row = rows[i];
      if (row) {
        use.add(row);
      }
    }
    return use.none();
  };
  let last: number | undefined;
  for (const [i, row] of rows.entries()) {
    if (accountIn(row)?.waits !== true) {
      continue;
    }
    const before = last === undefined ? undefined : rows[last];
    if (
      last !== undefined &&
      before &&
      i > last + 1 &&
      row.at - before.at <= nextTry
    ) {
      const between = readBetween(last, i + 1);
      if (usedNothing(between)) {
        for (const at of between) {
          waits.add(at);
        }
      }
    }
    waits.add(i);
    last = i;
  }
  return waits;
};

// Whether an account was refused again and again for over a day, and took nothing
// since the first time although every limit had room. The pool can't rely on it.
const isIdle = (
  rows: readonly Reading[],
  key: string,
  waits: ReadonlySet<number>,
  accountIn: (row: Reading) => Account | undefined
) => {
  const use = useBack(key);
  const [earliest = rows.length] = waits;
  let end: number | undefined;
  let minutes = 0;
  for (let i = rows.length - 1; i >= earliest; i -= 1) {
    const row = rows[i];
    if (!row || accountIn(row)?.read !== true) {
      continue;
    }
    const left = use.add(row);
    if (!use.none()) {
      return false;
    }
    if (waits.has(i) && hasRoom(left)) {
      end ??= row.at;
      minutes += 1;
      if (end - row.at >= longest && minutes >= fewestMinutes) {
        return true;
      }
    }
  }
  return false;
};

/** After a refusal an account takes no new request for a while. The capture
 * stores that as not healthy, although its use and its limits are read as
 * always. The plan needs both, so here it counts as healthy and carries a mark.
 * Ready minutes between two waits carry it too if the account took nothing.
 *
 * Only in the newest minute an account can count as missing: then it keeps the
 * mark and is not healthy. */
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
  const marks = new Map<number, Map<string, WaitMark>>();
  for (const key of waiting) {
    const accountIn = (row: Reading) => accountsIn(row).get(key);
    const waits = follow(rows, key, accountIn);
    const last = rows.at(-1);
    const idle =
      last !== undefined &&
      accountIn(last)?.read === true &&
      isIdle(rows, key, waits, accountIn);
    // A provider can refuse one model for good. While the account waits nothing
    // shows that, so the last ready minute tells, or else the first one.
    const ready = rows.find((row) => {
      const own = accountIn(row);
      return own?.read === true && !own.waits;
    });
    let refused = ready && accountIn(ready)?.refused;
    for (const [i, row] of rows.entries()) {
      const own = accountIn(row);
      if (own?.read === true && !own.waits) {
        ({ refused } = own);
      }
      const missing = idle && row === last;
      if (waits.has(i) || missing) {
        const at = marks.get(i) ?? new Map<string, WaitMark>();
        at.set(key, { refused: refused ?? new Set(), serves: !missing });
        marks.set(i, at);
      }
    }
  }
  const mark = withWaiting();
  return rows.map((row, i) => {
    const own = marks.get(i);
    return own ? mark(row, own) : row;
  });
};

/** The accounts of a provider that count as missing, though they are connected. */
export const idleAccounts = (row: Reading, provider: string) =>
  new Set(
    row.routes.flatMap((r) =>
      r.provider === provider && r.waits === true && !r.healthy
        ? [r.account]
        : []
    )
  );
