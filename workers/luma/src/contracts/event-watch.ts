import { Schema } from "effect";
import { defineWatch } from "iii-effect-adapters/watch-contract";
import { takesOnly } from "person-approval/line";

import { account, EventId, Instant } from "./shapes.ts";

const snapshot = Schema.Struct({
  account: Schema.String,
  event_id: EventId,
  start_at: Instant,
  end_at: Instant,
  registration_open: Schema.NullOr(Schema.Boolean),
  spots_remaining: Schema.NullOr(Schema.Finite),
  waitlist: Schema.NullOr(Schema.Boolean),
  place_id: Schema.String.annotate({
    description:
      "Another value means another place; it says nothing of the place itself.",
  }),
  state: Schema.Literals(["upcoming", "ended", "canceled"]),
});
export type EventState = typeof snapshot.Type;

const thing = Schema.Struct({ account, event_id: EventId });
export type WatchedEvent = typeof thing.Type;

export const eventWatch = defineWatch({
  called: "a Luma event with a connected Luma Plus calendar key",
  doneWhen: "ended or canceled",
  kinds:
    "registration_opened, registration_closed, spot_freed, rescheduled, place_changed, and at the end ended or canceled",
  prefix: "luma::events",
  readWith: "Luma's MCP server",
  snapshot,
  takesOnly,
  thing,
});

export const {
  onEvent: eventNews,
  unwatch: unwatchEvent,
  watch: watchEvent,
  watchLook: lookAtEvents,
  watchStatus: eventWatchStatus,
} = eventWatch;
