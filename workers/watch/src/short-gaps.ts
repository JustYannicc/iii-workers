import { carried } from "./bridged-readings.ts";
import { filledMinute, includesProvider, statesIn } from "./capture-format.ts";
import type { LayoutCache } from "./capture-layout.ts";
import { limit as whole, session } from "./claude-inventory.ts";
import { limitsAcross, routesOf } from "./gap-limits.ts";
import type { Edges, Proven } from "./gap-limits.ts";
import type { EpochRange, OperationalBucket } from "./history.ts";
import { minute } from "./page-quarters.ts";
import { reserveUnits } from "./projection.ts";
import { replayPosition, withPosition } from "./reading-order.ts";
import { DEFAULT_MAX_SAMPLE_GAP_MS } from "./readings.ts";
import type { Reading, RouteReading, WindowReading } from "./readings.ts";
import { unreadAccounts } from "./unread-accounts.ts";
import { hadRoom, unsealedAround } from "./unsealed-quarters.ts";

// A tenth of five hours. If the work of that time never came, it is half of a
// reserve of a fifth, at an even pace.
const longestGap = 30 * minute;
// How old a carried balance looks. The plan estimates the end of a period from
// there, as it does from a real answer.
const carriedAge = 2 * minute;

interface Options {
  /** The providers whose limits the plan counts one by one. */
  readonly counted: ReadonlySet<string>;
  readonly counters: readonly OperationalBucket[];
  readonly reserve: number;
  /** The same minutes with the balances as they were stored. */
  readonly seen: readonly Reading[];
  readonly weeks: readonly EpochRange[];
}

interface Proof extends Edges {
  readonly provider: string;
  readonly before: Reading;
  readonly after: Reading;
  readonly limits: ReadonlyMap<string, Proven>;
  readonly unsealed: readonly number[];
}

// Every account of the provider was read, and nobody holds one back.
const isWhole = (row: Reading | undefined, provider: string) =>
  row !== undefined &&
  row.unavailable !== true &&
  includesProvider(row, provider) &&
  unreadAccounts(row, provider).size === 0 &&
  statesIn(row).every(
    (s) => s.provider !== provider || (s.connected && s.hold === undefined)
  );

// Two readings too far apart, or a capture that failed.
const holesIn = (rows: readonly Reading[]) =>
  rows.flatMap((row, i): Edges[] => {
    const before = rows[i - 1];
    if (before && row.at - before.at >= DEFAULT_MAX_SAMPLE_GAP_MS) {
      return [{ from: i - 1, to: i }];
    }
    return row.unavailable === true ? [{ from: i, to: i }] : [];
  });

const edgesOf = (
  rows: readonly Reading[],
  provider: string,
  holes: readonly Edges[]
) => {
  const edges = new Map<number, Edges>();
  for (const hole of holes) {
    let { from, to } = hole;
    while (from >= 0 && !isWhole(rows[from], provider)) {
      from -= 1;
    }
    while (to < rows.length && !isWhole(rows[to], provider)) {
      to += 1;
    }
    edges.set(from, { from, to });
  }
  return [...edges.values()];
};

const lengthOf = (rows: readonly Reading[], { from, to }: Edges) =>
  (rows[to]?.at ?? Infinity) - (rows[from]?.at ?? -Infinity);

// Several gaps can hide as much together as one that is too long.
const shortEnough = (rows: readonly Reading[], all: readonly Edges[]) => {
  const long = new Set<Edges>();
  for (const first of all) {
    const at = rows[first.from]?.at ?? -Infinity;
    const near = all.filter(({ from }) => {
      const start = rows[from]?.at ?? -Infinity;
      return start >= at && start - at < session;
    });
    const together = near.reduce((sum, own) => sum + lengthOf(rows, own), 0);
    if (!(together <= longestGap)) {
      for (const own of near) {
        long.add(own);
      }
    }
  }
  return all.filter((own) => !long.has(own));
};

const ranEmpty = (limits: ReadonlyMap<string, Proven>) =>
  [...limits.values()].filter(
    ({ last, unseen }) => unseen > 0 && unseen === last.remaining
  ).length;

const prove = (
  rows: readonly Reading[],
  provider: string,
  edges: Edges,
  { reserve, seen, weeks }: Options,
  sealed: ReadonlySet<number>
): Proof | undefined => {
  const [before, after] = [rows[edges.from], rows[edges.to]];
  const week =
    before &&
    after &&
    weeks.find(({ from, to }) => before.at >= from && after.at < to);
  if (!week) {
    return;
  }
  const unsealed = unsealedAround(sealed, before.at, after.at);
  if (
    unsealed.some((bucket) => bucket < week.from || bucket >= week.to) ||
    !hadRoom(provider, unsealed, seen)
  ) {
    return;
  }
  const most = whole - reserveUnits(whole, reserve);
  const limits = limitsAcross(rows, provider, edges, most);
  // Two that lost all they had left can have refused somebody and be whole again.
  if (!limits || (unsealed.length > 0 && ranEmpty(limits) > 1)) {
    return;
  }
  return { ...edges, after, before, limits, provider, unsealed };
};

// The same route with other limits. Its place in the order goes along.
const withWindows = (
  route: RouteReading,
  change: Partial<RouteReading>
): RouteReading =>
  withPosition({ ...route, ...change }, replayPosition(route) ?? 0);

