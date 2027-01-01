// The parts of Google's Calendar tool answer that the event and its links use.
// Keep the original answer for the version, including fields we do not display.
import { given } from "connect/service";
import { Effect, Schema, SchemaGetter, Struct } from "effect";
import { decodeUnknownEffect } from "effect/SchemaParser";

import { fingerprintOf } from "./fingerprint.ts";
import { GoogleAttendee, GoogleEvent } from "./google.ts";
import { Instant, isReal } from "./shapes.ts";

export const kinds = {
  birthday: "BIRTHDAY",
  default: "DEFAULT",
  focusTime: "FOCUS_TIME",
  fromGmail: "FROM_GMAIL",
  outOfOffice: "OUT_OF_OFFICE",
  workingLocation: "WORKING_LOCATION",
} as const;

const types = new Map<string, string>(
  Object.entries(kinds).map(([key, value]) => [value, key])
);

const text = Schema.optionalKey(Schema.String);
const flag = Schema.optionalKey(Schema.Boolean);
const time = Schema.optionalKey(
  Schema.Struct({
    date: Schema.optionalKey(
      Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u), isReal)
    ),
    dateTime: Schema.optionalKey(Instant),
    timeZone: text,
  }).check(
    Schema.makeFilter(
      ({ date, dateTime }) => (date === undefined) !== (dateTime === undefined)
    )
  )
);

const modes = {
  AUTO_DECLINE_MODE_UNSPECIFIED: "unsaid",
  DECLINE_ALL_CONFLICTING_INVITATIONS: "declineAllConflictingInvitations",
  DECLINE_NONE: "declineNone",
  DECLINE_ONLY_NEW_CONFLICTING_INVITATIONS:
    "declineOnlyNewConflictingInvitations",
} as const;
const declining = Schema.optionalKey(
  Schema.Struct({
    autoDeclineMode: Schema.optionalKey(
      Schema.Literals([
        "AUTO_DECLINE_MODE_UNSPECIFIED",
        "DECLINE_ALL_CONFLICTING_INVITATIONS",
        "DECLINE_NONE",
        "DECLINE_ONLY_NEW_CONFLICTING_INVITATIONS",
      ])
    ),
  })
);

const ToolFields = Schema.Struct({
  attachments: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        fileUrl: Schema.NonEmptyString,
        title: text,
      })
    )
  ),
  attendees: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        ...Struct.omit(GoogleAttendee.fields, ["optional"]),
        optionalAttendee: flag,
      })
    )
  ),
  availability: Schema.optionalKey(
    Schema.Literals([
      "AVAILABILITY_BUSY",
      "AVAILABILITY_FREE",
      "AVAILABILITY_UNSPECIFIED",
    ])
  ),
  colorId: text,
  conferenceData: Schema.optionalKey(
    Schema.Struct({
      videoEntryPoint: Schema.optionalKey(Schema.Struct({ uri: text })),
    })
  ),
  conferenceUrl: text,
  description: text,
  end: time,
  eventType: Schema.optionalKey(
    Schema.Literals(["EVENT_TYPE_UNSPECIFIED", ...Object.values(kinds)])
  ),
  focusTimeProperties: declining,
  guestPermissions: Schema.optionalKey(
    Schema.Struct({
      guestsCanInviteOthers: flag,
      guestsCanModify: flag,
      guestsCanSeeGuests: flag,
    })
  ),
  htmlLink: text,
  id: Schema.NonEmptyString,
  label: Schema.optionalKey(Schema.Struct({ id: text })),
  location: text,
  organizer: Schema.optionalKey(Schema.Struct({ email: text, self: flag })),
  outOfOfficeProperties: declining,
  recurrence: Schema.optionalKey(Schema.Array(Schema.String)),
  recurringEventId: text,
  start: time,
  status: text,
  summary: text,
  transparency: text,
  visibility: text,
}).check(
  Schema.makeFilter(({ start, end, status }) => {
    if (start === undefined || end === undefined) {
      return status === "cancelled" && start === undefined && end === undefined;
    }
    return (start.date === undefined) === (end.date === undefined);
  })
);

const decline = (
  mode: NonNullable<
    (typeof ToolFields.Type)["focusTimeProperties"]
  >["autoDeclineMode"]
) => (mode === undefined ? {} : { autoDeclineMode: modes[mode] });

const transparencyOf = (
  availability: (typeof ToolFields.Type)["availability"],
  transparency: string | undefined
) => {
  if (availability === undefined) {
    return transparency;
  }
  return availability === "AVAILABILITY_FREE" ? "transparent" : "opaque";
};

const asEvent = ({
  attendees,
  availability,
  conferenceData,
  conferenceUrl,
  eventType,
  focusTimeProperties,
  guestPermissions,
  label,
  outOfOfficeProperties,
  transparency,
  ...same
}: typeof ToolFields.Type) => ({
  ...same,
  attendees: attendees?.map(({ optionalAttendee, ...attendee }) => ({
    ...attendee,
    ...(optionalAttendee !== undefined && { optional: optionalAttendee }),
  })),
  eventLabelId: label?.id,
  eventType: types.get(eventType ?? "") ?? "default",
  focusTimeProperties: decline(focusTimeProperties?.autoDeclineMode),
  guestsCanInviteOthers: guestPermissions?.guestsCanInviteOthers,
  guestsCanModify: guestPermissions?.guestsCanModify,
  guestsCanSeeOtherGuests: guestPermissions?.guestsCanSeeGuests,
  hangoutLink: conferenceData?.videoEntryPoint?.uri ?? conferenceUrl,
  outOfOfficeProperties: decline(outOfOfficeProperties?.autoDeclineMode),
  transparency: transparencyOf(availability, transparency),
});

export const ToolEvent = Schema.Record(Schema.String, Schema.Json).pipe(
  Schema.decodeTo(Schema.toType(GoogleEvent), {
    decode: SchemaGetter.transformEffect((raw) =>
      decodeUnknownEffect(ToolFields)(raw).pipe(
        Effect.flatMap((fields) =>
          decodeUnknownEffect(Schema.toType(GoogleEvent))({
            ...given(asEvent(fields)),
            fingerprint: fingerprintOf(
              Struct.omit(raw, ["overrideReminders", "useDefaultReminders"])
            ),
          })
        )
      )
    ),
    encode: SchemaGetter.forbidden(() => "An event is only read."),
  })
);
