import {
  DEFAULT_MAX_SAMPLE_GAP_MS,
  observedInTime,
  outForPaidUsage,
  withdrawnByAdmin,
} from "./readings.ts";
import type { Reading, RouteReading } from "./readings.ts";

/** Out on purpose, or because its use would be paid. An old answer about paid use
 * says nothing about now, like an old balance. */
export const leftOut = (route: RouteReading, at: number, now: number) =>
  withdrawnByAdmin(route) ||
  (outForPaidUsage(route) &&
    observedInTime(route, at, now, DEFAULT_MAX_SAMPLE_GAP_MS));

/** How long a subscription may go unread, for example during a renewal, before
 * the rate has to be measured anew. */
const longestUnread = 10 * 60_000;

export const routeKey = (route: RouteReading) =>
  JSON.stringify([route.account, route.model]);

const connectedIn = (row: Reading, provider: string) =>
  new Set(
    row.routes.flatMap((r) =>
      r.provider === provider && (r.connected || r.unavailable === true)
        ? [r.account]
        : []
    )
  );

// Accounts of their own that came during the hour. Their balances count at once,
// and what they use once they have been there for an hour.
const newcomers = (provider: string, history: readonly Reading[]) => {
  const own = new Set(
    history
      .at(-1)
      ?.routes.flatMap((r) =>
        r.provider === provider &&
        r.billing === "quota" &&
        !r.windows.some((w) => w.shared)
          ? [r.account]
          : []
      )
  );
  const stayed = history.flatMap((row) =>
    row.unavailable === true ? [] : [connectedIn(row, provider)]
  );
  return new Set(
    [...own].filter((account) => stayed.some((row) => !row.has(account)))
  );
};

/** The routes whose use is measured, over the minutes of an hour. A subscription
 * that is disconnected or gone now does no work, so the others are measured
 * without it. What an unread one used shows in its next answer, so its last one
 * stays until then. */
export const measuredRoutes = (
  provider: string,
  history: readonly Reading[]
) => {
  const latest = history.at(-1);
  const working = latest ? connectedIn(latest, provider) : new Set<string>();
  for (const account of newcomers(provider, history)) {
    working.delete(account);
  }
  const answers = new Map<string, RouteReading>();
  return (row: Reading) => {
    const routes: RouteReading[] = [];
    for (const route of row.routes) {
      if (
        route.provider !== provider ||
        leftOut(route, row.at, row.at) ||
        (route.billing === "quota" && !working.has(route.account))
      ) {
        continue;
      }
      const key = routeKey(route);
      const last = answers.get(key);
      if (
        route.unavailable === true &&
        last &&
        row.at - last.observedAt < longestUnread
      ) {
        routes.push(last);
        continue;
      }
      if (
        route.unavailable === true ||
        !route.connected ||
        !observedInTime(route, row.at, row.at, DEFAULT_MAX_SAMPLE_GAP_MS)
      ) {
        return;
      }
      if (route.billing === "quota") {
        answers.set(key, route);
      }
      routes.push(route);
    }
    return row.unavailable === true ? undefined : routes;
  };
};
