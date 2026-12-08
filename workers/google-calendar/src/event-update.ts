// Changing an event: only the fields given change. Google merges a patch's objects into what is
// there and replaces its lists, so a few changes need what is there first.
import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { given } from "signalbox-connect/service";

import { updateEvent } from "./event-contracts.ts";
import { extrasBody, extrasQuery } from "./event-extras.ts";
import { PRIMARY, read, remindersOf } from "./events.ts";
import { eventsPath, GoogleEvent, shaped } from "./google.ts";
import type { GoogleEvent as Current } from "./google.ts";
import { service } from "./service.ts";
import { calendarZone, meetRequest, timesOf } from "./times.ts";

type Input = typeof updateEvent.input.Type;

const transparencyOf = (busy: boolean) => (busy ? "opaque" : "transparent");

/** Whether the change has to see the event first. */
const needsCurrent = (input: Input) =>
  input.attendees !== undefined ||
  input.optional_attendees !== undefined ||
  input.meet === true ||
  repeatOnly(input);

const noTimes = (input: Input) =>
  input.start === undefined && input.end === undefined;

const repeatOnly = (input: Input) =>
  noTimes(input) && (input.recurrence ?? []).length > 0;

/**
 * A zone alone, or a repeat added to a timed event written without one (Google needs it): the zone
 * on both ends, which a patch merges in beside their times.
 */
const zoneOnly = (
  input: Input,
  calendarId: string,
  current: Current | undefined
) =>
  Effect.gen(function* zone() {
    if (noTimes(input) && input.time_zone !== undefined) {
      return { timeZone: input.time_zone };
    }
    const needs =
      repeatOnly(input) &&
      current?.start?.dateTime !== undefined &&
      current.start.timeZone === undefined;
    return needs
      ? { timeZone: yield* calendarZone(input.account, calendarId) }
      : undefined;
  });

/** The guest list in place of the event's; a guest kept keeps their entry, answer and all. */
const keptGuest = (
  current: Current | undefined,
  email: string,
  optional: boolean
) => {
  const found = current?.attendees?.find(
    (each) => each.email?.toLowerCase() === email.toLowerCase()
  );
  return found === undefined
    ? given({ email, optional: optional ? true : undefined })
    : { ...found, optional };
};

const guestList = (input: Input, current: Current | undefined) =>
  input.attendees === undefined && input.optional_attendees === undefined
    ? undefined
    : [
        ...(input.attendees ?? []).map((email) =>
          keptGuest(current, email, false)
        ),
        ...(input.optional_attendees ?? []).map((email) =>
          keptGuest(current, email, true)
        ),
      ];

/** A new Meet link only where there is none: another would change the link guests have. */
const addsMeet = (input: Input, current: Current | undefined) =>
  input.meet === true &&
  current?.hangoutLink === undefined &&
  (current?.conferenceData?.entryPoints ?? []).length === 0;

export const updateEventLive = implement(updateEvent, (input) =>
  Effect.gen(function* update() {
    const log = yield* EvlogLogger;
    const calendarId = input.calendar_id ?? PRIMARY;
    log.set({ event_id: input.id });
    const current = needsCurrent(input)
      ? yield* read(input.account, calendarId, input.id)
      : undefined;
    const times = yield* timesOf(input.account, calendarId, input, {
      replacing: true,
    });
    const zone = yield* zoneOnly(input, calendarId, current);
    const meet = addsMeet(input, current);
    const event = yield* service
      .send({
        account: input.account,
        body: given({
          ...extrasBody(input),
          attendees: guestList(input, current),
          conferenceData: meet ? meetRequest(randomUUID()) : undefined,
          description: input.description,
          end: times.end ?? zone,
          location: input.location,
          recurrence: input.recurrence,
          reminders: remindersOf(input.reminders),
          start: times.start ?? zone,
          summary: input.summary,
          transparency:
            input.busy === undefined ? undefined : transparencyOf(input.busy),
        }),
        method: "PATCH",
        path: eventsPath(calendarId, input.id),
        query: {
          ...extrasQuery(input),
          conferenceDataVersion: meet ? 1 : undefined,
          sendUpdates: input.send_updates,
        },
      })
      .pipe(service.as(GoogleEvent));
    return shaped(calendarId, event);
  })
);
