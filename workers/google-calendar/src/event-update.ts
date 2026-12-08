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
import { calendarZone, kindOf, meetRequest, timesOf } from "./times.ts";

type Input = typeof updateEvent.input.Type;

const transparencyOf = (busy: boolean) => (busy ? "opaque" : "transparent");

/** Whether the change has to see the event first. */
const needsCurrent = (input: Input) =>
  givesMoments(input) ||
  input.attendees !== undefined ||
  input.optional_attendees !== undefined ||
  input.meet === true ||
  repeatOnly(input);

/** Times with their offset and no zone: if the event repeats, Google needs a zone with them. */
const givesMoments = (input: Input) =>
  input.time_zone === undefined &&
  input.recurrence === undefined &&
  [input.start, input.end].some(
    (each) => each !== undefined && kindOf(each) === "instant"
  );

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
/**
 * A guest named in the new list. One the event has keeps their entry, answer and all, and stays
 * optional or not unless the caller gave optional_attendees, which then says.
 */
const keptGuest = (
  current: Current | undefined,
  email: string,
  optional: boolean | undefined
) => {
  const found = current?.attendees?.find(
    (each) => each.email?.toLowerCase() === email.toLowerCase()
  );
  if (found === undefined) {
    return given({ email, optional: optional === true ? true : undefined });
  }
  return optional === undefined ? found : { ...found, optional };
};

/** The guest list in place of the event's. */
const guestList = (input: Input, current: Current | undefined) => {
  if (input.attendees === undefined && input.optional_attendees === undefined) {
    return null;
  }
  const says = input.optional_attendees !== undefined;
  return [
    ...(input.attendees ?? []).map((email) =>
      keptGuest(current, email, says ? false : undefined)
    ),
    ...(input.optional_attendees ?? []).map((email) =>
      keptGuest(current, email, true)
    ),
  ];
};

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
    // The event's own rules count, so a repeating event made timed gets a zone.
    const times = yield* timesOf(
      input.account,
      calendarId,
      { ...input, recurrence: input.recurrence ?? current?.recurrence },
      { replacing: true }
    );
    const zone = yield* zoneOnly(input, calendarId, current);
    const meet = addsMeet(input, current);
    const event = yield* service
      .send({
        account: input.account,
        body: given({
          ...extrasBody(input),
          attendees: guestList(input, current) ?? undefined,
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
