import { Schema } from "effect";

import { invalidHistory } from "./aliases.ts";
import {
  accountKey,
  compile,
  omitAccounts,
  packCapture,
  readyAccounts,
} from "./capture-layout.ts";
import type { Envelope, LayoutCache } from "./capture-layout.ts";
import { RecordedMinute } from "./contracts.ts";
import { replayPosition, withPosition } from "./reading-order.ts";
import type { Reading, RouteReading, WindowReading } from "./readings.ts";
import { refilledFrom } from "./subscription-cycle.ts";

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

const marked = <T extends RouteReading>(
  routes: readonly T[],
  waits: ReadonlySet<string>
): readonly T[] =>
  routes.map((route) => {
    if (!waits.has(accountKey(route))) {
      return route;
    }
    const rank = replayPosition(route);
    const own = { ...route, waits: true as const };
    return rank === undefined ? own : withPosition(own, rank);
  });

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
  balanceAt = through,
  balanceGap = gap
) => {
  const source = patterns.get(row);
  const counters = source?.pattern.privateCounters?.get(provider);
  if (!source || !counters) {
    return;
  }
  const { values } = source;
  const current = (n: number, until: number, longest = gap) =>
    n <= row.at && until - n < longest;
  return (
    row.unavailable !== true &&
    source.pattern.entries.every(
      ({ s, offset }) =>
        s.provider !== provider || current(numberAt(values, offset), through)
    ) &&
    counters.every((w) => {
      const reset = numberAt(values, w.offset + 3);
      return (
        current(numberAt(values, w.offset), balanceAt, balanceGap) &&
        (reset === -1 || reset > balanceAt)
      );
    })
  );
};

interface Filled {
  /** What a capture stored in this minute, if anything. */
  readonly stored: Reading | undefined;
  readonly providers: ReadonlySet<string>;
}
interface Compact {
  readonly pattern: ReturnType<typeof compile>;
  readonly values: readonly number[];
  readonly order: readonly number[];
  /** The accounts that take no new request in this minute, by their key. Only the
   * plan sets it. It is no part of the layout, since almost every such minute
   * would have a layout of its own. */
  readonly waits?: ReadonlySet<string> | undefined;
  readonly filled?: Filled | undefined;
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
      const routes = expand(source.pattern, source.values, source.order);
      return source.waits ? marked(routes, source.waits) : routes;
    },
  };
  patterns.set(sample, source);
  return sample;
};

const minuteMs = 60_000;
/** How far from a whole minute a Claude date still means that minute. */
const resetNoiseMs = 5000;

