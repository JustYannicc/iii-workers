// Watching for changes: Google pushes a notice to a public HTTPS address each time a calendar's
// events, its sharing, the account's calendar list or its settings change, until the channel
// expires or is stopped. Each function has its contract already, with the input and output it
// will keep; today it fails with NeedsAnotherRoute, because no public address takes Google's
// pushes yet. Until then a caller looks again: events with google-calendar::events::list and
// updated_since, sharing, the calendar list and settings by listing them whole.
import { Schema } from "effect";
import { writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import { account, calendarId, refusing } from "./common.ts";
import { EventType, Instant } from "./shapes.ts";

// https://developers.google.com/workspace/calendar/api/guides/push
const ChannelId = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9\-_+/=]{1,64}$/u)
).annotate({
  description:
    "The channel's id, unique among every channel made through this worker's Google project (all its accounts), at most 64 of letters, digits and -_+/=, such as a UUID. One is made unless given.",
});

const watching = {
  account,
  address: Schema.optionalKey(
    Schema.String.check(Schema.isPattern(/^https:\/\/\S+$/u)).annotate({
      description:
        "The public HTTPS address Google pushes each change notice to; the worker's own unless given.",
    })
  ),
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

/** A channel Google pushes change notices through. */
export const Channel = Schema.Struct({
  address: Schema.String,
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
  ...writes,
  ...refusing(
    "Watches a calendar's events: each change is pushed as it happens, as Google Calendar's own apps see it."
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
  output: Channel,
});

export const watchAcl = defineFunction({
  ...writes,
  ...refusing(
    "Watches who a calendar is shared with: each change is pushed as it happens."
  ),
  id: "google-calendar::acl::watch",
  input: Schema.Struct({ ...watching, calendar_id: calendarId }),
  output: Channel,
});

export const watchCalendarList = defineFunction({
  ...writes,
  ...refusing(
    "Watches the account's list of calendars: a calendar added, removed, shown, hidden or recoloured is pushed as it happens."
  ),
  id: "google-calendar::calendar-list::watch",
  input: Schema.Struct(watching),
  output: Channel,
});

export const watchSettings = defineFunction({
  ...writes,
  ...refusing(
    "Watches the account's Google Calendar settings: each change is pushed as it happens."
  ),
  id: "google-calendar::settings::watch",
  input: Schema.Struct(watching),
  output: Channel,
});

export const stopChannel = defineFunction({
  ...writes,
  ...refusing(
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
  output: Schema.Struct({ channel_id: Schema.String }),
});
