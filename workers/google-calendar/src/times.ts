import { given } from "connect/service";
// When an event is, as Google takes it: a day, a local time in a time zone, or a moment with its
// offset. A local time, or any timed event that repeats, needs a time zone; the calendar's own is
// asked for when the caller gives none.
import { Effect, Schema } from "effect";

import { BadTimes } from "./common.ts";
import { V3 } from "./google.ts";
import { service } from "./service.ts";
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
  readonly time_zone?: string | undefined;
  readonly recurrence?: readonly string[] | undefined;
}

// A change sends null for the other form: Google merges a patch's objects into what is there, so
// an all-day event made timed would otherwise keep its date beside the new time.
type GoogleTime =
  | {
      readonly date: string;
      readonly dateTime?: null;
      readonly timeZone?: null;
    }
  | {
      readonly date?: null;
      readonly dateTime?: string;
      readonly timeZone?: string;
    };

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

/**
 * start and end as Google's event takes them, each undefined when not given. Fails with BadTimes
 * when they cannot make an event, or a time zone is needed and the calendar has none.
 */
export const timesOf = (
  account: string | undefined,
  calendarId: string,
  input: Asked,
  { replacing = false }: { readonly replacing?: boolean } = {}
) =>
  Effect.gen(function* times() {
    const { end, start } = input;
    if (
      input.time_zone !== undefined &&
      [start, end].some((each) => each !== undefined && kindOf(each) === "day")
    ) {
      return yield* new BadTimes({
        reason: "a whole day has no time zone: leave time_zone out",
      });
    }
    const reason =
      start === undefined || end === undefined ? undefined : misfit(start, end);
    if (reason !== undefined) {
      return yield* new BadTimes({ reason });
    }
    const kinds = [start, end].flatMap((each) =>
      each === undefined ? [] : [kindOf(each)]
    );
    const repeating = (input.recurrence ?? []).length > 0;
    const needsZone =
      kinds.includes("local") ||
      (repeating && kinds.some((kind) => kind !== "day"));
    const zone =
      input.time_zone ??
      (needsZone ? yield* calendarZone(account, calendarId) : undefined);
    const timeOf = (time: string | undefined): GoogleTime | undefined => {
      if (time === undefined) {
        return undefined;
      }
      if (kindOf(time) === "day") {
        return replacing
          ? { date: time, dateTime: null, timeZone: null }
          : { date: time };
      }
      const timed = given({ dateTime: withSeconds(time), timeZone: zone });
      return replacing ? { date: null, ...timed } : timed;
    };
    return { end: timeOf(end), start: timeOf(start) };
  });

/** Ask Google to make a Meet link for the event. */
export const meetRequest = (requestId: string) => ({
  createRequest: {
    conferenceSolutionKey: { type: "hangoutsMeet" },
    requestId,
  },
});
