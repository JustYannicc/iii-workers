import { randomUUID } from "node:crypto";

import { given } from "connect/service";
// Events read and written whole: one read, a calendar's list and a series' occurrences, created,
// changed and imported.
import { byRoute, onItsWay } from "connect/tools";
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import { leftTo } from "./asks.ts";
import { AlreadyThere, SENT_TO } from "./common.ts";
import { createAnyEvent, describeCreateAny } from "./event-asks-contracts.ts";
import { createEvent, importEvent } from "./event-contracts.ts";
import {
  extrasBody,
  extrasQuery,
  guestsOf,
  namesGuests,
} from "./event-extras.ts";
import { read } from "./event-now.ts";
import { getEvent, listEvents, listInstances } from "./event-read-contracts.ts";
import {
  EventList,
  eventsAt,
  GoogleEvent,
  PRIMARY,
  toEvent,
  under,
  linksNow,
} from "./google.ts";
import { service } from "./service.ts";
import {
  isCalled,
  isPublicAs,
  neverAnothersPrimary,
  notAnothersPrimary,
  notPublic,
} from "./sharing.ts";
import { takesAll } from "./takes.ts";
import { withSeconds } from "./time-math.ts";
import { kindOf, meetRequest, timesOf } from "./times.ts";
import type { Times } from "./times.ts";
import { getByTools, listByTools, unsupported } from "./tools.ts";
import { withUid } from "./uid.ts";

export const getEventLive = implement(getEvent, (input) =>
  Effect.gen(function* get() {
    const log = yield* EvlogLogger;
    const calendarId = input.calendar_id ?? PRIMARY;
    const event = yield* byRoute({
      api: () => {
        log.set({ event_id: input.id });
        return read(input);
      },
      tools: () => getByTools(input.account, calendarId, input.id),
    }).pipe(onItsWay(service, input.account));
    return { ...toEvent(calendarId, event), links: linksNow(event) };
  })
);

type NewEvent = Omit<
  typeof createAnyEvent.input.Type,
  "calendar_name" | "public_calendar"
>;

/** Makes the event, with whatever guests the caller was allowed to give it. */
const make = Effect.fnUntraced(function* make(
  input: NewEvent,
  times: Times,
  sendUpdates?: string
) {
  const log = yield* EvlogLogger;
  const calendarId = input.calendar_id ?? PRIMARY;
  const meet = input.meet === true;
  const attendees = guestsOf(input.attendees, input.optional_attendees);
  const event = yield* service
    .send({
      account: input.account,
      body: given({
        ...extrasBody(input),
        attendees,
        conferenceData: meet ? meetRequest(randomUUID()) : undefined,
        description: input.description,
        end: times.end,
        id: input.id,
        location: input.location,
        recurrence: input.recurrence,
        reminders: remindersOf(input.reminders),
        start: times.start,
        summary: input.summary,
      }),
      method: "POST",
      ...eventsAt(calendarId),
      query: {
        ...extrasQuery(input),
        conferenceDataVersion: meet ? 1 : undefined,
        sendUpdates,
      },
    })
    .pipe(service.as(GoogleEvent));
  log.set({
    created: {
      all_day: kindOf(input.start) === "day",
      event_id: event.id,
      guests: attendees?.length ?? 0,
      meet,
      repeats: (input.recurrence ?? []).length > 0,
    },
  });
  return toEvent(calendarId, event);
});

export const createEventLive = implement(createEvent, (asked) =>
  Effect.gen(function* create() {
    yield* takesAll(createEvent, asked);
    yield* leftTo(createAnyEvent, "guests", namesGuests(asked));
    const { attendees: _none, optional_attendees: _neither, ...input } = asked;
    yield* leftTo(
      createAnyEvent,
      "public_event",
      input.visibility === "public"
    );
    const calendarId = input.calendar_id ?? PRIMARY;
    const times = yield* timesOf(input.account, calendarId, input);
    yield* notAnothersPrimary(input.account, calendarId, createAnyEvent);
    yield* notPublic(input.account, calendarId, createAnyEvent);
    return yield* make(input, times);
  })
);

export const createAnyEventLive = implement(createAnyEvent, (input) =>
  Effect.gen(function* create() {
    yield* requirePersonApproval(createAnyEvent);
    const calendarId = input.calendar_id ?? PRIMARY;
    yield* isCalled(input.account, calendarId, input.calendar_name);
    yield* isPublicAs(input.account, calendarId, input.public_calendar);
    const times = yield* timesOf(input.account, calendarId, input, {
      isNamed: true,
    });
    return yield* make(input, times, input.send_updates ?? SENT_TO);
  })
);

