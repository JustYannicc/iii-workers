// One event at a time: read it, create it, answer its invitation.
import { randomUUID } from "node:crypto";

import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { given } from "signalbox-connect/service";

import {
  BadTimes,
  createEvent,
  EventCancelled,
  getEvent,
  NotInvited,
  respond,
} from "./contracts.ts";
import {
  eventsPath,
  GoogleEvent,
  selfOf,
  shaped,
  V3,
  withSeconds,
} from "./google.ts";
import { service } from "./service.ts";

const PRIMARY = "primary";

const DAY = /^\d{4}-\d{2}-\d{2}$/u;
const OFFSET = /(?:Z|[+-]\d{2}:\d{2})$/u;

type Kind = "day" | "local" | "instant";
const kindOf = (time: string): Kind => {
  if (DAY.test(time)) {
    return "day";
  }
  return OFFSET.test(time) ? "instant" : "local";
};

/** Why start and end cannot make an event, or undefined when they can. */
const misfit = (start: string, end: string): string | undefined => {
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

/** The calendar's own time zone, in which a local time is meant. */
const zoneOf = (account: string | undefined, calendarId: string) =>
  service
    .send({
      account,
      method: "GET",
      path: `${V3}/users/me/calendarList/${encodeURIComponent(calendarId)}`,
      query: { fields: "timeZone" },
    })
    .pipe(service.as(ZoneAnswer));

const read = (account: string | undefined, calendarId: string, id: string) =>
  service
    .send({ account, method: "GET", path: eventsPath(calendarId, id) })
    .pipe(service.as(GoogleEvent));

export const getEventLive = implement(getEvent, (input) =>
  Effect.gen(function* get() {
    const log = yield* EvlogLogger;
    const calendarId = input.calendar_id ?? PRIMARY;
    log.set({ event_id: input.id });
    const event = yield* read(input.account, calendarId, input.id);
    return shaped(calendarId, event);
  })
);

export const createEventLive = implement(createEvent, (input) =>
  Effect.gen(function* create() {
    const log = yield* EvlogLogger;
    const calendarId = input.calendar_id ?? PRIMARY;
    const reason = misfit(input.start, input.end);
    if (reason !== undefined) {
      return yield* new BadTimes({ reason });
    }
    const local = [input.start, input.end].some(
      (each) => kindOf(each) === "local"
    );
    let zone = input.time_zone;
    if (zone === undefined && local) {
      zone = (yield* zoneOf(input.account, calendarId)).timeZone;
      if (zone === undefined) {
        return yield* new BadTimes({
          reason:
            "the calendar has no time zone for a local time; give time_zone",
        });
      }
    }
    const timeOf = (time: string) =>
      kindOf(time) === "day"
        ? { date: time }
        : given({ dateTime: withSeconds(time), timeZone: zone });
    const meet = input.meet === true;
    const body = given({
      attendees: input.attendees?.map((email) => ({ email })),
      conferenceData: meet
        ? {
            createRequest: {
              conferenceSolutionKey: { type: "hangoutsMeet" },
              requestId: randomUUID(),
            },
          }
        : undefined,
      description: input.description,
      end: timeOf(input.end),
      id: input.id,
      location: input.location,
      reminders:
        input.reminders === undefined
          ? undefined
          : { overrides: input.reminders, useDefault: false },
      start: timeOf(input.start),
      summary: input.summary,
    });
    const event = yield* service
      .send({
        account: input.account,
        body,
        method: "POST",
        path: eventsPath(calendarId),
        query: {
          conferenceDataVersion: meet ? 1 : undefined,
          sendUpdates: input.send_updates,
        },
      })
      .pipe(service.as(GoogleEvent));
    log.set({
      created: {
        all_day: kindOf(input.start) === "day",
        event_id: event.id,
        guests: input.attendees?.length ?? 0,
        meet,
      },
    });
    return shaped(calendarId, event);
  })
);

export const respondLive = implement(respond, (input) =>
  Effect.gen(function* answer() {
    const log = yield* EvlogLogger;
    const calendarId = input.calendar_id ?? PRIMARY;
    log.set({ responded: { event_id: input.id, response: input.response } });
    const event = yield* read(input.account, calendarId, input.id);
    if (event.status === "cancelled") {
      return yield* new EventCancelled({ event_id: input.id });
    }
    const me = selfOf(event);
    if (me === undefined) {
      return yield* new NotInvited({ event_id: input.id });
    }
    // Only the account's own entry, with attendeesOmitted: Google then changes that guest's answer
    // and keeps every other guest as they are
    // (https://developers.google.com/workspace/calendar/api/v3/reference/events#attendeesOmitted).
    const updated = yield* service
      .send({
        account: input.account,
        body: {
          attendees: [
            given({
              additionalGuests: me.additionalGuests,
              comment: input.comment ?? me.comment,
              displayName: me.displayName,
              email: me.email,
              optional: me.optional,
              responseStatus: input.response,
            }),
          ],
          attendeesOmitted: true,
        },
        method: "PATCH",
        path: eventsPath(calendarId, input.id),
        query: { sendUpdates: input.send_updates },
      })
      .pipe(service.as(GoogleEvent));
    return shaped(calendarId, updated);
  })
);
