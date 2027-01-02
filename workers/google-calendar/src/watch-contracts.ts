/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Watching for changes: Google pushes a notice to a public HTTPS address each time a calendar's
// events, its sharing, the account's calendar list or its settings change, until the channel
// expires or is stopped. Each function has its contract already, with the input and output it
// will keep; today it fails with NeedsAnotherRoute, because no public address takes Google's
// pushes yet. Until then a caller looks again: events with google-calendar::events::list and
// updated_since, sharing, the calendar list and settings by listing them whole.
import { Schema } from "effect";
import { writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import { account, calendarId, notOffered } from "./common.ts";
import { EventType, Instant } from "./shapes.ts";

// https://developers.google.com/workspace/calendar/api/guides/push
const ChannelId = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9\-_+/=]{1,64}$/u)
).annotate({
  description:
    "The channel's id, unique among every channel made through this worker's Google project (all its accounts), at most 64 of letters, digits and -_+/=, such as a UUID. One is made unless given.",
});

// No address in the input: a caller who named one could have a person's changes pushed anywhere.
// Google pushes to the worker's own public address, which the answer's address says.
const watching = {
  account,
  channel_id: Schema.optionalKey(ChannelId),
  expires_at: Schema.optionalKey(
    Instant.annotate({
      description:
        "When the channel should end; Google's default, a week, unless given, and Google may end it sooner.",
    })
  ),
  token: Schema.optionalKey(
    Schema.String.check(Schema.isMaxLength(256)).annotate({
      description:
        "Sent back with every notice, so the receiver can tell the notices are its own.",
    })
  ),
};

/** Why none of them can act yet. */
export const NO_ADDRESS =
  "Google pushes changes only to a public HTTPS address, and none takes them for this worker yet.";

/** A channel Google pushes change notices through. */
export const Channel = Schema.Struct({
  address: Schema.String.annotate({
    description:
      "The worker's own public address, where Google pushes the notices.",
  }),
  channel_id: Schema.String,
  expires_at: Schema.NullOr(Schema.String).annotate({
    description: "When Google ends the channel.",
  }),
  resource_id: Schema.String.annotate({
    description:
      "What is watched, as Google names it; google-calendar::channels::stop takes it.",
  }),
  resource_uri: Schema.String,
  token: Schema.NullOr(Schema.String).annotate({
    description: "The token the watch was given, which every notice carries.",
  }),
});

export const watchEvents = defineFunction({
  title: "Hear of changed events (not offered)",
  ...writes,
  ...notOffered(
    "Watches a calendar's events: each change is pushed as it happens, as Google Calendar's own apps see it. Google's notices go only to the worker's own public address, never to one a caller names."
  ),
  id: "google-calendar::events::watch",
  input: Schema.Struct({
    ...watching,
    calendar_id: calendarId,
    event_type: Schema.optionalKey(
      EventType.annotate({
        description:
          "Only changes to events of this kind; every kind unless given. Google takes several as a repeated key, which connect cannot send yet.",
      })
    ),
  }),
  onBehalf: "nobody_else",
  output: Channel,
  refuses: NO_ADDRESS,
});

export const watchAcl = defineFunction({
  title: "Hear of sharing changes (not offered)",
  ...writes,
  ...notOffered(
    "Watches who a calendar is shared with: each change is pushed as it happens. Google's notices go only to the worker's own public address, never to one a caller names."
  ),
  id: "google-calendar::acl::watch",
  input: Schema.Struct({ ...watching, calendar_id: calendarId }),
  onBehalf: "nobody_else",
  output: Channel,
  refuses: NO_ADDRESS,
});

export const watchCalendarList = defineFunction({
  title: "Hear of list changes (not offered)",
  ...writes,
  ...notOffered(
    "Watches the account's list of calendars: a calendar added, removed, shown, hidden or recoloured is pushed as it happens. Google's notices go only to the worker's own public address, never to one a caller names."
  ),
  id: "google-calendar::calendar-list::watch",
  input: Schema.Struct(watching),
  onBehalf: "nobody_else",
  output: Channel,
  refuses: NO_ADDRESS,
});

export const watchSettings = defineFunction({
  title: "Hear of changed settings (not offered)",
  ...writes,
  ...notOffered(
    "Watches the account's Google Calendar settings: each change is pushed as it happens. Google's notices go only to the worker's own public address, never to one a caller names."
  ),
  id: "google-calendar::settings::watch",
  input: Schema.Struct(watching),
  onBehalf: "nobody_else",
  output: Channel,
  refuses: NO_ADDRESS,
});

export const stopChannel = defineFunction({
  title: "Stop hearing of changes (not offered)",
  ...writes,
  ...notOffered(
    "Stops a channel made by one of the watch functions, so Google pushes no more."
  ),
  id: "google-calendar::channels::stop",
  input: Schema.Struct({
    account,
    channel_id: ChannelId.annotate({ description: "The channel's id." }),
    resource_id: Schema.String.check(Schema.isMinLength(1)).annotate({
      description: "The channel's resource_id, as the watch answered it.",
    }),
  }),
  onBehalf: "nobody_else",
  output: Schema.Struct({ channel_id: Schema.String }),
  refuses: NO_ADDRESS,
});

/** `google-calendar::on-event-changed`: one event created, changed or cancelled. Ids only. */
export const EventChange = Schema.Struct({
  account: Schema.String.annotate({
    description: "The connected Google account the calendar belongs to.",
  }),
  at: Schema.String.annotate({
    description: "When Google last changed the event (RFC 3339).",
  }),
  calendar: Schema.String.annotate({
    description:
      "The person's label for the calendar, from the watchCalendars setting: never the calendar's id, which for a shared calendar is often an email address.",
  }),
  calendar_event_id: Schema.String.annotate({
    description:
      "The event's id in its calendar; read it with google-calendar::events::get.",
  }),
  event_id: Schema.String.annotate({
    description:
      "The same for the same change: one can come twice, so act once per event_id. The account, calendar and event, and Google's time of the change (`cancelled` for a cancellation).",
  }),
  recurring_event_id: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "Set when the event is one occurrence of a repeating event: the repeating event's id, so an occurrence can be told from its series.",
    })
  ),
  kind: Schema.Literals(["created", "changed", "cancelled"]).annotate({
    description:
      "created and cancelled say what happened; changed is anything else (moved, renamed, a guest answered).",
  }),
});
export type EventChange = typeof EventChange.Type;

// An event of iii's kind: only this worker calls it, others observe it. Google cannot push to an
// engine kept off the internet, so the worker asks Calendar what changed (its sync token), while
// something observes.
export const eventChanged = defineFunction({
  description:
    "Called by google-calendar once per event created, changed or cancelled in the calendars its settings name, of one account: the default one, unless watchAccount names another. A change in any other connected account raises nothing. Observe it and filter on input.kind; read the event with google-calendar::events::get. Only google-calendar calls it.",
  id: "google-calendar::on-event-changed",
  input: EventChange,
  output: EventChange,
  private: true,
});
