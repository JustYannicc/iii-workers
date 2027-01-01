/* oxlint-disable max-classes-per-file, no-redeclare -- the failures every service shares; a schema and its type share a name. */
// The shapes every watching service speaks: a thing to watch, a list, a subscription, progress
// and a play. A service fills what it knows and leaves the rest out; nothing here is one
// service's field name.
import * as Schema from "effect/Schema";

export const optional = <S extends Schema.Top>(
  schema: S,
  description: string
) => Schema.optionalKey(schema.annotate({ description }));

/** A service's id: the name of the worker that serves it, such as plex. */
export const ServiceId = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9-]*$/u)
).annotate({
  description:
    "The service, named as the worker that serves it is, such as plex; watching::services::list names those on the engine.",
});

/** A time, as ISO 8601 with its offset, such as 2026-12-11T20:15:00Z. */
export const Instant = Schema.String.check(
  Schema.makeFilter(
    (value: string) =>
      (/(?:Z|[+-]\d{2}:\d{2})$/u.test(value) &&
        !Number.isNaN(Date.parse(value))) ||
      "an ISO 8601 time, such as 2026-12-11T20:15:00Z"
  )
).annotate({ description: "An ISO 8601 time, such as 2026-12-11T20:15:00Z." });

export const Seconds = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
export const Fraction = Schema.Finite.check(
  Schema.isBetween({ maximum: 1, minimum: 0 })
);

/** An id as the service writes it. Never parsed here, only passed back. */
export const ItemId = Schema.NonEmptyString.annotate({
  description: "The item's id as its service gives it; pass it back as it is.",
});

export const ItemKind = Schema.Literals([
  "movie",
  "episode",
  "show",
  "season",
  "video",
  "stream",
  "clip",
  "audiobook",
  "article",
  "post",
  "other",
]);
export type ItemKind = typeof ItemKind.Type;

/** A thing to watch, with where it plays and a link that opens it. */
export const Item = Schema.Struct({
  account: optional(
    Schema.String,
    "The connected account it was read through, the default's name included. An id is unique only within its service and account: service, account and id together say which thing it is."
  ),
  channel: optional(
    Schema.Struct({
      id: Schema.optionalKey(Schema.String),
      name: Schema.String,
    }),
    "Who made or carries it: a channel, a streamer, a creator, a library."
  ),
  duration_seconds: optional(Seconds, "How long it runs, when known."),
  external_ids: optional(
    Schema.Record(Schema.String, Schema.String),
    "Ids in shared catalogues, such as imdb, tmdb or tvdb, to tell the same film apart across services."
  ),
  id: ItemId,
  kind: ItemKind,
  live: optional(Schema.Boolean, "True while a stream is live."),
  plays_in: Schema.String.annotate({
    description:
      "Where it plays, in words a person reads, such as Plex on the home server or a service's app.",
  }),
  published_at: optional(Instant, "When it came out or was added."),
  released_at: optional(
    Instant,
    "When it came out, or will, where its service tells that from when it was added; a day is its midnight in UTC."
  ),
  service: ServiceId,
  show: optional(
    Schema.Struct({
      episode: Schema.optionalKey(Schema.Int),
      season: Schema.optionalKey(Schema.Int),
      title: Schema.String,
    }),
    "The show, season and episode, for an episode."
  ),
  thumbnail: optional(Schema.String, "A picture of it, as an address."),
  title: Schema.String,
  url: Schema.String.annotate({
    description: "A link that opens it in the service's own app or site.",
  }),
});
export type Item = typeof Item.Type;

export const ListKind = Schema.Literals([
  "watch_later",
  "watchlist",
  "playlist",
  "continue",
  "liked",
  "other",
]);

