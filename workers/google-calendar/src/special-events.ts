// Out of office, focus time and working location: events of their own kind, created on the
// account's primary calendar
// (https://developers.google.com/workspace/calendar/api/v3/reference/events#eventType).
import { given } from "connect/service";
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { leftTo } from "./asks.ts";
import { BadTimes } from "./common.ts";
import { eventsAt, GoogleEvent, PRIMARY, toEvent } from "./google.ts";
import { service } from "./service.ts";
import { isPublicAs, neverAnothersPrimary, notPublic } from "./sharing.ts";
import {
  createBirthday,
  createDecliningFocusTime,
  createFocusTime,
  createOutOfOffice,
  describeDecliningFocusTime,
  describeOutOfOffice,
  describeWorkingLocation,
  setWorkingLocation,
} from "./special-contracts.ts";
import {
  decliningFocusLine,
  outOfOfficeLine,
  workingLocationLine,
} from "./special-lines.ts";
import { describing, takesAll } from "./takes.ts";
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
  fields: Readonly<Record<string, unknown>>,
  isNamed = true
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
    const times = yield* timesOf(input.account, PRIMARY, input, { isNamed });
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
        ...eventsAt(PRIMARY),
      })
      .pipe(service.as(GoogleEvent));
    log.set({ created: { event_id: event.id, event_type: kind } });
    return toEvent(PRIMARY, event);
  });

export const createOutOfOfficeLive = implement(createOutOfOffice, (input) =>
  Effect.gen(function* away() {
    yield* requirePersonApproval(createOutOfOffice);
    yield* takesAll(createOutOfOffice, input);
    yield* isPublicAs(input.account, PRIMARY, input.public_calendar);
    return yield* create(input, "outOfOffice", {
      outOfOfficeProperties: declining(input),
      summary: input.summary ?? "Out of office",
    });
  })
);

const focus = (
  input: Omit<typeof createDecliningFocusTime.input.Type, "public_calendar">,
  isNamed: boolean
) =>
  create(
    input,
    "focusTime",
    {
      focusTimeProperties: given({
        ...declining(input),
        chatStatus: input.chat_status,
      }),
      summary: input.summary ?? "Focus time",
    },
    isNamed
  );

export const createFocusTimeLive = implement(createFocusTime, (asked) =>
  Effect.gen(function* focusing() {
    yield* takesAll(createFocusTime, asked);
    const { auto_decline = "none", decline_message, ...input } = asked;
    yield* leftTo(
      createDecliningFocusTime,
      "declines",
      auto_decline !== "none" || decline_message !== undefined
    );
    yield* notPublic(input.account, PRIMARY, createDecliningFocusTime);
    return yield* focus({ ...input, auto_decline }, false);
  })
);

export const createDecliningFocusTimeLive = implement(
  createDecliningFocusTime,
  (input) =>
    Effect.gen(function* focusing() {
      yield* requirePersonApproval(createDecliningFocusTime);
      yield* takesAll(createDecliningFocusTime, input);
      yield* isPublicAs(input.account, PRIMARY, input.public_calendar);
      return yield* focus(input, true);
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
    yield* takesAll(createBirthday, input);
    const log = yield* EvlogLogger;
    const calendarId = input.calendar_id ?? PRIMARY;
    yield* neverAnothersPrimary(input.account, calendarId);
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
        ...eventsAt(calendarId),
      })
      .pipe(service.as(GoogleEvent));
    log.set({ created: { event_id: event.id, event_type: "birthday" } });
    return toEvent(calendarId, event);
  })
);

export const setWorkingLocationLive = implement(setWorkingLocation, (input) =>
  Effect.gen(function* working() {
    yield* requirePersonApproval(setWorkingLocation);
    yield* takesAll(setWorkingLocation, input);
    yield* isPublicAs(input.account, PRIMARY, input.public_calendar);
    return yield* create(input, "workingLocation", {
      // Google shows a working location to everyone and never as busy.
      transparency: "transparent",
      visibility: "public",
      workingLocationProperties: placeOf(input),
    });
  })
);

export const describeOutOfOfficeLive = describing(
  describeOutOfOffice,
  outOfOfficeLine
);
export const describeDecliningFocusTimeLive = describing(
  describeDecliningFocusTime,
  decliningFocusLine
);
export const describeWorkingLocationLive = describing(
  describeWorkingLocation,
  workingLocationLine
);
