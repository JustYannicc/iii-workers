/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What happens on the channels a person follows, as events other workers observe: a channel going
// live, and a channel's past broadcast becoming available once its stream ended. They come from a
// look at the followed channels every `events_poll_minutes` while something observes them
// (events.ts, on changes()), so they arrive within that time. Each is raised at least once, with an
// event_id that is the same every time one thing is raised: a subscriber drops what it had.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { Item } from "watching/backend";

export const Happened = Schema.Struct({
  event_id: Schema.String.annotate({
    description:
      "The same each time this one thing is raised: twitch:<account>:live:<stream id> or twitch:<account>:past-broadcast:<video id>. An event can be raised more than once; drop one whose event_id you already had.",
  }),
  account: Schema.String.annotate({
    description:
      "The account whose followed channels it came from, by its label in Connect: never the person's Twitch login, user id or email.",
  }),
  item: Item,
});
export type Happened = typeof Happened.Type;

export const onLive = defineFunction({
  description:
    "Raised when a channel the person follows goes live: once per broadcast, so a channel going live twice is raised twice. The item's live is true and its kind is stream; its id is the broadcast's.",
  id: "twitch::on-live",
  input: Happened,
  output: Happened,
  private: true,
});

export const onPastBroadcast = defineFunction({
  description:
    "Raised when a past broadcast of a channel the person follows is available: its stream ended and Twitch keeps it as a video. The item's kind is video, dated by when the stream ended.",
  id: "twitch::on-past-broadcast",
  input: Happened,
  output: Happened,
  private: true,
});
