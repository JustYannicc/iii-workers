// Events read and written whole: one read, a calendar's list and a series' occurrences, created,
// changed and imported.
import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { given } from "signalbox-connect/service";

import {
  createEvent,
  getEvent,
  importEvent,
  listEvents,
  listInstances,
  updateEvent,
} from "./event-contracts.ts";
import {
  EventList,
  eventsPath,
  GoogleEvent,
  shaped,
  withSeconds,
} from "./google.ts";
import { service } from "./service.ts";
import { calendarZone, kindOf, meetRequest, timesOf } from "./times.ts";

export const PRIMARY = "primary";

export const read = (
  account: string | undefined,
  calendarId: string,
  id: string
) =>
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
    const times = yield* timesOf(input.account, calendarId, input);
    const meet = input.meet === true;
    const body = given({
      attendees: input.attendees?.map((email) => ({ email })),
      conferenceData: meet ? meetRequest(randomUUID()) : undefined,
      description: input.description,
      end: times.end,
      id: input.id,
      location: input.location,
      recurrence: input.recurrence,
      reminders:
        input.reminders === undefined
          ? undefined
          : { overrides: input.reminders, useDefault: false },
      start: times.start,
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
        repeats: (input.recurrence ?? []).length > 0,
        event_id: event.id,
        guests: input.attendees?.length ?? 0,
        meet,
      },
    });
    return shaped(calendarId, event);
  })
);

const pageOf = (calendarId: string) => (list: typeof EventList.Type) => ({
  events: (list.items ?? []).map((event) => shaped(calendarId, event)),
  next_page_token: list.nextPageToken ?? null,
});

export const listEventsLive = implement(listEvents, (input) =>
  Effect.gen(function* list() {
    const log = yield* EvlogLogger;
    const calendarId = input.calendar_id ?? PRIMARY;
    const single = input.single_events === true;
    const page = yield* service
      .send({
        account: input.account,
        method: "GET",
        path: eventsPath(calendarId),
        query: {
          iCalUID: input.ical_uid,
          maxResults: input.limit ?? 250,
          // Google sorts by start only when each occurrence comes on its own.
          orderBy: single ? "startTime" : undefined,
          pageToken: input.page_token,
          q: input.query,
          showDeleted: input.show_deleted,
          singleEvents: single,
          timeMax: input.to === undefined ? undefined : withSeconds(input.to),
          timeMin:
            input.from === undefined ? undefined : withSeconds(input.from),
          timeZone: input.time_zone,
          updatedMin:
            input.updated_since === undefined
              ? undefined
              : withSeconds(input.updated_since),
        },
      })
      .pipe(service.as(EventList), Effect.map(pageOf(calendarId)));
    log.set({ events: { count: page.events.length } });
    return page;
  })
);

export const listInstancesLive = implement(listInstances, (input) =>
  Effect.gen(function* instances() {
    const log = yield* EvlogLogger;
    const calendarId = input.calendar_id ?? PRIMARY;
    const page = yield* service
      .send({
        account: input.account,
        method: "GET",
        path: `${eventsPath(calendarId, input.id)}/instances`,
        query: {
          maxResults: input.limit ?? 250,
          pageToken: input.page_token,
          showDeleted: input.show_deleted,
          timeMax: input.to === undefined ? undefined : withSeconds(input.to),
          timeMin:
            input.from === undefined ? undefined : withSeconds(input.from),
          timeZone: input.time_zone,
        },
      })
      .pipe(service.as(EventList), Effect.map(pageOf(calendarId)));
    log.set({ event_id: input.id, events: { count: page.events.length } });
    return page;
  })
);

/** Google's word for whether an event blocks time. */
const transparencyOf = (busy: boolean) => (busy ? "opaque" : "transparent");

export const updateEventLive = implement(updateEvent, (input) =>
  Effect.gen(function* update() {
    const log = yield* EvlogLogger;
    const calendarId = input.calendar_id ?? PRIMARY;
    log.set({ event_id: input.id });
    const noTimes = input.start === undefined && input.end === undefined;
    const repeatOnly = noTimes && (input.recurrence ?? []).length > 0;
    const meet = input.meet === true;
    // Read first only when the change depends on what is there.
    const current =
      input.attendees !== undefined || meet || repeatOnly
        ? yield* read(input.account, calendarId, input.id)
        : undefined;
    const times = yield* timesOf(input.account, calendarId, input, {
      replacing: true,
    });
    // A zone alone, or a repeat added to a timed event written without one (Google needs it):
    // the zone on both ends, which a patch merges in beside their times.
    let zoneOnly: { timeZone: string } | undefined;
    if (noTimes && input.time_zone !== undefined) {
      zoneOnly = { timeZone: input.time_zone };
    } else if (
      repeatOnly &&
      current?.start?.dateTime !== undefined &&
      current.start.timeZone === undefined
    ) {
      zoneOnly = { timeZone: yield* calendarZone(input.account, calendarId) };
    }
    // A guest kept keeps their entry, answer and all: the list replaces the event's whole list.
    const attendees = input.attendees?.map(
      (email) =>
        current?.attendees?.find(
          (each) => each.email?.toLowerCase() === email.toLowerCase()
        ) ?? { email }
    );
    // A new Meet link only where there is none: another would change the link guests have.
    const addMeet =
      meet &&
      current?.hangoutLink === undefined &&
      (current?.conferenceData?.entryPoints ?? []).length === 0;
    const event = yield* service
      .send({
        account: input.account,
        body: given({
          attendees,
          conferenceData: addMeet ? meetRequest(randomUUID()) : undefined,
          description: input.description,
          end: times.end ?? zoneOnly,
          location: input.location,
          recurrence: input.recurrence,
          reminders:
            input.reminders === undefined
              ? undefined
              : { overrides: input.reminders, useDefault: false },
          start: times.start ?? zoneOnly,
          summary: input.summary,
          transparency:
            input.busy === undefined ? undefined : transparencyOf(input.busy),
        }),
        method: "PATCH",
        path: eventsPath(calendarId, input.id),
        query: {
          conferenceDataVersion: addMeet ? 1 : undefined,
          sendUpdates: input.send_updates,
        },
      })
      .pipe(service.as(GoogleEvent));
    return shaped(calendarId, event);
  })
);

export const importEventLive = implement(importEvent, (input) =>
  Effect.gen(function* importOne() {
    const log = yield* EvlogLogger;
    const calendarId = input.calendar_id ?? PRIMARY;
    const times = yield* timesOf(input.account, calendarId, input);
    const event = yield* service
      .send({
        account: input.account,
        body: given({
          attendees: input.attendees?.map((email) => ({ email })),
          description: input.description,
          end: times.end,
          iCalUID: input.ical_uid,
          location: input.location,
          recurrence: input.recurrence,
          start: times.start,
          summary: input.summary,
        }),
        method: "POST",
        path: `${eventsPath(calendarId)}/import`,
      })
      .pipe(service.as(GoogleEvent));
    log.set({ imported: { event_id: event.id } });
    return shaped(calendarId, event);
  })
);
