// Out of office, focus time and working location: events of their own kind, created on the
// account's primary calendar
// (https://developers.google.com/workspace/calendar/api/v3/reference/events#eventType).
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { given } from "signalbox-connect/service";

import { BadTimes } from "./common.ts";
import { PRIMARY } from "./events.ts";
import { eventsPath, GoogleEvent, shaped } from "./google.ts";
import { service } from "./service.ts";
import {
  createBirthday,
  createFocusTime,
  createOutOfOffice,
  setWorkingLocation,
} from "./special-contracts.ts";
import { kindOf, timesOf } from "./times.ts";

const DECLINE = {
  all: "declineAllConflictingInvitations",
  new: "declineOnlyNewConflictingInvitations",
  none: "declineNone",
} as const;

const declining = (input: {
  auto_decline?: keyof typeof DECLINE;
  decline_message?: string;
}) =>
  given({
    autoDeclineMode: DECLINE[input.auto_decline ?? "none"],
    declineMessage: input.decline_message,
  });

interface Span {
  readonly account?: string;
  readonly start: string;
  readonly end: string;
  readonly time_zone?: string;
}

const create = (
  input: Span,
  kind: string,
  fields: Readonly<Record<string, unknown>>
) =>
  Effect.gen(function* special() {
    const log = yield* EvlogLogger;
    // Google refuses out of office and focus time as all-day events.
    if (kind !== "workingLocation" && kindOf(input.start) === "day") {
      return yield* new BadTimes({
        reason:
          "out of office and focus time take times, not whole days: give the first moment and the last",
      });
    }
    const times = yield* timesOf(input.account, PRIMARY, input);
    const event = yield* service
      .send({
        account: input.account,
        body: given({
          ...fields,
          end: times.end,
          eventType: kind,
          start: times.start,
        }),
        method: "POST",
        path: eventsPath(PRIMARY),
      })
      .pipe(service.as(GoogleEvent));
    log.set({ created: { event_id: event.id, event_type: kind } });
    return shaped(PRIMARY, event);
  });

export const createOutOfOfficeLive = implement(createOutOfOffice, (input) =>
  create(input, "outOfOffice", {
    outOfOfficeProperties: declining(input),
    summary: input.summary ?? "Out of office",
  })
);

export const createFocusTimeLive = implement(createFocusTime, (input) =>
  create(input, "focusTime", {
    focusTimeProperties: given({
      ...declining(input),
      chatStatus: input.chat_status,
    }),
    summary: input.summary ?? "Focus time",
  })
);

const placeOf = (input: typeof setWorkingLocation.input.Type) => {
  if (input.where === "home") {
    return { homeOffice: {}, type: "homeOffice" };
  }
  return input.where === "office"
    ? {
        officeLocation: given({
          buildingId: input.building_id,
          label: input.label,
        }),
        type: "officeLocation",
      }
    : { customLocation: given({ label: input.label }), type: "customLocation" };
};

export const createBirthdayLive = implement(createBirthday, (input) =>
  Effect.gen(function* birthday() {
    const log = yield* EvlogLogger;
    const calendarId = input.calendar_id ?? PRIMARY;
    const next = new Date(Date.parse(`${input.date}T00:00:00Z`) + 86_400_000)
      .toISOString()
      .slice(0, 10);
    // Google's rules for a birthday: one whole day, yearly, private, free
    // (https://developers.google.com/workspace/calendar/api/guides/event-types).
    const leapDay = input.date.endsWith("-02-29");
    const event = yield* service
      .send({
        account: input.account,
        body: given({
          birthdayProperties: { type: "birthday" },
          colorId: input.color_id,
          end: { date: next },
          eventType: "birthday",
          recurrence: [
            leapDay
              ? "RRULE:FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=-1"
              : "RRULE:FREQ=YEARLY",
          ],
          reminders:
            input.reminders === undefined
              ? undefined
              : { overrides: input.reminders, useDefault: false },
          start: { date: input.date },
          summary: input.summary,
          transparency: "transparent",
          visibility: "private",
        }),
        method: "POST",
        path: eventsPath(calendarId),
      })
      .pipe(service.as(GoogleEvent));
    log.set({ created: { event_id: event.id, event_type: "birthday" } });
    return shaped(calendarId, event);
  })
);

export const setWorkingLocationLive = implement(setWorkingLocation, (input) =>
  create(input, "workingLocation", {
    // Google shows a working location to everyone and never as busy.
    transparency: "transparent",
    visibility: "public",
    workingLocationProperties: placeOf(input),
  })
);
