import { given } from "connect/service";
// When an event is, as Google takes it: a day, a local time in a time zone, or a moment with its
// offset. A local time, or any timed event that repeats, needs a time zone; the calendar's own is
// asked for when the caller gives none.
import { Effect, Schema } from "effect";

import { BadTimes } from "./common.ts";
import { V3 } from "./google.ts";
import { service } from "./service.ts";
import { isNamed as isNamedZone } from "./span.ts";
import type { Zone } from "./span.ts";
import { withSeconds } from "./time-math.ts";

const DAY = /^\d{4}-\d{2}-\d{2}$/u;
const OFFSET = /(?:Z|[+-]\d{2}:\d{2})$/u;

type Kind = "day" | "local" | "instant";
export const kindOf = (time: string): Kind => {
  if (DAY.test(time)) {
    return "day";
  }
  return OFFSET.test(time) ? "instant" : "local";
};

/** Why start and end cannot make an event, or undefined when they can. */
export const misfit = (start: string, end: string): string | undefined => {
  const [from, to] = [kindOf(start), kindOf(end)];
  if ((from === "day") !== (to === "day")) {
    return "start and end must both be days (an all-day event) or both be times";
  }
  if (from === "day") {
    return end > start
      ? undefined
      : "an all-day event ends on the day after its last day, so end must be after start";
  }
  if (from === to) {
    const after =
      from === "instant"
        ? Date.parse(end) > Date.parse(start)
        : withSeconds(end) > withSeconds(start);
    return after ? undefined : "end must be after start";
  }
  return undefined;
};

// https://developers.google.com/workspace/calendar/api/v3/reference/calendarList/get#response
const ZoneAnswer = Schema.Struct({
  timeZone: Schema.optionalKey(Schema.String),
});

interface Asked {
  readonly start?: string | undefined;
  readonly end?: string | undefined;
  /** The end's zone when it has one of its own; null for none. */
  readonly end_time_zone?: Zone;
  /** Null for none. */
  readonly time_zone?: Zone;
  readonly recurrence?: readonly string[] | undefined;
}

// A change sends null for the other form: Google merges a patch's objects into what is there, so
// an all-day event made timed would otherwise keep its date beside the new time.
interface GoogleTime {
  readonly date?: string | null;
  readonly dateTime?: string | null;
  readonly timeZone?: string | null;
}

/** The calendar's own time zone, in which a local time is meant. */
export const calendarZone = (account: string | undefined, calendarId: string) =>
  Effect.gen(function* zone() {
    const answer = yield* service
      .send({
        account,
        method: "GET",
        params: { calendarId },
        path: `${V3}/users/me/calendarList/{calendarId}`,
        query: { fields: "timeZone" },
      })
      .pipe(service.as(ZoneAnswer));
    if (answer.timeZone === undefined) {
      return yield* new BadTimes({
        reason:
          "the calendar has no time zone for a local time; give time_zone",
      });
    }
    return answer.timeZone;
  });

/** start and end as Google's event takes them, each undefined when not given. */
export interface Times {
  readonly end: GoogleTime | undefined;
  readonly start: GoogleTime | undefined;
}

interface How {
  /** The person reads the times: a zone the call does not name is refused, never looked up. */
  readonly isNamed?: boolean;
  /** The times replace those an event has. */
  readonly replacing?: boolean;
}

const NO_ZONE =
  "a local time, and any time of an event that repeats, needs a time zone: give time_zone";

/**
 * start and end as Google's event takes them, each undefined when not given. Fails with BadTimes
 * when they cannot make an event, or a time zone is needed and there is none.
 */
export const timesOf = (
  account: string | undefined,
  calendarId: string,
  input: Asked,
  { isNamed = false, replacing = false }: How = {}
) =>
  Effect.gen(function* times() {
    const { end, start, time_zone } = input;
    const { end_time_zone = time_zone } = input;
    const reason =
      start === undefined || end === undefined ? undefined : misfit(start, end);
    if (reason !== undefined) {
      return yield* new BadTimes({ reason });
    }
    const repeats = (input.recurrence ?? []).length > 0;
    /** Whether the time needs a zone its call does not name. */
    const lacksZone = (time: string | undefined, zone: Zone) =>
      time !== undefined &&
      !isNamedZone(zone) &&
      (kindOf(time) === "local" || (repeats && kindOf(time) === "instant"));
    const lacking = [
      { time: start, zone: time_zone },
      { time: end, zone: end_time_zone },
    ].filter(({ time, zone }) => lacksZone(time, zone));
    if (lacking.some(({ zone }) => isNamed || zone === null)) {
      return yield* new BadTimes({ reason: NO_ZONE });
    }
    const ofCalendar =
      lacking.length === 0
        ? undefined
        : yield* calendarZone(account, calendarId);
    const timeOf = Effect.fnUntraced(function* timeOf(
      time: string | undefined,
      asked: Zone
    ) {
      if (time === undefined) {
        return;
      }
      if (kindOf(time) === "day") {
        if (isNamedZone(asked)) {
          return yield* new BadTimes({
            reason: "a whole day has no time zone: leave time_zone out",
          });
        }
        const day: GoogleTime = replacing
          ? { date: time, dateTime: null, timeZone: null }
          : { date: time };
        return day;
      }
      const zone = lacksZone(time, asked) ? ofCalendar : asked;
      const timed: GoogleTime = given({
        date: replacing ? null : undefined,
        dateTime: withSeconds(time),
        timeZone: zone === null && !replacing ? undefined : zone,
      });
      return timed;
    });
    return {
      end: yield* timeOf(end, end_time_zone),
      start: yield* timeOf(start, time_zone),
    };
  });

/** Ask Google to make a Meet link for the event. */
export const meetRequest = (requestId: string) => ({
  createRequest: {
    conferenceSolutionKey: { type: "hangoutsMeet" },
    requestId,
  },
});
