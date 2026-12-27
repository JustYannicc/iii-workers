/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The event for a page or a list: these items changed, read them again. Ids and places only.
import { Schema } from "effect";
import { defineFunction, observerAsks } from "iii-effect/contract";
import { ChangeArgs, ItemsChanged, wants } from "item-pages/change";
import { Kind } from "item-pages/format";

export { ChangeArgs, ItemsChanged, wants } from "item-pages/change";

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