// Claude works the end of a limit out anew for every answer, so its date moves
// by up to about a second within one period. The proxy evens that out to the
// whole minute (`evenReset` in examples/cliproxy). Captures from before it did
// keep the dates as they came, so they are evened out here for every reader.
// What is stored does not change.
const evenReset = (
  { billing, provider }: Pick<RouteReading, "billing" | "provider">,
  resetAt: number
) => {
  const whole = Math.round(resetAt / minuteMs) * minuteMs;
  return resetAt !== -1 &&
    provider === "claude" &&
    billing === "quota" &&
    Math.abs(resetAt - whole) <= resetNoiseMs
    ? whole
    : resetAt;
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
    for (const { limit } of s.windows) {
      const index = time + balance;
      const observed = numberAt(observedAt, time);
      const remaining = take(0);
      const reserved = take(0);
      const given = take(-1);
      const reset = evenReset(s, given);
      // The proxy accepts no answer after the evened end. So its period was
      // over in this capture, as in one that lacks the account for that reason
      // (`bridgeReadings`).
      const ended = given > meta.at && reset <= meta.at;
      values[index] = ended ? refilledFrom(observed, reset) : observed;
      values[index + 1] = ended ? (limit ?? remaining) : remaining;
      values[index + 2] = ended ? 0 : reserved;
      values[index + 3] = ended ? -1 : reset;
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

/** A minute that nobody read, or not in full, as the plan fills it for some
 * providers. */
export const filledMinute = (
  at: number,
  routes: readonly RouteReading[],
  filled: Filled,
  cache: LayoutCache
): Reading => {
  const minute = openCapture(
    packCapture(
      decodeMinute({
        at,
        routes: routes.map(({ waits: _waits, ...route }) => route),
      })
    ),
    routes.map((_, i) => i),
    cache
  );
  const source = patterns.get(minute);
  if (!source) {
    throw invalidHistory();
  }
  const { stored } = filled;
  return remember(minute, {
    ...source,
    filled,
    // Without an account that is kept apart, a place can lie past the last route.
    order: routes.map((route) => replayPosition(route) ?? 0),
    waits: stored && patterns.get(stored)?.waits,
  });
};
export const isFilled = (row: Reading) =>
  patterns.get(row)?.filled !== undefined;
/** The minutes without what the plan filled in them. A provider that it filled
 * them for keeps them. */
export const asStored = (rows: readonly Reading[], provider?: string) =>
  rows.some(isFilled)
    ? rows.flatMap((row) => {
        const filled = patterns.get(row)?.filled;
        return !filled ||
          (provider !== undefined && filled.providers.has(provider))
          ? [row]
          : (filled.stored ?? []);
      })
    : rows;

/** The same minute with other reset dates. A compact capture stays one. */
export const withResets = (
  row: Reading,
  provider: string,
  dated: (bucket: string, resetAt: number) => number | null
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
  const { pattern } = source;
  const values = [...source.values];
  for (const { s, offset } of pattern.entries) {
    if (s.provider === provider) {
      for (const [i, w] of s.windows.entries()) {
        const at = offset + 5 + i * 4;
        const resetAt = numberAt(values, at);
        if (resetAt !== -1) {
          values[at] = dated(w.bucket, resetAt) ?? -1;
        }
      }
    }
  }
  return remember(row, { ...source, values });
};

/** A subscription limit, the same in each minute. */
export interface QuotaLimit {
  readonly key: string;
  readonly provider: string;
  readonly limit: number | null;
  readonly periodMs: number | null;
}
interface Place extends QuotaLimit {
  readonly offsets: number[];
}
/** Names one subscription limit across the places that show it. */
export const balanceKey = (provider: string, bucket: string) =>
  JSON.stringify([provider, bucket]);

// A month of minutes repeats a few layouts, and they already say where each
// subscription limit is. One that accounts share is in several places.
const places = new WeakMap<object, readonly Place[]>();
const quotaPlaces = (pattern: Compact["pattern"]) => {
  const known = places.get(pattern);
  if (known) {
    return known;
  }
  const own = new Map<string, Place>();
  for (const { s, offset } of pattern.entries) {
    for (const [i, { bucket, kind, limit, periodMs }] of s.windows.entries()) {
      if (s.billing === "quota" && kind === "quota") {
        const key = balanceKey(s.provider, bucket);
        const { provider } = s;
        const place = own.get(key) ?? {
          key,
          limit,
          offsets: [],
          periodMs,
          provider,
        };
        place.offsets.push(offset + 2 + i * 4);
        own.set(key, place);
      }
    }
  }
  const list = [...own.values()];
  places.set(pattern, list);
  return list;
};

/** The same minute with other balances of subscription limits, each asked for
 * once. A compact capture stays one. */
export const withBalances = (
  row: Reading,
  // A month at the largest size has millions of balances, so none of them
  // becomes an object.
  balanceOf: (
    quota: QuotaLimit,
    remaining: number,
    observedAt: number,
    resetAt: number | null
  ) => number
): Reading => {
  const source = patterns.get(row);
  if (!source) {
    const asked = new Map<string, { from: number; to: number }>();
    const settled = (provider: string, w: WindowReading) => {
      const key = balanceKey(provider, w.bucket);
      const { remaining } = w;
      const answer = asked.get(key) ?? {
        from: remaining,
        to: balanceOf(
          { key, limit: w.limit, periodMs: w.periodMs, provider },
          remaining,
          w.observedAt,
          w.resetAt
        ),
      };
      asked.set(key, answer);
      // Places that disagree about a limit still do afterwards.
      return answer.from === remaining ? answer.to : remaining;
    };
    return {
      ...row,
      routes: row.routes.map((r) => {
        if (r.billing !== "quota") {
          return r;
        }
        const windows = r.windows.map((w) =>
          w.kind === "quota" ? { ...w, remaining: settled(r.provider, w) } : w
        );
        const rank = replayPosition(r);
        return rank === undefined
          ? { ...r, windows }
          : withPosition({ ...r, windows }, rank);
      }),
    };
  }
  const { pattern } = source;
  let values: number[] | undefined;
  for (const place of quotaPlaces(pattern)) {
    const { offsets } = place;
    const [first = 0] = offsets;
    const reset = numberAt(source.values, first + 3);
    const remaining = numberAt(source.values, first + 1);
    const settled = balanceOf(
      place,
      remaining,
      numberAt(source.values, first),
      reset === -1 ? null : reset
    );
    if (settled !== remaining) {
      values ??= [...source.values];
      for (const offset of offsets) {
        if (values[offset + 1] === remaining) {
          values[offset + 1] = settled;
        }
      }
    }
  }
  return values ? remember(row, { ...source, values }) : row;
};

/** The same minutes without some accounts of a provider. */
export const withoutAccounts = (
  provider: string,
  left: ReadonlySet<string>
) => {
  const known = new Map<object, ReturnType<typeof omitAccounts>>();
  return (row: Reading): Reading => {
    const source = patterns.get(row);
    if (!source) {
      return {
        ...row,
        routes: row.routes.filter(
          (r) => r.provider !== provider || !left.has(r.account)
        ),
      };
    }
    const pattern =
      known.get(source.pattern) ?? omitAccounts(source.pattern, provider, left);
    known.set(source.pattern, pattern);
    return remember(row, {
      ...source,
      pattern,
      order: pattern.kept.map((i) => numberAt(source.order, i)),
    });
  };
};

/** What one minute says of an account's model, without a figure. */
export interface RouteState extends Pick<
  RouteReading,
  "billing" | "connected" | "healthy" | "model" | "provider"
> {
  /** Names the account across providers. */
  readonly key: string;
  readonly hold?: object | undefined;
  readonly unavailable?: boolean | undefined;
  /** Whether it has any limit. */
  readonly read: boolean;
}
export const statesIn = (row: Reading): readonly RouteState[] => {
  const pattern = patternOf(row);
  if (!pattern) {
    return row.routes.map((r) => ({
      ...r,
      key: accountKey(r),
      read: r.windows.length > 0,
    }));
  }
  return pattern.links.flatMap(({ at, ids, model }) => {
    const s = pattern.entries[at]?.s;
    return s ? [{ ...s, key: accountKey(s), model, read: ids.length > 0 }] : [];
  });
};

// Where the limits of each account are, once per layout.
const owners = new WeakMap<
  object,
  ReadonlyMap<string, Compact["pattern"]["entries"][number]>
>();
/** What is left of each limit of one account. It builds no route, since a month
 * asks for it very often. */
export const leftIn = (row: Reading, key: string) => {
  const source = patterns.get(row);
  if (!source) {
    const own = row.routes.find(
      (r) => r.windows.length > 0 && accountKey(r) === key
    );
    return (own?.windows ?? []).map(
      ({ bucket, claudeWindow, limit, remaining }) => ({
        bucket,
        claudeWindow,
        limit,
        remaining,
      })
    );
  }
  const { pattern, values } = source;
  const entries =
    owners.get(pattern) ??
    new Map(
      pattern.entries
        .filter(({ s }) => s.windows.length > 0)
        .map((entry) => [accountKey(entry.s), entry])
    );
  owners.set(pattern, entries);
  const entry = entries.get(key);
  return (entry?.s.windows ?? []).map(({ bucket, claudeWindow, limit }, i) => ({
    bucket,
    claudeWindow,
    limit,
    remaining: numberAt(values, (entry?.offset ?? 0) + 3 + i * 4),
  }));
};

/** The same minutes with the accounts healthy that waited, each by its key with
 * the models that stay out. `waits` names those that take no new request. */
export const withReady = () => {
  const known = new Map<object, Map<string, Compact["pattern"]>>();
  // Minutes that differed only in who waited have one layout afterwards.
  const same = new Map<string, Compact["pattern"]>();
  const readyIn = (
    pattern: Compact["pattern"],
    ready: ReadonlyMap<string, ReadonlySet<string>>
  ) => {
    if (ready.size === 0) {
      return pattern;
    }
    const name = JSON.stringify(
      [...ready].map(([key, refused]) => [key, [...refused]])
    );
    const own = known.get(pattern) ?? new Map<string, Compact["pattern"]>();
    known.set(pattern, own);
    const before = own.get(name);
    if (before) {
      return before;
    }
    const made = readyAccounts(pattern, ready);
    const text = JSON.stringify([made.entries, made.links]);
    const layout = same.get(text) ?? made;
    same.set(text, layout);
    own.set(name, layout);
    return layout;
  };
  return (
    row: Reading,
    ready: ReadonlyMap<string, ReadonlySet<string>>,
    waits: ReadonlySet<string>
  ): Reading => {
    const source = patterns.get(row);
    if (source) {
      return remember(row, {
        ...source,
        pattern: readyIn(source.pattern, ready),
        ...(waits.size > 0 && { waits }),
      });
    }
    const routes = row.routes.map((route) => {
      const refused = ready.get(accountKey(route));
      if (!refused || refused.has(route.model)) {
        return route;
      }
      const rank = replayPosition(route);
      const own = { ...route, healthy: true };
      return rank === undefined ? own : withPosition(own, rank);
    });
    return { ...row, routes: marked(routes, waits) };
  };
};
