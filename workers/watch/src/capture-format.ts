import { Schema } from "effect";

import { invalidHistory } from "./aliases.ts";
import {
  accountKey,
  compile,
  packCapture,
  replaceAccounts,
} from "./capture-layout.ts";
import type { Envelope, LayoutCache } from "./capture-layout.ts";
import { RecordedMinute } from "./contracts.ts";
import { withPosition } from "./reading-order.ts";
import type { Reading, RouteReading } from "./readings.ts";

type Minute = typeof RecordedMinute.Type;
const numberAt = (values: readonly number[], i: number) => {
  const value = values[i];
  if (value === undefined) {
    throw invalidHistory();
  }
  return value;
};

const expand = (
  pattern: ReturnType<typeof compile>,
  values: readonly number[],
  order: readonly number[]
) => {
  const rows = pattern.entries.map(({ s, offset }) => ({
    ...s,
    observedAt: numberAt(values, offset),
    streams: numberAt(values, offset + 1),
    windows: s.windows.map((term, j) => {
      const k = offset + 2 + j * 4;
      const reset = numberAt(values, k + 3);
      return {
        ...term,
        observedAt: numberAt(values, k),
        remaining: numberAt(values, k + 1),
        reserved: numberAt(values, k + 2),
        resetAt: reset === -1 ? null : reset,
      };
    }),
  }));
  return pattern.links.map(({ at, windowsAt, ids, model }, i) => {
    const row = rows[at];
    const owner = rows[windowsAt];
    if (!row || !owner) {
      throw invalidHistory();
    }
    return withPosition(
      {
        ...row,
        model,
        windows: ids.map((id) => {
          const w = owner.windows[id];
          if (!w) {
            throw invalidHistory();
          }
          return w;
        }),
      },
      numberAt(order, i)
    );
  });
};

const patterns = new WeakMap<Reading, Compact>();
// Only verified v2 captures have this view. Each link uses
// at for route state and windowsAt for the account's counter indexes.
// order[i] belongs to links[i] even for ties.
export const compactCapture = (row: Reading) => patterns.get(row);
export const patternOf = (row: Reading) => patterns.get(row)?.pattern;
export const providersOf = (row: Reading) =>
  patternOf(row)?.providers ?? row.routes.map((r) => r.provider);
export const includesProvider = (row: Reading, provider: string) =>
  patternOf(row)?.providers.has(provider) ??
  row.routes.some((r) => r.provider === provider);

export const compactWindows = (row: Reading, provider: string) => {
  const source = patterns.get(row);
  const counters = source?.pattern.privateCounters?.get(provider);
  if (!source || !counters) {
    return;
  }
  const { values } = source;
  return counters.map((w) => {
    const reset = numberAt(values, w.offset + 3);
    return {
      key: w.key,
      claudeWindow: w.claudeWindow,
      provider,
      account: w.account,
      bucket: w.bucket,
      unit: w.unit,
      kind: w.kind,
      shared: w.shared,
      remaining: numberAt(values, w.offset + 1),
      limit: w.limit,
      periodMs: w.periodMs,
      resetAt: reset === -1 ? null : reset,
      observedAt: numberAt(values, w.offset),
      cadence: w.cadence,
      timeZone: w.timeZone,
      models: w.models,
    };
  });
};

export const compactFresh = (
  row: Reading,
  provider: string,
  through: number,
  gap: number,
  balanceAt = through
) => {
  const source = patterns.get(row);
  const counters = source?.pattern.privateCounters?.get(provider);
  if (!source || !counters) {
    return;
  }
  const { values } = source;
  const current = (n: number, until: number) => n <= row.at && until - n < gap;
  return (
    row.unavailable !== true &&
    source.pattern.entries.every(
      ({ s, offset }) =>
        s.provider !== provider || current(numberAt(values, offset), through)
    ) &&
    counters.every((w) => {
      const reset = numberAt(values, w.offset + 3);
      return (
        current(numberAt(values, w.offset), balanceAt) &&
        (reset === -1 || reset > balanceAt)
      );
    })
  );
};

interface Compact {
  readonly pattern: ReturnType<typeof compile>;
  readonly values: readonly number[];
  readonly order: readonly number[];
}
const remember = (
  { at, regular, unavailable, unmeasured }: Omit<Reading, "routes">,
  source: Compact
): Minute => {
  const sample = {
    at,
    ...(regular !== undefined && { regular }),
    ...(unavailable === true && { unavailable }),
    ...(unmeasured !== undefined && { unmeasured }),
    get routes() {
      return expand(source.pattern, source.values, source.order);
    },
  };
  patterns.set(sample, source);
  return sample;
};