/** A list the person keeps, or the service keeps for them. */
export const List = Schema.Struct({
  account: optional(
    Schema.String,
    "The connected account it was read through, the default's name included. An id is unique only within its service and account: service, account and id together say which thing it is."
  ),
  count: optional(
    Schema.Int,
    "How many items it holds, when the service says."
  ),
  editable: Schema.Boolean.annotate({
    description: "Whether items can be added and removed through this layer.",
  }),
  id: Schema.NonEmptyString.annotate({
    description: "The list's id; pass it back as list.",
  }),
  kind: ListKind,
  name: Schema.String,
  service: ServiceId,
  url: optional(Schema.String, "A link that opens the list."),
});
export type List = typeof List.Type;

export const Entry = Schema.Struct({
  added_at: optional(Instant, "When it was put on the list."),
  item: Item,
});
export type Entry = typeof Entry.Type;

export const SubscriptionKind = Schema.Literals([
  "channel",
  "show",
  "creator",
  "membership",
  "other",
]);

/** Something the person follows, subscribes to, or pays for. */
export const Subscription = Schema.Struct({
  account: optional(
    Schema.String,
    "The connected account it was read through, the default's name included. An id is unique only within its service and account: service, account and id together say which thing it is."
  ),
  id: Schema.NonEmptyString,
  kind: SubscriptionKind,
  live: optional(Schema.Boolean, "True while it streams live."),
  name: Schema.String,
  paid: optional(Schema.Boolean, "True for a paid subscription or membership."),
  service: ServiceId,
  since: optional(Instant, "When the person subscribed."),
  thumbnail: optional(Schema.String, "Its picture, as an address."),
  tier: optional(Schema.String, "The paid tier's name."),
  url: Schema.String,
});
export type Subscription = typeof Subscription.Type;

/** How far the person got in one item, as the service keeps it. */
export const Progress = Schema.Struct({
  account: optional(
    Schema.String,
    "The connected account it was read through. With service and item_id, which thing it is."
  ),
  duration_seconds: optional(Seconds, "How long it runs."),
  finished: Schema.Boolean,
  item_id: ItemId,
  position_seconds: Seconds,
  service: ServiceId,
  updated_at: optional(Instant, "When the service last moved it."),
});
export type Progress = typeof Progress.Type;

/** How a play began: what whoever reports it knows, not what it means. */
export const Began = Schema.Literals([
  "picked",
  "resumed",
  "autoplay",
  "automation",
]).annotate({
  description:
    "How it began: picked by the person, resumed where they were, autoplay after something else, or started by an automation. Absent when nobody knows.",
});
export type Began = typeof Began.Type;

/** Whether the person meant to: a guess until they say so. */
export const Intent = Schema.Literals(["deliberate", "incidental"]).annotate({
  description:
    "Whether the person meant to watch, hear or read it, or it only ran along. Absent when nobody knows.",
});
export type Intent = typeof Intent.Type;

/** One play as a service reports it, before it is kept. */
export const Play = Schema.Struct({
  at: Instant.annotate({
    description: "When the play was last seen moving, or ended.",
  }),
  began: Schema.optionalKey(Began),
  device: optional(Schema.String, "What it played on, in the service's words."),
  finished: optional(
    Schema.Boolean,
    "True when the service says it was watched to the end."
  ),
  intent: Schema.optionalKey(Intent),
  item: Item,
  key: optional(
    Schema.NonEmptyString.check(Schema.isPattern(/^[^|]+$/u)),
    "The service's own id for this play, such as a session or history entry. The same key updates one play instead of adding another."
  ),
  position_seconds: optional(Seconds, "Where the play stands."),
  started_at: optional(Instant, "When the play began."),
  viewer: optional(
    Schema.NonEmptyString,
    "Who watched, unique to the person: set it wherever plays of more than one person can reach this engine through the service, such as a Plex server's users (server id and user id). Plays of different viewers are never merged; plays without one are taken as the engine owner's."
  ),
});
export type Play = typeof Play.Type;

