import { filledMinute, includesProvider, statesIn } from "./capture-format.ts";
import type { LayoutCache } from "./capture-layout.ts";
import { limit as whole, session } from "./claude-inventory.ts";
import { limitsAcross, routesOf } from "./gap-limits.ts";
import type { Limit } from "./gap-limits.ts";
import type { EpochRange } from "./history.ts";
import { minute } from "./page-quarters.ts";
import { reserveUnits } from "./projection.ts";
import { replayPosition, withPosition } from "./reading-order.ts";
import { DEFAULT_MAX_SAMPLE_GAP_MS, LONGEST_CARRIED_MS } from "./readings.ts";
import type { Reading, WindowReading } from "./readings.ts";
import { unreadAccounts } from "./unread-accounts.ts";

// One or two lost captures, or a database that was away for a moment. A pool that
// stopped comes back later than that.
const longestGap = LONGEST_CARRIED_MS;
// A tenth of five hours. If the work of that time never came, it is half of a
// reserve of a fifth, at an even pace.
const mostTogether = 30 * minute;
// How old a carried balance looks. The plan estimates the end of a period from
// there, as it does from a real answer.
const carriedAge = 2 * minute;

interface Options {
  /** The providers whose limits the plan counts one by one. */
  readonly counted: ReadonlySet<string>;
  readonly reserve: number;
  readonly weeks: readonly EpochRange[];
}

/** The readings of one provider around a gap, by their place. */
interface Edges {
  readonly from: number;
  readonly to: number;
}

interface Proof extends Edges {
  readonly provider: string;
  readonly before: Reading;
  readonly after: Reading;
  readonly limits: ReadonlyMap<string, Limit>;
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

// Many gaps can hide as much together as one that is too long.
const shortEnough = (rows: readonly Reading[], all: readonly Edges[]) => {
  const long = new Set(all.filter((own) => lengthOf(rows, own) >= longestGap));
  for (const first of all) {
    const at = rows[first.from]?.at ?? -Infinity;
    const near = all.filter(({ from }) => {
      const start = rows[from]?.at ?? -Infinity;
      return start >= at && start - at < session;
    });
    const together = near.reduce((sum, own) => sum + lengthOf(rows, own), 0);
    if (together > mostTogether) {
      for (const own of near) {
        long.add(own);
      }
    }
  }
  return all.filter((own) => !long.has(own));
};

const prove = (
  rows: readonly Reading[],
  provider: string,
  { from, to }: Edges,
  { reserve, weeks }: Options
): Proof | undefined => {
  const [before, after] = [rows[from], rows[to]];
  if (
    !before ||
    !after ||
    !weeks.some((week) => before.at >= week.from && after.at < week.to)
  ) {
    return;
  }
  const most = whole - reserveUnits(whole, reserve);
  const limits = limitsAcross(provider, before, after, most);
  return limits && { after, before, from, limits, provider, to };
};

const carriedTo = (at: number, w: WindowReading, own: Limit | undefined) => {
  const answered = Math.min(at, own?.next.observedAt ?? at);
  return own?.end !== undefined && at >= own.end
    ? {
        ...w,
        observedAt: answered,
        remaining: whole,
        reserved: 0,
        resetAt: null,
      }
    : {
        ...w,
        observedAt: Math.max(w.observedAt, answered - carriedAge),
        reserved: 0,
      };
};

const carriedAt = (at: number, { before, limits, provider }: Proof) =>
  routesOf(before, provider).map((route) =>
    withPosition(
      {
        ...route,
        observedAt: at,
        streams: 0,
        windows: route.windows.map((w) =>
          carriedTo(at, w, limits.get(w.bucket))
        ),
      },
      replayPosition(route) ?? 0
    )
  );

const missingIn = (rows: readonly Reading[], { from, to }: Edges) => {
  const times: number[] = [];
  for (let i = from; i < to; i += 1) {
    const [at, until] = [rows[i]?.at ?? 0, rows[i + 1]?.at ?? 0];
    if (i > from) {
      times.push(at);
    }
    if (until - at >= DEFAULT_MAX_SAMPLE_GAP_MS) {
      for (let own = at + minute; own < until; own += minute) {
        times.push(own);
      }
    }
  }
  return times;
};

/** Fills a lost minute or two for the plan, for each provider whose readings
 * before and after them belong together on every account. What the balances lost
 * then counts in the first minute after it. Any other gap stays, and what is
 * stored does not change. */
export const fillShortGaps = (
  rows: readonly Reading[],
  options: Options
): readonly Reading[] => {
  const holes = holesIn(rows);
  const proofs = [...options.counted].flatMap((provider) =>
    shortEnough(rows, edgesOf(rows, provider, holes)).flatMap(
      (edges) => prove(rows, provider, edges, options) ?? []
    )
  );
  if (proofs.length === 0) {
    return rows;
  }
  const cache: LayoutCache = new Map();
  const stored = new Map(rows.map((row) => [row.at, row]));
  const times = new Set(proofs.flatMap((proof) => missingIn(rows, proof)));
  const filled = [...times].map((at) => {
    const row = stored.get(at);
    const own = proofs.filter(
      ({ after, before }) => at > before.at && at < after.at
    );
    // What another provider said in this minute stays, if anything.
    const others =
      row?.routes.filter((r) => own.every((p) => p.provider !== r.provider)) ??
      [];
    return filledMinute(
      at,
      [...own.flatMap((proof) => carriedAt(at, proof)), ...others],
      row,
      cache
    );
  });
  return [...rows.filter((row) => !times.has(row.at)), ...filled].toSorted(
    (a, b) => a.at - b.at
  );
};