export const openCapture = (
  raw: Envelope,
  order: readonly number[],
  cache?: LayoutCache
): Minute => {
  const { v, layout: text, routes: times, values: balances, ...meta } = raw;
  const observedAt = times.map((time) => time.observedAt);
  const pattern = cache?.get(text) ?? compile(text);
  // Every minute already retains its layout. Keep the index for this
  // snapshot so a recurring layout never allocates a second copy.
  cache?.set(text, pattern);
  if (
    pattern.links.length !== order.length ||
    order.some((i) => i >= order.length) ||
    observedAt.length !== pattern.entries.length + pattern.windows ||
    balances.length + observedAt.length !== pattern.length
  ) {
    throw invalidHistory();
  }
  // Restore can inspect all observation times without mistaking future
  // reset dates for observations. Interleave the numeric fields once
  // here for indexed access throughout aggregation and replay.
  const values: number[] = [];
  values.length = pattern.length;
  let time = 0;
  let balance = 0;
  const take = (min: number) => {
    const value = numberAt(balances, balance);
    balance += 1;
    if (!Number.isSafeInteger(value) || value < min) {
      throw invalidHistory();
    }
    return value;
  };
  for (const { s } of pattern.entries) {
    values[time + balance] = numberAt(observedAt, time);
    values[time + balance + 1] = take(0);
    time += 1;
    for (const _window of s.windows) {
      const index = time + balance;
      values[index] = numberAt(observedAt, time);
      values[index + 1] = take(0);
      values[index + 2] = take(0);
      values[index + 3] = take(-1);
      time += 1;
    }
  }
  return remember(meta, { pattern, values, order });
};

const decodeMinute = Schema.decodeUnknownSync(RecordedMinute);

/** The same minute with other readings of the same routes, in their order. A
 * compact capture stays one. */
export const recapture = (
  row: Reading,
  routes: readonly RouteReading[],
  cache: LayoutCache
): Reading => {
  const source = patterns.get(row);
  if (!source) {
    return { ...row, routes };
  }
  const { at, regular, unmeasured } = row;
  return openCapture(
    packCapture(
      decodeMinute({
        at,
        ...(regular !== undefined && { regular }),
        ...(unmeasured !== undefined && { unmeasured }),
        routes,
      })
    ),
    source.order,
    cache
  );
};

/** The same minute with other reset dates. A compact capture stays one. */
export const withResets = (
  row: Reading,
  provider: string,
  dated: (bucket: string, resetAt: number) => number
): Reading => {
  const source = patterns.get(row);
  if (!source) {
    return {
      ...row,
      routes: row.routes.map((r) =>
        r.provider === provider
          ? {
              ...r,
              windows: r.windows.map((w) => ({
                ...w,
                resetAt: w.resetAt === null ? null : dated(w.bucket, w.resetAt),
              })),
            }
          : r
      ),
    };
  }
  const { pattern, order } = source;
  const values = [...source.values];
  for (const { s, offset } of pattern.entries) {
    if (s.provider === provider) {
      for (const [i, w] of s.windows.entries()) {
        const at = offset + 5 + i * 4;
        const resetAt = numberAt(values, at);
        if (resetAt !== -1) {
          values[at] = dated(w.bucket, resetAt);
        }
      }
    }
  }
  return remember(row, { pattern, values, order });
};

/** The same minutes with some accounts as another layout has them, or without
 * them. `added` gives the values of those accounts. */
export const relaid = (
  others: ReadonlyMap<string, Compact["pattern"] | undefined>,
  added?: (at: number) => readonly number[]
) => {
  const known = new Map<object, ReturnType<typeof replaceAccounts>>();
  return (row: Reading): Reading => {
    const source = patterns.get(row);
    if (!source) {
      return {
        ...row,
        routes: row.routes.filter((r) => !others.has(accountKey(r))),
      };
    }
    if (!known.has(source.pattern)) {
      known.set(source.pattern, replaceAccounts(source.pattern, others));
    }
    const pattern = known.get(source.pattern);
    if (!pattern) {
      return row;
    }
    return remember(row, {
      pattern,
      values: added ? [...source.values, ...added(row.at)] : source.values,
      order: pattern.kept.map((i) => numberAt(source.order, i)),
    });
  };
};

/** The same minutes without some accounts of a provider. */
export const withoutAccounts = (provider: string, left: ReadonlySet<string>) =>
  relaid(
    new Map(
      [...left].map((account) => [accountKey({ account, provider }), undefined])
    )
  );
