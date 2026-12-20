import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { Item, NextCursor, optional } from "./shapes.ts";

export class FeedRefused extends Schema.TaggedError<FeedRefused>()(
  "FeedRefused",
  {
    reason: Schema.Literals([
      "invalid_feed",
      "missing_feed_id",
      "duplicate_item",
      "stale_cursor",
    ]),
  }
) {
  override get message() {
    return `Cannot read this RSS page (${this.reason}).`;
  }
}

const Resource = Schema.Struct({
  type: Schema.NonEmptyString,
  url: Schema.NonEmptyString,
});

export const parseFeed = defineFunction({
  description:
    "Read a page of episodes from supplied public RSS 2.0 XML. Never pass private feeds or signed links. No network requests. Item ids identify stories across edits. They cannot identify the recording for a clip.",
  error: FeedRefused,
  id: "watching::feeds::parse",
  input: Schema.Struct({
    cursor: optional(Schema.String, "The next_cursor for this same document."),
    feed_key: optional(
      Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9_-]{1,128}$/u)),
      "A stable local name shared by aliases of one feed. Required only without a podcast:guid."
    ),
    limit: optional(
      Schema.Int.check(Schema.isBetween({ maximum: 50, minimum: 1 })),
      "Most episodes to return, 50 by default."
    ),
    xml: Schema.NonEmptyString.check(Schema.isMaxLength(524_288)),
  }),
  output: Schema.Struct({
    episodes: Schema.Array(
      Schema.Struct({
        chapters: Schema.Array(Resource),
        enclosures: Schema.NonEmptyArray(Resource),
        item: Item,
        transcripts: Schema.Array(Resource),
      })
    ),
    feed_id: Schema.String,
    medium: Schema.String,
    next_cursor: NextCursor,
    skipped: Schema.Int.annotate({
      description:
        "Items in the whole document missing a GUID, title or usable enclosure.",
    }),
    title: Schema.String,
  }),
  readOnly: true,
});
