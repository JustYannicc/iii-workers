// Out of office, focus time and working location: events of their own kind, created on the
// account's primary calendar
// (https://developers.google.com/workspace/calendar/api/v3/reference/events#eventType).
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { given } from "signalbox-connect/service";

import { PRIMARY } from "./events.ts";
import { eventsPath, GoogleEvent, shaped } from "./google.ts";
import { service } from "./service.ts";
import {
  createFocusTime,
  createOutOfOffice,
  setWorkingLocation,
} from "./special-contracts.ts";
import { timesOf } from "./times.ts";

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

export const setWorkingLocationLive = implement(setWorkingLocation, (input) =>
  create(input, "workingLocation", {
    // Google shows a working location to everyone and never as busy.
    transparency: "transparent",
    visibility: "public",
    workingLocationProperties: placeOf(input),
  })
);
