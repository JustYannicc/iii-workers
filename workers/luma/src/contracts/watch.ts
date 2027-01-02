/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Changes as iii events. The worker looks at what it watches on a schedule (checkEveryMinutes),
// compares it with what it saw last time, and raises luma::on-change for each difference:
//
// - watched calendars and Discover pages, through their public iCal feeds: events added, moved,
//   cancelled (a calendar), or no longer listed (event.left, a Discover page);
// - watched events, through Luma's API with a connected key: registration opening, a place
//   freeing, a new time or place, cancelled;
// - the hosted calendars (hostAccounts): their events' changes, and each guest registering or
//   changing status or checking in;
// - the person's own feed, when connected: a new registration, a new time or place, and an event
//   leaving it (event.left: cancelled, or the person cancelled or was declined).
//
// A watched event's watch ends once the event has ended or is gone.
//
// Webhooks would tell sooner, but Luma sends them only to a public address; the engine has none.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { takesOnly } from "person-approval/line";

import { ApprovalStatus, EventId, PublicFeedId } from "./shapes.ts";

export const ChangeKind = Schema.Literals([
  "event.added",
  "event.changed",
  "event.canceled",
  "event.left",
  "registration.opened",
  "registration.closed",
  "spot.freed",
  "guest.registered",
  "guest.updated",
]);
export type ChangeKind = typeof ChangeKind.Type;

export const SourceKind = Schema.Literals([
  "calendar",
  "event",
  "hosted",
  "mine",
]);
export type SourceKind = typeof SourceKind.Type;

/** What a look keeps of one event, and what a change shows before and after. */
export const Seen = Schema.Struct({
  end_at: Schema.NullOr(Schema.String),
  id: Schema.String,
  name: Schema.String,
  place: Schema.NullOr(Schema.String),
  registration_open: Schema.NullOr(Schema.Boolean),
  spots_remaining: Schema.NullOr(Schema.Finite),
  start_at: Schema.String,
  url: Schema.NullOr(Schema.String),
  waitlist: Schema.NullOr(Schema.Boolean),
});
export type Seen = typeof Seen.Type;

export const SeenGuest = Schema.Struct({
  checked_in: Schema.Boolean,
  email: Schema.String,
  id: Schema.String,
  name: Schema.NullOr(Schema.String),
  status: ApprovalStatus,
});
export type SeenGuest = typeof SeenGuest.Type;

export const Change = Schema.Struct({
  account: Schema.NullOr(Schema.String).annotate({
    description:
      "The connect account the change was seen through; null for a public feed.",
  }),
  before: Schema.NullOr(Seen).annotate({
    description:
      "The event as last seen, for event.changed and the registration kinds.",
  }),
  event: Seen,
  fields: Schema.Array(Schema.Literals(["name", "time", "place"])).annotate({
    description: "For event.changed: what changed.",
  }),
  guest: Schema.NullOr(SeenGuest).annotate({
    description: "For guest.registered and guest.updated: the guest now.",
  }),
  guest_before: Schema.NullOr(SeenGuest),
  kind: ChangeKind,
  seen_at: Schema.String,
  source: Schema.Struct({ id: Schema.String, kind: SourceKind }),
});
export type Change = typeof Change.Type;

export const onChange = defineFunction({
  description:
    "Raised for each change luma sees on what it watches: an event added to a watched calendar or Discover page, a new time or place, a cancellation, an event leaving the person's own list, registration opening, a place freeing on a full event, a guest registering or changing status on a hosted event. Observe it to start an automation.",
  id: "luma::on-change",
  input: Change,
  output: Change,
  private: true,
});

export const alert = defineFunction({
  callerBound: true,
  description:
    "Tell the person about matching public events delivered by the luma::on-change observer.",
  id: "luma::alert",
  internal: true,
  observable: false,
  onBehalf: "sends_to_person",
  // An observer's delivery is the engine's to shape: open to other fields.
  input: Schema.Struct({ input: Change }),
  output: Schema.Struct({}),
});

export const Watch = Schema.Struct({
  added_at: Schema.String,
  id: Schema.String,
  kind: Schema.Literals(["calendar", "event"]),
  note: Schema.NullOr(Schema.String),
});
export type Watch = typeof Watch.Type;

/** iii's state worker, which keeps the watch list and what was seen, could not be reached, or another look held it too long. */
export class LookUnavailable extends Schema.TaggedError<LookUnavailable>()(
  "LookUnavailable",
  { reason: Schema.String }
) {
  override get message() {
    return `luma could not reach what it keeps in iii's state worker: ${this.reason}`;
  }
}

const WatchId = Schema.Union([PublicFeedId, EventId]);

export const addWatch = defineFunction({
  title: "Watch a calendar or event",
  description:
    "Watch a public calendar (cal-…) or city or community Discover feed (discplace-…) without an account. Both report as calendar. Watching an event (evt-…) needs a connected key and ends with the event. The first look records the baseline for luma::on-change.",
  error: LookUnavailable,
  id: "luma::watch::add",
  onBehalf: "nobody_else",
  input: takesOnly(
    Schema.Struct({
      id: WatchId,
      note: Schema.optionalKey(
        Schema.String.annotate({
          description: "Why it is watched, kept with it.",
        })
      ),
    })
  ),
  output: Schema.Struct({ watch: Watch }),
});

export const removeWatch = defineFunction({
  title: "Stop watching a calendar or event",
  description:
    "Stops watching a calendar, Discover page or event, and hands the watch back with its note: luma::watch::add with its id and note watches it again; leave note out when it is null.",
  error: LookUnavailable,
  id: "luma::watch::remove",
  keeps:
    "The answer has the watch with its note, and luma::watch::add watches it again.",
  onBehalf: "nobody_else",
  input: takesOnly(Schema.Struct({ id: WatchId })),
  output: Schema.Struct({
    removed: Schema.Boolean,
    watch: Schema.NullOr(Watch).annotate({
      description: "The watch that ended; null when there was none.",
    }),
  }),
});

export const listWatches = defineFunction({
  title: "List what is watched",
  description:
    "What luma watches for changes: calendars, Discover pages and events added with luma::watch::add, and which hosted calendars and feeds a look reads.",
  error: LookUnavailable,
  id: "luma::watch::list",
  input: Schema.Struct({}),
  output: Schema.Struct({
    hosted: Schema.Array(Schema.String),
    last_check: Schema.NullOr(Schema.String),
    watches: Schema.Array(Watch),
  }),
  readOnly: true,
});

export const CheckReport = Schema.Struct({
  changes: Schema.Array(
    Schema.Struct({
      event_id: Schema.String,
      kind: ChangeKind,
      source: Schema.String,
    })
  ),
  checked: Schema.Array(Schema.String).annotate({
    description:
      "Each source read, such as calendar:cal-…, calendar:discplace-…, event:evt-…, hosted:work, mine:default.",
  }),
  first_look: Schema.Array(Schema.String).annotate({
    description: "Sources seen for the first time: remembered, nothing raised.",
  }),
  skipped: Schema.Array(
    Schema.Struct({ reason: Schema.String, source: Schema.String })
  ),
});
export type CheckReport = typeof CheckReport.Type;

export const check = defineFunction({
  title: "Check what is watched now",
  description:
    "Looks at everything watched now, instead of waiting for the next scheduled look, raises luma::on-change for what changed, and says what it read and skipped.",
  error: LookUnavailable,
  id: "luma::watch::check",
  onBehalf: "nobody_else",
  input: takesOnly(Schema.Struct({})),
  output: CheckReport,
});
