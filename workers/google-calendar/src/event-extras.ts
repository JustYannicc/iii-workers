// What an event can carry beyond its time, title and guests, the same on create and update: its
// colour or label, who may see it, what guests may do, optional guests and Drive attachments.
import { Schema } from "effect";
import { given } from "signalbox-connect/service";

import { Email } from "./shapes.ts";

export const extras = {
  attachments: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        file_url: Schema.String.annotate({
          description:
            "The file's address, as Google Drive gives it (its alternateLink).",
        }),
        title: Schema.optionalKey(Schema.String),
      })
    )
      .check(Schema.isMaxLength(25))
      .annotate({
        description:
          "Google Drive files to attach, in place of the event's attachments; at most 25.",
      })
  ),
  color_id: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "The event's colour, an id from google-calendar::colors::get (its event colours).",
    })
  ),
  guests_can_invite_others: Schema.optionalKey(Schema.Boolean),
  guests_can_modify: Schema.optionalKey(Schema.Boolean),
  guests_can_see_other_guests: Schema.optionalKey(Schema.Boolean),
  label_id: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "One of the calendar's event labels (google-calendar::calendars::get); it takes the place of color_id. An empty string removes the label.",
    })
  ),
  optional_attendees: Schema.optionalKey(
    Schema.Array(Email).annotate({
      description: "Guests whose coming is optional.",
    })
  ),
  visibility: Schema.optionalKey(
    Schema.Literals(["default", "public", "private"]).annotate({
      description:
        "Who sees its details: as the calendar says, everyone who sees the calendar, or only its guests.",
    })
  ),
};

interface Extras {
  readonly attachments?: readonly { file_url: string; title?: string }[];
  readonly color_id?: string;
  readonly guests_can_invite_others?: boolean;
  readonly guests_can_modify?: boolean;
  readonly guests_can_see_other_guests?: boolean;
  readonly label_id?: string;
  readonly visibility?: string;
}

/** The extras as Google's event body takes them. */
export const extrasBody = (input: Extras) =>
  given({
    attachments: input.attachments?.map((each) =>
      given({ fileUrl: each.file_url, title: each.title })
    ),
    colorId: input.color_id,
    eventLabelId: input.label_id,
    guestsCanInviteOthers: input.guests_can_invite_others,
    guestsCanModify: input.guests_can_modify,
    guestsCanSeeOtherGuests: input.guests_can_see_other_guests,
    visibility: input.visibility,
  });

/** The query an event body with these extras needs. */
export const extrasQuery = (input: Extras) => ({
  eventLabelVersion: input.label_id === undefined ? undefined : 1,
  supportsAttachments: input.attachments === undefined ? undefined : true,
});

/** Guests, required and optional, as Google's attendees. */
export const guestsOf = (
  required: readonly string[] | undefined,
  optional: readonly string[] | undefined
) =>
  required === undefined && optional === undefined
    ? undefined
    : [
        ...(required ?? []).map((email) => ({ email })),
        ...(optional ?? []).map((email) => ({ email, optional: true })),
      ];
