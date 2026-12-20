import type { Reading, WindowReading } from "./readings.ts";

const natural = (n: number | null) =>
  n !== null && Number.isSafeInteger(n) && n >= 0;

const supported = (w: WindowReading) =>
  w.shared &&
  w.cadence === "fixed" &&
  w.timeZone === undefined &&
  ((w.kind === "spend" && w.unit === "micros") ||
    (w.kind === "rate" && (w.unit === "requests" || w.unit === "tokens"))) &&
  natural(w.limit) &&
  natural(w.reserved) &&
  natural(w.remaining) &&
  w.reserved <= w.remaining &&
  natural(w.observedAt) &&
  w.resetAt !== null &&
  natural(w.resetAt) &&
  w.periodMs !== null &&
  natural(w.periodMs) &&
  w.resetAt - w.observedAt <= w.periodMs;

// Only select arithmetic here. Identical readings cannot establish that every
// expected bucket was observed. The projection still checks matching balances.
export const sharedFixedProject = (
  provider: string,
  rows: readonly Reading[]
) => {
  const routes = rows.at(-1)?.routes.filter((r) => r.provider === provider);
  const first = routes?.[0];
  if (
    !first ||
    first.billing !== "metered" ||
    !first.windows.some((w) => w.kind === "rate")
  ) {
    return false;
  }
  const aliases = new Set(routes.map((r) => r.account));
  for (const row of rows) {
    if (!natural(row.at)) {
      return false;
    }
    const pending = new Set(aliases);
    for (const route of row.routes) {
      if (route.provider !== provider) {
        continue;
      }
      if (
        !pending.delete(route.account) ||
        route.model !== first.model ||
        route.billing !== "metered" ||
        !route.windows.every(supported)
      ) {
        return false;
      }
    }
    if (pending.size) {
      return false;
    }
  }
  return true;
};
