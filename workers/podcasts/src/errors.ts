/* oxlint-disable max-classes-per-file, no-redeclare -- the worker's failures, a few lines each, imported from one place; a schema and its type share a name. */
// Why a feed could not be followed or read. A message names the feed's host and never its address:
// a private feed's address holds the person's key.
import * as Schema from "effect/Schema";

export const FeedProblem = Schema.Literals([
  "address_unusable",
  "blocked_address",
  "not_found",
  "gone",
  "sign_in_refused",
  "refused",
  "busy",
  "unreachable",
  "timeout",
  "too_large",
  "not_a_feed",
  "nothing_to_play",
  "address_missing",
  "secrets_unavailable",
  "not_kept",
  "same_show",
  "same_address",
]);
export type FeedProblem = typeof FeedProblem.Type;

const WORDS = {
  address_missing:
    "its private address is not kept any more; give the feed its address again",
  address_unusable: "that is not a web address a feed can be read from",
  blocked_address: "it is on this host or a private network",
  busy: "the host asked to be left alone for a while",
  gone: "the host says the feed is gone for good",
  not_a_feed: "what the host sent is not a podcast feed",
  not_kept: "what it sent could not be kept just now",
  not_found: "there is no feed at that address",
  nothing_to_play: "the feed has no episode with audio or video",
  refused: "the host refused the request",
  same_address:
    "its address leads to a feed that is followed already, so it is read once",
  same_show: "the same show is followed already under another address",
  secrets_unavailable: "its private address could not be read or kept just now",
  sign_in_refused: "the host did not accept the address's key or password",
  timeout: "the host did not answer in time",
  too_large: "the feed is larger than the largest_feed_megabytes setting",
  unreachable: "the host could not be reached",
} satisfies Record<FeedProblem, string>;

/** What a problem means, in words for the person. */
export const wordsOf = (problem: FeedProblem) => WORDS[problem];

/** The feed could not be read, or its address could not be kept. Nothing was changed. */
export class FeedRefused extends Schema.TaggedError<FeedRefused>()(
  "FeedRefused",
  {
    host: Schema.optionalKey(Schema.String),
    reason: FeedProblem,
    /** How long the host asked to wait, when it said. */
    retry_after_seconds: Schema.optionalKey(Schema.Int),
  }
) {
  override get message() {
    return `${this.host ?? "The feed"}: ${WORDS[this.reason]}.`;
  }
}

/** The address is, or may be, one a person was given for themselves; an agent does not pass it on. */
export class PrivateAddress extends Schema.TaggedError<PrivateAddress>()(
  "PrivateAddress",
  {
    host: Schema.String,
    /** Given when the address holds no key anybody can see, and nobody said it is public. */
    reason: Schema.optionalKey(Schema.Literal("not_said_public")),
  }
) {
  override get message() {
    if (this.reason === "not_said_public") {
      return `Nobody said that the address on ${this.host} is public, so it was not followed. If anybody can have it, as one podcasts::search found, repeat with public: true. If not, the person adds it on the Podcasts page of iii's console.`;
    }
    return `This address on ${this.host} looks private: it carries a key. The person adds it on the Podcasts page of iii's console, or keeps it in iii's secrets for the podcasts worker and it is followed by that name (secret).`;
  }
}

/** The show is already followed: from the same address, or, by all the feed says, from another. */
export class AlreadyFollowed extends Schema.TaggedError<AlreadyFollowed>()(
  "AlreadyFollowed",
  {
    feed_id: Schema.String,
    /** False when only what the feed says makes it the same show, which any feed can copy. */
    same_address: Schema.Boolean,
    title: Schema.String,
  }
) {
  override get message() {
    return this.same_address
      ? `${this.title} is already followed.`
      : `This looks like ${this.title}, which is already followed from another address. If it is another show, or should be followed too, follow it with anyway: true.`;
  }
}

/** The id and the title given are not of one feed, so what a person approved is not what would go. */
export class NotThatFeed extends Schema.TaggedError<NotThatFeed>()(
  "NotThatFeed",
  { id: Schema.String, private: Schema.Boolean, title: Schema.String }
) {
  override get message() {
    return `The feed ${this.id} is ${this.private ? "a private" : "a public"} one called ${JSON.stringify(this.title)}, not what was given, so nothing was deleted. Ask the person about that one.`;
  }
}

export class NoSuchFeed extends Schema.TaggedError<NoSuchFeed>()("NoSuchFeed", {
  id: Schema.String,
}) {
  override get message() {
    return `No feed is kept under ${this.id}; podcasts::feeds::list has those there are.`;
  }
}

/** The engine's database could not be read or written; what it said is not passed on. */
export class StoreUnavailable extends Schema.TaggedError<StoreUnavailable>()(
  "StoreUnavailable",
  { kind: Schema.String }
) {
  override get message() {
    return `The podcasts could not be read or written: the database failed (${this.kind}).`;
  }
}

/** The public directory did not answer, or was not asked. */
export class DirectoryUnavailable extends Schema.TaggedError<DirectoryUnavailable>()(
  "DirectoryUnavailable",
  { reason: Schema.Literals(["busy", "no_answer", "not_a_name"]) }
) {
  override get message() {
    if (this.reason === "not_a_name") {
      return "That looks like an address, which can be a listener's key, so it was not sent to Apple. Search by the podcast's name; if this is one, put a space after its dot or colon.";
    }
    return this.reason === "busy"
      ? "Apple's podcast directory asked to be left alone for a minute."
      : "Apple's podcast directory did not answer.";
  }
}