export const describeCreateAnyLive = implementDescription(
  describeCreateAny,
  describeCreateAny.line
);

/** Reminders in place of the calendar's own, when given. */
export const remindersOf = (
  reminders: readonly { method: string; minutes: number }[] | null | undefined
) => {
  if (reminders === null) {
    return { useDefault: true };
  }
  return reminders === undefined
    ? undefined
    : { overrides: reminders, useDefault: false };
};

const pageOf = (calendarId: string) => (list: typeof EventList.Type) => ({
  events: (list.items ?? []).map((event) => toEvent(calendarId, event)),
  next_page_token: list.nextPageToken ?? null,
});

export const listEventsLive = implement(listEvents, (input) =>
  Effect.gen(function* list() {
    const log = yield* EvlogLogger;
    const calendarId = input.calendar_id ?? PRIMARY;
    const single = input.single_events === true;
    const page = yield* byRoute({
      api: () =>
        service
          .send({
            account: input.account,
            method: "GET",
            ...eventsAt(calendarId),
            query: {
              // One kind; Google takes several as a repeated key, which connect cannot send yet.
              eventTypes: input.event_type,
              iCalUID: input.ical_uid,
              maxResults: input.limit ?? 250,
              // Google sorts by start only when each occurrence comes on its own.
              orderBy: single ? "startTime" : undefined,
              pageToken: input.page_token,
              q: input.query,
              showDeleted: input.show_deleted,
              singleEvents: single,
              timeMax:
                input.to === undefined ? undefined : withSeconds(input.to),
              timeMin:
                input.from === undefined ? undefined : withSeconds(input.from),
              timeZone: input.time_zone,
              updatedMin:
                input.updated_since === undefined
                  ? undefined
                  : withSeconds(input.updated_since),
            },
          })
          .pipe(service.as(EventList)),
      tools: () => listByTools(input, calendarId),
    }).pipe(onItsWay(service, input.account), Effect.map(pageOf(calendarId)));
    log.set({ events: { count: page.events.length } });
    return page;
  })
);

export const listInstancesLive = implement(listInstances, (input) =>
  Effect.gen(function* instances() {
    const log = yield* EvlogLogger;
    const calendarId = input.calendar_id ?? PRIMARY;
    const page = yield* byRoute({
      api: () =>
        service
          .send({
            account: input.account,
            method: "GET",
            ...under(eventsAt(calendarId, input.id), "instances"),
            query: {
              maxResults: input.limit ?? 250,
              pageToken: input.page_token,
              showDeleted: input.show_deleted,
              timeMax:
                input.to === undefined ? undefined : withSeconds(input.to),
              timeMin:
                input.from === undefined ? undefined : withSeconds(input.from),
              timeZone: input.time_zone,
            },
          })
          .pipe(service.as(EventList)),
      tools: () =>
        unsupported(
          "Google’s tools cannot limit the calendar search to one repeating series."
        ),
    }).pipe(onItsWay(service, input.account), Effect.map(pageOf(calendarId)));
    log.set({ event_id: input.id, events: { count: page.events.length } });
    return page;
  })
);

export const importEventLive = implement(importEvent, (input) =>
  Effect.gen(function* importOne() {
    yield* takesAll(importEvent, input);
    const log = yield* EvlogLogger;
    yield* leftTo(createAnyEvent, "guests", namesGuests(input));
    const calendarId = input.calendar_id ?? PRIMARY;
    const times = yield* timesOf(input.account, calendarId, input);
    yield* neverAnothersPrimary(input.account, calendarId);
    yield* notPublic(input.account, calendarId, createAnyEvent);
    const there = yield* withUid(input.account, calendarId, input.ical_uid);
    if (there !== undefined) {
      return yield* new AlreadyThere(there);
    }
    const event = yield* service
      .send({
        account: input.account,
        body: given({
          description: input.description,
          end: times.end,
          iCalUID: input.ical_uid,
          location: input.location,
          recurrence: input.recurrence,
          start: times.start,
          summary: input.summary,
        }),
        method: "POST",
        ...under(eventsAt(calendarId), "import"),
      })
      .pipe(service.as(GoogleEvent));
    log.set({ imported: { event_id: event.id } });
    return toEvent(calendarId, event);
  })
);
