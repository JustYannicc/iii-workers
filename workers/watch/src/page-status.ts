import { betweenPeriods } from "./ended-limits.ts";
import {
  boundary,
  firstClose,
  minute,
  projection,
  quarter,
} from "./page-quarters.ts";
import { calendarResetAt } from "./page-reset.ts";
import {
  DEFAULT_MAX_SAMPLE_GAP_MS,
  outForPaidUsage,
  withdrawnByAdmin,
} from "./readings.ts";
import type { Reading } from "./readings.ts";
import type { Status, StatusView } from "./report.ts";

export interface PageReading {
  readonly now: number;
  readonly history: readonly Reading[];
  readonly incidents: Status["incidents"];
}

type Level = StatusView["providers"][number]["level"];
const closingReadings = (history: readonly Reading[], now: number) => {
  const first = firstClose(now);
  const last = boundary(now);
  const closes = new Map<number, Reading>();
  for (const row of history) {
    const end = boundary(row.at + minute - 1);
    if (row.regular === true && row.at <= end && end >= first && end <= last) {
      closes.set(end, row);
    }
  }
  return closes;
};

// Only consecutive quarter ends confirm a level. Repeated polls and
// minute captures between closes cannot confirm a change.
const level = (
  provider: string,
  closes: ReadonlyMap<number, Reading>,
  now: number
): Level => {
  const calendar = new Map<string, number | null>();
  let confirmed: Level = "unknown";
  let previous: Level | undefined;
  for (let end = firstClose(now); end <= now; end += quarter) {
    const adverse =
      confirmed === "tight" ||
      confirmed === "limited" ||
      confirmed === "exhausted";
    const next = projection(provider, closes.get(end), end, adverse, calendar);
    if (next === undefined) {
      previous = undefined;
      confirmed = "unknown";
      continue;
    }
    if (next === previous) {
      confirmed = next;
    }
    previous = next;
  }
  return confirmed;
};

const byName = (a: string, b: string) => (a < b ? -1 : Number(a > b));
const independent = (
  kind: string
): kind is StatusView["incidents"][number]["kind"] =>
  kind === "readings" || kind === "disconnected" || kind === "heartbeat";

/** All callers get the same inventory and level. No exact usage figures. */
export const pageStatus = ({
  history,
  now,
  incidents,
}: PageReading): StatusView => {
  const current = history.findLast(
    (row) =>
      row.regular !== false &&
      row.unavailable !== true &&
      row.at <= now &&
      now - row.at < DEFAULT_MAX_SAMPLE_GAP_MS
  );
  const closes = closingReadings(history, now);
  const recorded = history.filter(
    (row) =>
      current !== undefined && row.regular !== false && row.at <= current.at
  );
  const groups = Map.groupBy(current?.routes ?? [], (r) => r.provider);
  const providers = [...groups]
    .toSorted(([a], [b]) => byName(a, b))
    .map(([provider, routes]) => {
      // The collector's healthy bit includes router decisions and retry holds.
      // Only capability evidence belongs in the published account count.
      // An account whose limit just ended is as connected as before. How long
      // ago somebody looks changes nothing about that capture.
      const between = betweenPeriods(provider, recorded, current?.at ?? now);
      const connected = routes.filter(
        (r) => r.connected && (r.unavailable !== true || between.has(r.account))
      );
      const healthy = new Set(connected.map((r) => r.account)).size;
      const paid = new Set(routes.map((r) => r.account)).size;
      const shown: StatusView["providers"][number] = {
        healthy,
        paid,
        provider,
        level: level(provider, closes, now),
        nextResetAt: current ? calendarResetAt(routes, current.at, now) : null,
        deficit: null,
        exactAt: null,
        exhaustionAt: null,
        unit: null,
      };
      // Said once per provider: never which account, never how many.
      return {
        ...shown,
        ...(routes.some(withdrawnByAdmin) && {
          adminDisconnected: true as const,
        }),
        ...(routes.some(outForPaidUsage) && { paidUsage: true as const }),
      };
    });
  return {
    asOf: current ? boundary(current.at) : null,
    incidents: incidents
      .flatMap<StatusView["incidents"][number]>(
        ({ kind, provider, severity }) =>
          independent(kind)
            ? [
                {
                  kind,
                  openedAt: null,
                  provider,
                  severity,
                  updatedAt: null,
                },
              ]
            : []
      )
      .toSorted(
        (a, b) =>
          byName(a.provider, b.provider) ||
          byName(a.kind, b.kind) ||
          byName(a.severity, b.severity)
      ),
    providers,
    ...(current?.unmeasured && { unmeasured: current.unmeasured }),
  };
};
