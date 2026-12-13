/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What happens on the channels a person subscribes to, as events other workers observe: a new
// upload, and a channel going live. They come from a look at the subscribed channels every
// `check_every_minutes` while something observes them (watch.ts, on changes()), so they arrive
// within that time; a stream that starts and ends between two looks is seen as an upload, not as
// live. Each is raised at least once, with an event_id that is the same every time one thing is
// raised: a subscriber drops what it had.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { Item } from "watching/backend";

export const Happened = Schema.Struct({
  event_id: Schema.String.annotate({
    description:
      "The same each time this one thing is raised: youtube:<account>:upload:<video id> or youtube:<account>:live:<video id>. An event can be raised more than once; drop one whose event_id you already had.",
  }),
  account: Schema.String.annotate({
    description:
      "The account whose subscriptions it came from, by its label in Connect: never the person's Google name, email or id.",
  }),
  item: Item,
});
export type Happened = typeof Happened.Type;

export const onUpload = defineFunction({
  description:
    "Raised when a channel the person subscribes to puts out a new video. Observe it to act on new uploads, such as reading them with media::transcript.",
  id: "youtube::on-upload",
  input: Happened,
  output: Happened,
  private: true,
});

export const onLive = defineFunction({
  description:
    "Raised when a channel the person subscribes to goes live; the item's live is true and its kind is stream.",
  id: "youtube::on-live",
  input: Happened,
  output: Happened,
  private: true,
});