const carriedAt = (at: number, { before, limits, provider }: Proof) =>
  routesOf(before, provider).map((route) =>
    withWindows(route, {
      observedAt: at,
      streams: 0,
      windows: route.windows.map((w): WindowReading => {
        const own = limits.get(w.bucket);
        const answered = Math.min(at, own?.next.observedAt ?? at);
        if (own?.end !== undefined && at >= own.end) {
          return {
            ...w,
            observedAt: answered,
            remaining: whole,
            reserved: 0,
            resetAt: null,
          };
        }
        const unseen = own?.end !== undefined && at === own.end - 1;
        return {
          ...w,
          observedAt: Math.max(w.observedAt, answered - carriedAge),
          remaining: w.remaining - (unseen ? own.unseen : 0),
          reserved: 0,
        };
      }),
    })
  );

// A minute for each one that is missing, and the last instant of every period
// with use that nobody saw.
const timesIn = (rows: readonly Reading[], proof: Proof) => {
  const times = new Set<number>();
  for (let i = proof.from; i < proof.to; i += 1) {
    const [at, until] = [rows[i]?.at ?? 0, rows[i + 1]?.at ?? 0];
    if (until - at >= DEFAULT_MAX_SAMPLE_GAP_MS) {
      for (let own = at + minute; own < until; own += minute) {
        times.add(own);
      }
    }
  }
  for (const { end, unseen } of proof.limits.values()) {
    if (end !== undefined && unseen > 0) {
      times.add(end - 1);
    }
  }
  return times;
};

const fillWith = (
  rows: readonly Reading[],
  holes: readonly Edges[],
  counted: ReadonlySet<string>,
  proofs: readonly Proof[]
): readonly Reading[] => {
  const cache: LayoutCache = new Map();
  const stored = new Map(rows.map((row, i) => [row.at, i]));
  const times = new Set(proofs.flatMap((proof) => [...timesIn(rows, proof)]));
  for (const { from, to } of proofs) {
    for (const row of rows.slice(from + 1, to)) {
      times.add(row.at);
    }
  }
  // Another provider can have been read in these minutes, or not be proven.
  const routesAt = (at: number, provider: string, before: Reading) => {
    const proof = proofs.find(
      (own) =>
        own.provider === provider && at > own.before.at && at < own.after.at
    );
    if (proof) {
      return carriedAt(at, proof);
    }
    const own = routesOf(before, provider);
    if (stored.has(at)) {
      return own;
    }
    // The last instant of another provider's period can lie between two of its
    // readings. In a gap of its own that is not proven, it has none.
    return holes.some(
      ({ from, to }) =>
        at > (rows[from]?.at ?? Infinity) && at < (rows[to]?.at ?? 0)
    )
      ? []
      : own.map((route) =>
          withWindows(route, {
            observedAt: at,
            windows: route.windows.map((w) => carried(w, at)),
          })
        );
  };
  const filled = [...times].map((at) => {
    const index = stored.get(at);
    const row = index === undefined ? undefined : rows[index];
    const before = row ?? rows.findLast((own) => own.at < at);
    const providers = new Set([
      ...counted,
      ...(row?.routes.map((r) => r.provider) ?? []),
    ]);
    return filledMinute(
      at,
      before
        ? [...providers].flatMap((provider) => routesAt(at, provider, before))
        : [],
      row,
      cache
    );
  });
  return [...rows.filter((row) => !times.has(row.at)), ...filled].toSorted(
    (a, b) => a.at - b.at
  );
};

const withoutUnseen = (proof: Proof): Proof => ({
  ...proof,
  limits: new Map(
    [...proof.limits].map(([bucket, own]) => [bucket, { ...own, unseen: 0 }])
  ),
});

/** Fills a short gap for the plan, for each provider whose readings before and
 * after it belong together on every account. What the balances lost then counts
 * in the first minute after it. Any other gap stays, and what is stored does not
 * change.
 *
 * What a period took unseen is an upper estimate, so `least` leaves it out, for a
 * plan that promises "at least". `vouched` names the quarters without a sealed
 * record that the plan of a provider may take as if nobody lacked room in
 * them. */
export const fillShortGaps = (rows: readonly Reading[], options: Options) => {
  const vouched = new Map<string, ReadonlySet<number>>();
  const holes = holesIn(rows);
  if (holes.length === 0) {
    return { least: rows, rows, vouched };
  }
  const { counted, counters } = options;
  const sealed = new Set(counters.map((row) => row.bucket));
  const proofs = [...counted].flatMap((provider) => {
    const own = shortEnough(rows, edgesOf(rows, provider, holes)).flatMap(
      (edges) => prove(rows, provider, edges, options, sealed) ?? []
    );
    vouched.set(provider, new Set(own.flatMap((proof) => proof.unsealed)));
    return own;
  });
  if (proofs.length === 0) {
    return { least: rows, rows, vouched };
  }
  const filled = fillWith(rows, holes, counted, proofs);
  const converts = proofs.some(({ limits }) =>
    [...limits.values()].some(({ unseen }) => unseen > 0)
  );
  return {
    least: converts
      ? fillWith(rows, holes, counted, proofs.map(withoutUnseen))
      : filled,
    rows: filled,
    vouched,
  };
};