/** A cursor to pass back for the next page; null on the last. */
export const NextCursor = Schema.NullOr(Schema.String).annotate({
  description: "Pass back as cursor for the next page; null on the last page.",
});

/** Text with something in it besides spaces. */
const Written = Schema.String.check(Schema.isPattern(/\S/u));

/** A sentence as written, trimmed, ending in a period when it ends in no stop of its own. */
const asSentence = (text: string) => {
  const trimmed = text.trim();
  return /[.!?]$/u.test(trimmed) ? trimmed : `${trimmed}.`;
};

/** Something a person can do in the service that the backend does not do, why, and the route it needs. */
export class NotOffered extends Schema.TaggedError<NotOffered>()("NotOffered", {
  capability: Written.annotate({
    description:
      "What the person can do, written lower-case as it reads mid-sentence: `resume positions`.",
  }),
  reason: Written.annotate({ description: "Why the backend does not do it." }),
  route: Written.annotate({
    description: "The route that would do it, as it reads after `It needs`.",
  }),
  service: ServiceId,
}) {
  override get message() {
    const route = this.route.trim().replace(/[.\s]+$/u, "");
    return `The ${this.service} backend does not offer ${this.capability.trim()}: ${asSentence(this.reason)} It needs ${route}.`;
  }
}

/** Something no route will do, because the service itself does not, and where a person does it if anywhere. */
export class NotPossible extends Schema.TaggedError<NotPossible>()(
  "NotPossible",
  {
    capability: Schema.String,
    reason: Schema.String,
    service: ServiceId,
  }
) {
  override get message() {
    return `${this.service}: ${this.capability} is not possible: ${this.reason}`;
  }
}

/** The codes the layer itself knows; a service may send others of its own. */
export const KNOWN_CODES = [
  "sign_in_required",
  "account_not_found",
  "refused",
  "unavailable",
  "unexpected",
  "not_found",
] as const;

/**
 * Why a service failed, in snake_case: one of KNOWN_CODES, or a code of the service's own (such
 * as quota_exceeded), which callers that do not know it treat as `unexpected`.
 */
export const ProblemCode = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9_]*$/u)
).annotate({
  description: `Why it failed: ${KNOWN_CODES.join(", ")}, or a code of the service's own.`,
});
export type ProblemCode = typeof ProblemCode.Type;

/** A service failing for a reason of its own; `sign_in_url` when only the person can fix it. */
export class ServiceFailed extends Schema.TaggedError<ServiceFailed>()(
  "ServiceFailed",
  {
    code: ProblemCode,
    reason: Schema.String,
    service: ServiceId,
    sign_in_url: Schema.optionalKey(Schema.String),
  }
) {
  override get message() {
    const link =
      this.sign_in_url === undefined || this.reason.includes(this.sign_in_url)
        ? ""
        : ` Sign in at ${this.sign_in_url}`;
    return `${this.service} (${this.code}): ${this.reason}${link}`;
  }
}

/** What any service may fail with behind the layer. */
export const ProviderFailure = Schema.Union([
  NotOffered,
  NotPossible,
  ServiceFailed,
]);
export type ProviderFailure = typeof ProviderFailure.Type;

/** One service that could not answer a call made to several, and why. */
export const Problem = Schema.Struct({
  account: Schema.optionalKey(Schema.String),
  code: ProblemCode.annotate({
    description:
      "A service's code, or the layer's own: not_offered, not_possible, timed_out, backend_outdated (the service's worker speaks an older contract: update it), layer_outdated (it speaks a newer one: update watching), cut_short (more remain: pass its next_cursors entry back as cursors), skipped (the service left out sources it would not show, or plays it says too little of), several_viewers (somebody finished a thing there, and nobody said whether that was the person: my_viewers in the settings), not_certain (it found something by no id that says exactly this thing).",
  }),
  message: Schema.String,
  service: ServiceId,
  sign_in_url: Schema.optionalKey(Schema.String),
});
export type Problem = typeof Problem.Type;
