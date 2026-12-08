// Watching for changes: Google pushes a notice to a public HTTPS address each time a calendar's
// events, its sharing, the account's calendar list or its settings change, until the channel
// expires or is stopped. Each function has its contract already, with the input and output it
// will keep; today it fails with NeedsAnotherRoute, because no public address takes Google's
// pushes yet. Until then a caller lists with updated_since.
import { Schema } from "effect";
import { writes } from "google-suite";
import { defineFunction } from "iii-effect";

import { account, calendarId, Failure, NeedsAnotherRoute } from "./common.ts";
import { Instant } from "./shapes.ts";

const refusing = (description: string) => ({
  description: `${description} Not offered yet: fails with NeedsAnotherRoute, which names the planned route.`,
  error: Schema.Union([Failure, NeedsAnotherRoute]),
});

// https://developers.google.com/workspace/calendar/api/guides/push
const ChannelId = Schema.String.check(Schema.isPattern(/^\S{1,64}$/u)).annotate(
  {
    description:
      "The channel's id, unique among the account's channels, at most 64 characters, such as a UUID. One is made unless given.",
  }
);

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
        "When the channel should end; Google's longest unless given, and Google may end it sooner.",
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
});

export const watchEvents = defineFunction({
  ...writes,
  ...refusing(
    "Watches a calendar's events: each change is pushed as it happens, as Google Calendar's own apps see it."
  ),
  id: "google-calendar::events::watch",
  input: Schema.Struct({ ...watching, calendar_id: calendarId }),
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
