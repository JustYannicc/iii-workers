/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The shapes of a calendar rather than an event: the list entry an account has, the calendar
// itself, its working hours and labels, who it is shared with, colours and settings.
import { Schema } from "effect";

export const Reminder = Schema.Struct({
  method: Schema.Literals(["popup", "email"]),
  minutes: Schema.Int.check(Schema.isBetween({ maximum: 40_320, minimum: 0 })),
});

export const Notification = Schema.Literals([
  "eventCreation",
  "eventChange",
  "eventCancellation",
  "eventResponse",
  "agenda",
]);

/** A calendar as it is in an account's list: how this account sees and shows it. */
export const ApiListEntry = Schema.Struct({
  access_role: Schema.String.annotate({
    description:
      "owner, writer, reader or freeBusyReader: what the account may do with it.",
  }),
  calendar_name: Schema.String.annotate({
    description:
      "What the calendar itself is called, for everyone who has it: what the functions that ask the person take as calendar_name.",
  }),
  color: Schema.NullOr(Schema.String).annotate({
    description: "Its colour in Google Calendar, as #rrggbb.",
  }),
  default_reminders: Schema.Array(Reminder).annotate({
    description: "The reminders its new events get.",
  }),
  email_notifications: Schema.Array(Notification).annotate({
    description:
      "What Google emails the account about: new, changed and cancelled events, answers, and the morning agenda.",
  }),
  hidden: Schema.Boolean.annotate({
    description: "Hidden from the list in Google Calendar.",
  }),
  id: Schema.String,
  primary: Schema.Boolean.annotate({
    description: "The account's own calendar.",
  }),
  selected: Schema.Boolean.annotate({
    description: "Its events are shown in Google Calendar.",
  }),
  summary: Schema.String.annotate({
    description:
      "Its name, as the person renamed it for themselves if they did.",
  }),
  time_zone: Schema.NullOr(Schema.String),
});
// Only the API returns the account's list settings. Writes keep that stricter shape.
export const ListEntry = Schema.Struct({
  ...ApiListEntry.fields,
  access_role: Schema.NullOr(Schema.String).annotate({
    description:
      "What the account may do. Null when Google's tools do not say.",
  }),
  calendar_name: Schema.NullOr(Schema.String).annotate({
    description:
      "The calendar's own name. Null when Google's tools do not give a title.",
  }),
  color: Schema.NullOr(Schema.String).annotate({
    description:
      "The calendar colour in #rrggbb. Null when Google does not say.",
  }),
  default_reminders: Schema.NullOr(Schema.Array(Reminder)).annotate({
    description:
      "Reminders for new events. Null when Google's tools do not say.",
  }),
  email_notifications: Schema.NullOr(Schema.Array(Notification)).annotate({
    description:
      "What Google emails the account about. Null when Google's tools do not say.",
  }),
  hidden: Schema.NullOr(Schema.Boolean).annotate({
    description: "Hidden from the list. Null when Google's tools do not say.",
  }),
  primary: Schema.NullOr(Schema.Boolean).annotate({
    description:
      "The account's own calendar. Null when Google's tools do not say.",
  }),
  selected: Schema.NullOr(Schema.Boolean).annotate({
    description:
      "Ticked to show its events. Null when Google's tools do not say.",
  }),
  summary: Schema.NullOr(Schema.String).annotate({
    description:
      "The person's name for it when available, otherwise the title. Null when Google's tools give neither.",
  }),
  time_zone: Schema.NullOr(Schema.String).annotate({
    description: "The calendar's time zone. Null when Google does not say.",
  }),
});
export type ListEntry = typeof ListEntry.Type;

/** A calendar in the list of one of several accounts. */
export const Calendar = Schema.Struct({
  ...ListEntry.fields,
  account: Schema.String,
});

const Day = Schema.Literals([
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
]);

/** When a person works, as Google Calendar's working hours say. */
export const WorkingHours = Schema.Struct({
  enabled: Schema.Boolean,
  times: Schema.Array(
    Schema.Struct({
      day: Day,
      end_minute: Schema.Int.check(
        Schema.isBetween({ maximum: 1440, minimum: 0 })
      ).annotate({
        description: "Minutes after midnight, the end not included.",
      }),
      start_minute: Schema.Int.check(
        Schema.isBetween({ maximum: 1440, minimum: 0 })
      ).annotate({
        description: "Minutes after midnight.",
      }),
    })
  ),
});

/** A label events of a calendar can carry. */
export const EventLabel = Schema.Struct({
  color: Schema.String.annotate({ description: "As #rrggbb." }),
  id: Schema.String,
  name: Schema.NullOr(Schema.String),
});

/** A calendar itself, the same for everyone who has it: its name, place and time zone. */
export const CalendarInfo = Schema.Struct({
  data_owner: Schema.NullOr(Schema.String).annotate({
    description:
      "Who owns a secondary calendar's data; null for a primary one.",
  }),
  description: Schema.NullOr(Schema.String),
  embed_url: Schema.String.annotate({
    description:
      "Where it shows on a web page, as Google's embed code has it; it shows only to those who may see the calendar.",
  }),
  event_labels: Schema.Array(EventLabel),
  id: Schema.String,
  labels_known: Schema.Boolean.annotate({
    description:
      "Google said which event labels it has; when false, event_labels is [] and it may still have some.",
  }),
  location: Schema.NullOr(Schema.String),
  public_ical_url: Schema.String.annotate({
    description:
      "Its public iCal address, as Google's settings show it; it answers only once the calendar is public (google-calendar::acl::create with default).",
  }),
  summary: Schema.String,
  time_zone: Schema.NullOr(Schema.String),
  working_hours: Schema.NullOr(WorkingHours).annotate({
    description: "A Workspace account's primary calendar only.",
  }),
});
export type CalendarInfo = typeof CalendarInfo.Type;

/** Who may do what with a calendar. */
export const Role = Schema.Literals([
  "none",
  "freeBusyReader",
  "reader",
  "writerWithoutPrivateAccess",
  "writer",
  "owner",
]);

/** One sharing rule of a calendar. */
export const AclRule = Schema.Struct({
  id: Schema.String.annotate({
    description: "The rule's id, such as user:ada@example.com.",
  }),
  role: Schema.String.annotate({
    description:
      "none, freeBusyReader, reader, writerWithoutPrivateAccess, writer or owner.",
  }),
  scope_type: Schema.String.annotate({
    description: "default (anyone, public), user, group or domain.",
  }),
  scope_value: Schema.NullOr(Schema.String).annotate({
    description: "The address or domain; null for default.",
  }),
});
export type AclRule = typeof AclRule.Type;

/**
 * A sharing rule's id: the scope and its address or domain, such as user:ada@example.com, or
 * default. No slash, so it stays one part of the address.
 */
export const RuleId = Schema.String.check(
  Schema.isPattern(/^(?=.*[A-Za-z0-9])[A-Za-z0-9._@:+-]+$/u)
).annotate({ description: "A rule's id from google-calendar::acl::list." });

export const Color = Schema.Struct({
  background: Schema.String,
  foreground: Schema.String,
  id: Schema.String,
});

export const Setting = Schema.Struct({
  id: Schema.String.annotate({
    description: "Such as timezone, locale, weekStart or format24HourTime.",
  }),
  value: Schema.String,
});
