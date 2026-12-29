import { filledMinute, includesProvider, statesIn } from "./capture-format.ts";
import type { LayoutCache } from "./capture-layout.ts";
import { limit as whole } from "./claude-inventory.ts";
import { endsAcross, routesOf } from "./gap-limits.ts";
import type { EpochRange } from "./history.ts";
import { minute } from "./page-quarters.ts";
import { reserveUnits } from "./projection.ts";
import { replayPosition, withPosition } from "./reading-order.ts";
import { DEFAULT_MAX_SAMPLE_GAP_MS, LONGEST_CARRIED_MS } from "./readings.ts";
import type { Reading, WindowReading } from "./readings.ts";
import { unreadAccounts } from "./unread-accounts.ts";

// Lost captures, or a database that was away for a moment. Carried any longer, a
// balance is too old for the plan.
const longestGap = LONGEST_CARRIED_MS;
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
  /** When each limit ended whose period was over in the gap. */
  readonly ends: ReadonlyMap<string, number>;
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

// The whole readings around each hole. An account can be away for weeks, so a gap
// that is too long already isn't followed any further.
const edgesOf = (
  rows: readonly Reading[],
  provider: string,
  holes: readonly Edges[]
) => {
  const edges = new Map<number, Edges>();
  for (const hole of holes) {
    let { from, to } = hole;
    const short = () =>
      (rows[to]?.at ?? Infinity) - (rows[from]?.at ?? -Infinity) < longestGap;
    while (short() && !isWhole(rows[from], provider)) {
      from -= 1;
    }
    while (short() && !isWhole(rows[to], provider)) {
      to += 1;
    }
    if (short()) {
      edges.set(from, { from, to });
    }
  }
  return [...edges.values()];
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
  const ends = endsAcross(provider, before, after, most);
  return ends && { after, before, ends, from, provider, to };
};

// A limit is whole from its end on, until the first reading after the gap.
const carriedTo = (
  at: number,
  w: WindowReading,
  end = Infinity
): WindowReading =>
  at >= end
    ? { ...w, observedAt: end, remaining: whole, reserved: 0, resetAt: null }
    : { ...w, observedAt: Math.max(w.observedAt, at - carriedAge) };

const carriedAt = (at: number, { before, ends, provider }: Proof) =>
  routesOf(before, provider).map((route) =>
    withPosition(
      {
        ...route,
        observedAt: at,
        windows: route.windows.map((w) => carriedTo(at, w, ends.get(w.bucket))),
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
    edgesOf(rows, provider, holes).flatMap(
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
    const providers = new Set(own.map(({ provider }) => provider));
    // What another provider said in this minute stays, if anything.
    const others = row?.routes.filter((r) => !providers.has(r.provider)) ?? [];
    return filledMinute(
      at,
      [...own.flatMap((proof) => carriedAt(at, proof)), ...others],
      { providers, stored: row },
      cache
    );
  });
  return [...rows.filter((row) => !times.has(row.at)), ...filled].toSorted(
    (a, b) => a.at - b.at
  );
};
