/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The event for a page or a list: these issues changed, read them again. Ids and places only.
import { Schema } from "effect";
import { defineFunction, observerAsks } from "iii-effect/contract";
import { changeArgs, ItemsChanged, wants } from "item-pages/change";
import { optional } from "item-pages/format";

/** What a page may ask for; an id is one of jira::items::list. */
export const ChangeArgs = changeArgs(
  /^issue:[^/#\s]+\/[A-Za-z][A-Za-z0-9_]*#[A-Za-z][A-Za-z0-9_]*-[1-9][0-9]{0,9}$/u
);
export type ChangeArgs = typeof ChangeArgs.Type;

/** A change on its way to the event, as the request or the watch named it. */
const News = Schema.Struct({
  account: Schema.optionalKey(Schema.String),
  by: ItemsChanged.fields.by,
  host: Schema.String,
  issues: Schema.Array(Schema.String).annotate({
    description: "Their keys or their numbers.",
  }),
  project: optional(Schema.String, "The key of the project of a new issue."),
});
export type News = typeof News.Type;

export const lookForItemChanges = defineFunction({
  description:
    "Tells the observers of jira::items::on-change what changed: the news it is given, or without any what a look at Jira finds. Runs by itself while something observes that event.",
  id: "jira::items::look",
  input: Schema.Struct({ news: Schema.optionalKey(News) }),
  internal: true,
  output: Schema.Struct({
    told: Schema.Int.annotate({ description: "How many issues." }),
  }),
  // The worker alone: whoever could call it could tell every page of changes there were not.
  private: true,
});

export const itemsChanged = defineFunction({
  args: observerAsks(ChangeArgs, ItemsChanged, wants),
  description:
    "Called by jira when issues changed or may have: read them again with `jira::items::read`, or the list they are in. At once after a change through this worker (by: worker), and when the worker sees one on Jira (by: service), for which it looks while something observes this: at each issue in ids as soon as jira::items::read would say to ask again, and at places, or what concerns the accounts, every two minutes. Also once when Jira stops answering for what a page has, and once when it answers again. So a page needs no timer, and never fresh to read what it is told of. Several can come one after another, and one can come twice: wait a moment, then read once. For a page or a list. To follow one issue until it is done, watch it with `jira::issues::watch` instead. Only jira calls it.",
  id: "jira::items::on-change",
  input: ItemsChanged,
  output: ItemsChanged,
  private: true,
});
