/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The worker's own functions and events that its page never calls: agents and automations do. Kept
// apart from own.contracts.ts, which the page carries whole.
import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";

import { NoSuchEpisode } from "./episode-errors.ts";
import { Episode } from "./episode-shapes.ts";
import { StoreUnavailable } from "./errors.ts";
import { Kept } from "./own.contracts.ts";
import { EpisodeId, Feed, FeedId, optional, Time } from "./shapes.ts";

export const getFeed = defineFunction({
  title: "Show a podcast",
  description: "One podcast feed.",
  error: Kept,
  id: "podcasts::feeds::get",
  input: Schema.Struct({ id: FeedId }),
  output: Feed,
  readOnly: true,
});

export const getEpisode = defineFunction({
  title: "Show an episode",
  description:
    "One podcast episode: what it is about, its recording and other forms of it, its chapters file and transcripts.",
  error: Schema.Union([NoSuchEpisode, StoreUnavailable]),
  id: "podcasts::episodes::get",
  input: Schema.Struct({ id: EpisodeId }),
  output: Episode,
  readOnly: true,
});

export const NewEpisode = Schema.Struct({
  episode_id: EpisodeId,
  event_id: Schema.String.annotate({
    description: "The same each time this episode is reported.",
  }),
  feed_id: FeedId,
  published_at: Schema.optionalKey(Time),
  show: optional(Schema.String, "The show's title, for a public feed."),
  title: optional(Schema.String, "The episode's title, for a public feed."),
});
export type NewEpisode = typeof NewEpisode.Type;

export const onEpisode = defineFunction({
  description:
    "Raised once for each new episode of a followed podcast feed, at least once while observed; dedupe on event_id. A private feed's episode carries only ids. Observe it; never call it. Read it with podcasts::episodes::get { id: episode_id }.",
  id: "podcasts::on-episode",
  input: NewEpisode,
  output: NewEpisode,
  private: true,
});
