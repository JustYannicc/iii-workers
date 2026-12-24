// A schedule's five fields and time zone, read once for all who need its times.
import { Cron, DateTime, Option, Result } from "effect";

import type { SCHEDULE_FIELDS } from "./check.ts";
import type { Trigger } from "./definition.ts";

/** The times of a schedule, or none when they cannot be read or never come. */
export const cronOf = (trigger: Extract<Trigger, { kind: "schedule" }>) => {
  // Seconds are not offered.
  const cron =
    trigger.at.trim().split(/\s+/u).length === 5
      ? Option.getOrUndefined(
          Result.getSuccess(Cron.parse(trigger.at, trigger.timezone))
        )
      : undefined;
  const comes =
    cron !== undefined &&
    Result.isSuccess(Result.try(() => Cron.next(cron, new Date())));
  return comes ? cron : undefined;
};

/** A time as the steps of a scheduled run read it: that day and hour where the person lives. */
export const scheduledAt = (at: Date, timezone: string) => {
  const local = DateTime.makeZonedUnsafe(at, { timeZone: timezone });
  const starts = DateTime.startOf(local, "day");
  const written = DateTime.formatIsoOffset(local);
  return {
    clock: written.slice(11, 16),
    date: written.slice(0, 10),
    dayEnds: DateTime.formatIsoOffset(
      DateTime.startOf(DateTime.add(starts, { hours: 30 }), "day")
    ),
    dayStarts: DateTime.formatIsoOffset(starts),
    // The time names the run, so a tick delivered twice starts one.
    event_id: at.toISOString(),
    time: at.toISOString(),
  } satisfies Record<(typeof SCHEDULE_FIELDS)[number], string>;
};
