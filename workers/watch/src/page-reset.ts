import { DateTime } from "effect";

import { boundary } from "./page-quarters.ts";
import type { RouteReading, WindowReading } from "./readings.ts";

// The proxy constructs these limits locally for both account and project.
// A new provider needs a schedule independent of its usage response.
const schedules = {
  calendar_day: { part: "day", timeZone: "America/Los_Angeles" },
  calendar_month: { part: "month", timeZone: "UTC" },
  fixed: { part: "minute", timeZone: "UTC" },
} as const;
type Cadence = keyof typeof schedules;

const cycle = (at: number, cadence: Cadence) => {
  const { part, timeZone } = schedules[cadence];
  const local = DateTime.makeZonedUnsafe(at, { timeZone });
  const start = DateTime.toEpochMillis(DateTime.startOf(local, part));
  const end = DateTime.toEpochMillis(DateTime.endOf(local, part)) + 1;
  return { end, periodMs: end - start };
};

const matches = (w: WindowReading, at: number) => {
  const { cadence } = w;
  if (
    !cadence ||
    w.observedAt > at ||
    w.timeZone !== schedules[cadence].timeZone
  ) {
    return false;
  }
  const { end, periodMs } = cycle(w.observedAt, cadence);
  if (w.resetAt !== end || w.periodMs !== periodMs) {
    return false;
  }
  if (cadence === "calendar_month") {
    return w.kind === "spend" && w.unit === "micros";
  }
  return (
    w.kind === "rate" &&
    (w.unit === "requests" || (cadence === "fixed" && w.unit === "tokens"))
  );
};

export const calendarResetAt = (
  routes: readonly RouteReading[],
  at: number,
  now: number
) => {
  // A missing window is silent. A contradictory one vetoes publication
  // across both scopes and every account, even if another one agrees.
  let connected = false;
  for (const route of routes) {
    if (
      route.provider !== "gemini-api" ||
      route.model !== "gemini-3.6-flash" ||
      route.billing !== "metered" ||
      !route.windows.every((w) => matches(w, at))
    ) {
      return null;
    }
    if (route.connected && route.unavailable !== true) {
      connected = true;
    }
  }
  if (!connected) {
    return null;
  }
  return boundary(
    Math.min(cycle(now, "calendar_day").end, cycle(now, "calendar_month").end)
  );
};
