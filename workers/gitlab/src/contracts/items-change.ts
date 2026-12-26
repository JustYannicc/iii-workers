/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The event for a page or a list: these items changed, read them again. Ids and places only.
import { Schema } from "effect";
import { defineFunction, observerAsks } from "iii-effect/contract";

import { Kind } from "./items-format.ts";
import { optional } from "./shapes.ts";

const Place = Schema.Struct({
  host: Schema.String,
  scope: Schema.String.annotate({ description: "The project's full path." }),
});

export const ItemsChanged = Schema.Struct({
  at: Schema.String.annotate({
    description: "When it was known (RFC 3339, UTC).",
  }),
  by: Schema.Literals(["worker", "service"]).annotate({
    description:
      "worker: a change made through this worker, or one it asked for of which GitLab did not say whether it was made. service: one seen on GitLab.",
  }),
  event_id: Schema.String.annotate({
    description: "The same when it is delivered again.",
  }),
  items: Schema.Array(Schema.String).annotate({
    description:
      "The id of each, as gitlab::items::list gives it. Empty when it is not known which of a project.",
  }),
  places: Schema.Array(Place).annotate({
    description: "Where they are. Empty when that is not known.",
  }),
});
export type ItemsChanged = typeof ItemsChanged.Type;

export const ChangeArgs = Schema.Struct({
  kinds: optional(Schema.Array(Kind), "Only merge requests, or only issues."),
  places: optional(
    Schema.Array(Place),
    "Only these projects. With more than 20 observed in all, each is looked at less often. Without them what concerns the connected accounts."
  ),
});
export type ChangeArgs = typeof ChangeArgs.Type;

const isSame = (a: typeof Place.Type, b: typeof Place.Type) =>
  a.host.toLowerCase() === b.host.toLowerCase() &&
  a.scope.toLowerCase() === b.scope.toLowerCase();

/** One that does not say where or what it is about may be about anything. */
export const wants = (
  { kinds, places }: ChangeArgs,
  event: Pick<ItemsChanged, "items" | "places">
) =>
  (places === undefined ||
    event.places.length === 0 ||
    event.places.some((there) => places.some((one) => isSame(one, there)))) &&
  (kinds === undefined ||
    event.items.length === 0 ||
    event.items.some((id) => kinds.some((kind) => id.startsWith(`${kind}:`))));

/** A change on its way to the event, as the request or the watch named it. */
const News = Schema.Struct({
  account: Schema.optionalKey(Schema.String),
  by: ItemsChanged.fields.by,
  iid: Schema.optionalKey(Schema.Int),
  kind: Schema.optionalKey(Kind),
  project: Schema.String.annotate({ description: "Its path or its number." }),
});
export type News = typeof News.Type;

export const lookForChanges = defineFunction({
  description:
    "Tells the observers of gitlab::items::on-change what changed: the news it is given, or without any what a look at GitLab finds. Runs by itself while something observes that event.",
  id: "gitlab::items::look",
  input: Schema.Struct({ news: Schema.optionalKey(News) }),
  internal: true,
  output: Schema.Struct({
    told: Schema.Int.annotate({ description: "How many items." }),
  }),
  // The worker alone: whoever could call it could tell every page of changes there were not.
  private: true,
});

export const itemsChanged = defineFunction({
  args: observerAsks(ChangeArgs, ItemsChanged, wants),
  description:
    "Called by gitlab when merge requests or issues changed or may have: read them again with `gitlab::items::read`, or the list they are in. At once after a change through this worker (by: worker), and when the worker sees one on GitLab (by: service), for which it looks every two minutes while something observes this. Several can come one after another, and one can come twice: wait a moment, then read once. For a page or a list. To follow one thing until it is done, watch it with `gitlab::mr::watch` or `gitlab::issue::watch` instead. Only gitlab calls it.",
  id: "gitlab::items::on-change",
  input: ItemsChanged,
  output: ItemsChanged,
  private: true,
});
