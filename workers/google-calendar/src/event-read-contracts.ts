// Events read: one, a calendar's list, and a repeating event's occurrences.
import { Id } from "connect/service";
import { Schema } from "effect";
import { reads } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import { ToolReadFailure, account, calendarId, Failure } from "./common.ts";
import { LinksNow } from "./event-links.ts";
import { Event, EventType, Instant, TimeZone } from "./shapes.ts";

const Page = Schema.Struct({
  events: Schema.Array(Event),
  next_page_token: Schema.NullOr(Schema.String).annotate({
    description:
      "Pass as page_token to read the next page; null on the last page.",
  }),
});

const paging = {
  limit: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ maximum: 2500, minimum: 1 })).annotate({
      description: "Most events on one page, 250 unless given.",
    })
  ),
  page_token: Schema.optionalKey(Schema.String),
};

export const getEvent = defineFunction({
  title: "Show an event",
  ...reads,
  description:
    "Reads one event of a Google Calendar: when, title, place, description, guests and what each answered, the video link.",
  error: ToolReadFailure,
  id: "google-calendar::events::get",
  input: Schema.Struct({ account, calendar_id: calendarId, id: Id }),
  output: Schema.Struct({
    ...Event.fields,
    links: LinksNow.annotate({
      description:
        "Where every link of its description and of its place, and each of its files, leads, each once. A call that shows the event to more guests takes it as links_now.",
    }),
  }),
});

export const listEvents = defineFunction({
  title: "List a calendar's events",
  ...reads,
  description:
    "Lists the events of one calendar of one account, a page at a time. Repeating events come once, with their recurrence rules, unless single_events asks for each occurrence. For a day's plans across every account, google-calendar::agenda is the one to call.",
  error: ToolReadFailure,
  id: "google-calendar::events::list",
  input: Schema.Struct({
    account,
    calendar_id: calendarId,
    from: Schema.optionalKey(
      Instant.annotate({ description: "Only events ending after this." })
    ),
    ical_uid: Schema.optionalKey(
      Schema.String.annotate({ description: "Only the event with this UID." })
    ),
    ...paging,
    query: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "Only events with these words in their title, description, location or guests.",
      })
    ),
    show_deleted: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "Include cancelled events.",
      })
    ),
    event_type: Schema.optionalKey(
      EventType.annotate({
        description:
          "Only events of this kind, such as outOfOffice or workingLocation; every kind unless given.",
      })
    ),
    single_events: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "Each occurrence of a repeating event on its own, sorted by start; false unless given, which gives each repeating event once with its recurrence.",
      })
    ),
    time_zone: Schema.optionalKey(
      TimeZone.annotate({
        description:
          "Write times in this time zone; the calendar's own unless given.",
      })
    ),
    to: Schema.optionalKey(
      Instant.annotate({ description: "Only events starting before this." })
    ),
    updated_since: Schema.optionalKey(
      Instant.annotate({ description: "Only events changed since this." })
    ),
  }),
  output: Page,
});

export const listInstances = defineFunction({
  title: "List the dates of a repeating event",
  ...reads,
  description:
    "Lists the occurrences of one repeating event, a page at a time: each its own event, with its id and recurring_event_id.",
  error: Failure,
  id: "google-calendar::events::instances",
  input: Schema.Struct({
    account,
    calendar_id: calendarId,
    from: Schema.optionalKey(
      Instant.annotate({ description: "Only occurrences ending after this." })
    ),
    id: Id.annotate({ description: "The repeating event's id." }),
    ...paging,
    show_deleted: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "Include occurrences that were cancelled.",
      })
    ),
    time_zone: Schema.optionalKey(TimeZone),
    to: Schema.optionalKey(
      Instant.annotate({
        description: "Only occurrences starting before this.",
      })
    ),
  }),
  output: Page,
});
