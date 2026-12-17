import { DateTime } from "effect";
import type { Route, Window } from "pool-routing";

/** A synthetic project with a dedicated limit on each slot. */
export const meter = (
  base: Route,
  account: string,
  observedAt: number
): Route => {
  const slots: Window[] = [];
  const add = (
    bucket: string,
    shared: boolean,
    unit: Window["unit"],
    cadence: Window["cadence"],
    timeZone: string,
    part: "minute" | "day" | "month"
  ) => {
    const at = DateTime.makeZonedUnsafe(observedAt, { timeZone });
    const resetAt = DateTime.toEpochMillis(DateTime.endOf(at, part)) + 1;
    slots.push({
      bucket,
      shared,
      unit,
      cadence,
      timeZone,
      kind: unit === "micros" ? "spend" : "rate",
      observedAt,
      periodMs: resetAt - DateTime.toEpochMillis(DateTime.startOf(at, part)),
      resetAt,
      limit: 100,
      remaining: 100,
    });
  };
  for (const shared of [true, false]) {
    const prefix = shared ? "project" : `account:${account}`;
    add(`${prefix}:rpm`, shared, "requests", "fixed", "UTC", "minute");
    add(`${prefix}:tpm`, shared, "tokens", "fixed", "UTC", "minute");
    add(
      `${prefix}:rpd`,
      shared,
      "requests",
      "calendar_day",
      "America/Los_Angeles",
      "day"
    );
    add(`${prefix}:usd`, shared, "micros", "calendar_month", "UTC", "month");
  }
  return {
    ...base,
    billing: "metered",
    account,
    quotaScope: "project",
    observedAt,
    windows: slots,
    aliases: [],
  };
};
