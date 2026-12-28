import { RESET_LEAD_MS } from "pool-routing/claude-windows";

import { recapture } from "./capture-format.ts";
import type { LayoutCache } from "./capture-layout.ts";
import { DEFAULT_MAX_SAMPLE_GAP_MS, LONGEST_CARRIED_MS } from "./readings.ts";
import type { Reading, RouteReading, WindowReading } from "./readings.ts";
import { unreadAccounts } from "./unread-accounts.ts";

/** What the last capture that read an account stored for it, by model. */
interface Kept {
  readonly routes: ReadonlyMap<string, RouteReading>;
  /** How many captures ago. */
  missed: number;
}

const ended = (w: WindowReading, at: number) =>
  w.resetAt !== null && w.resetAt <= at;

// Once the date has passed, the limit is whole and no clock runs until the
// next use. A limit that still runs keeps the time of its real answer, since
// the plan estimates what nobody saw from there.
const carried = (w: WindowReading, at: number): WindowReading =>
  ended(w, at)
    ? {
        ...w,
        // The date can lie up to a minute late, and the next answer before it.
        observedAt: Math.max(
          w.observedAt,
          (w.resetAt ?? w.observedAt) - RESET_LEAD_MS
        ),
        remaining: w.limit ?? w.remaining,
        reserved: 0,
        resetAt: null,
      }
    : w;

const current = (observedAt: number, at: number, longest: number) =>
  observedAt <= at && at - observedAt < longest;

// A capture follows after a minute and may be 26 seconds late. If the last one is
// further back, nobody looked at the account in between.
const longestApart = 90_000;

// Codex can date a limit a few seconds early. Then its last answer without a
// balance comes just after that date.
const earlyDate = 5000;

const endedAfter = (
  { resetAt }: WindowReading,
  { observedAt, provider }: RouteReading
) =>
  resetAt !== null &&
  (provider === "codex"
    ? resetAt >= observedAt - earlyDate
    : resetAt > observedAt);

// The account is still connected, and a limit that ended after its last answer
// explains why the capture has no balances. A failed read looks the same.
const endedSince = (route: RouteReading, prior: RouteReading, at: number) =>
  route.connected &&
  current(route.observedAt, at, DEFAULT_MAX_SAMPLE_GAP_MS) &&
  prior.windows.some((w) => ended(w, at) && endedAfter(w, route));

const bridgeRoute = (
  route: RouteReading,
  kept: Kept,
  at: number,
  longest: number
): RouteReading | undefined => {
  const prior = kept.routes.get(route.model);
  if (
    prior === undefined ||
    prior.windows.length === 0 ||
    route.unavailableReason !== undefined ||
    // One missing minute can have any reason. A second one in a row takes a limit
    // that ended to explain it, or the account can't be read any more.
    (kept.missed > 1 && (kept.missed > 2 || !endedSince(route, prior, at))) ||
    prior.windows.some((w) => !current(w.observedAt, at, longest))
  ) {
    return;
  }
  return {
    ...prior,
    // The account itself was still seen, only its balance was not.
    observedAt: current(route.observedAt, at, DEFAULT_MAX_SAMPLE_GAP_MS)
      ? Math.max(route.observedAt, prior.observedAt)
      : prior.observedAt,
    streams: route.streams,
    windows: prior.windows.map((w) => carried(w, at)),
  };
};

const keep = (row: Reading, provider: string, account: string): Kept => ({
  missed: 0,
  routes: new Map(
    row.routes.flatMap((r) =>
      r.provider === provider && r.account === account ? [[r.model, r]] : []
    )
  ),
});

const bridgeProvider = (
  history: readonly Reading[],
  provider: string,
  longest: number
) => {
  const cache: LayoutCache = new Map();
  // Only what a capture stored counts. A minute that was filled in here never
  // carries the next one.
  let before: Reading | undefined;
  const kept = new Map<string, Kept>();
  return history.map((row) => {
    const stored = before;
    before = row;
    const unread = unreadAccounts(row, provider);
    if (
      row.unavailable === true ||
      !stored ||
      row.at - stored.at >= longestApart
    ) {
      kept.clear();
      return row;
    }
    for (const account of kept.keys()) {
      if (!unread.has(account)) {
        kept.delete(account);
      }
    }
    if (unread.size === 0) {
      return row;
    }
    const absent = unreadAccounts(stored, provider);
    for (const account of unread) {
      if (!absent.has(account) && stored.unavailable !== true) {
        kept.set(account, keep(stored, provider, account));
      }
      const last = kept.get(account);
      if (last) {
        last.missed += 1;
      }
    }
    const bridged = row.routes.map((route) => {
      const last =
        route.provider === provider ? kept.get(route.account) : undefined;
      return last && bridgeRoute(route, last, row.at, longest);
    });
    // Every model of the account, or none. Another provider can have an account of
    // the same name.
    const incomplete = new Set(
      row.routes.flatMap((r, i) =>
        r.provider !== provider || bridged[i] ? [] : [r.account]
      )
    );
    if (bridged.every((r) => r === undefined || incomplete.has(r.account))) {
      return row;
    }
    const routes = row.routes.map((route, i) => {
      const filled = bridged[i];
      return filled && !incomplete.has(route.account) ? filled : route;
    });
    return recapture(row, routes, cache);
  });
};

/** A stored minute lacks an account when one of its limits ended between the
 * provider's answer and the capture. Fill in that minute for planning from the
 * last one that has the account. What is stored does not change. */
export const bridgeReadings = (
  history: readonly Reading[],
  providers: readonly string[] = ["claude"],
  /** How old a balance may be that is carried on. */
  longest = LONGEST_CARRIED_MS
): readonly Reading[] => {
  let rows = history;
  for (const provider of providers) {
    rows = bridgeProvider(rows, provider, longest);
  }
  return rows;
};
