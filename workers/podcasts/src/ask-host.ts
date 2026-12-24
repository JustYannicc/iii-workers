// Asking a feed's host: from the address kept for the feed, for what changed since it was last
// asked, and its answer read as a feed.
import { Data, Effect, Option, Redacted } from "effect";

import { holdsKey, keptAddress, siteOf } from "./addresses.ts";
import { FeedRefused } from "./errors.ts";
import type { FeedRow } from "./feed-store.ts";
import { Fetcher } from "./fetch-feed.ts";
import type { Address, Validators } from "./fetch-feed.ts";
import { keysOf } from "./keys.ts";
import { readFeed } from "./read-feed.ts";
import { settings } from "./settings.ts";

export const addressOf = (row: FeedRow) =>
  row.secret === null
    ? Effect.succeed(Redacted.make<Address>({ url: row.address ?? "" }))
    : keptAddress(row.secret);

/** A feed asked for as a public one was sent on to an address that plainly holds a key. */
export class HoldsKey extends Data.TaggedError("HoldsKey")<{
  readonly asked: readonly string[];
}> {}

/** What a host sent, read: the feed, or that it has not changed. */
export const askHost = (
  address: Redacted.Redacted<Address>,
  isPrivate: boolean,
  validators?: Validators
) =>
  Effect.gen(function* asking() {
    const fetcher = yield* Fetcher;
    const { largest_feed_megabytes, timeout_seconds } = yield* settings.get;
    const fetched = yield* fetcher.fetch(
      address,
      { mostBytes: largest_feed_megabytes * 1e6, seconds: timeout_seconds },
      validators
    );
    if (fetched.kind === "unchanged") {
      return Option.none();
    }
    const { asked } = fetched;
    if (!isPrivate && asked.some((url) => holdsKey(new URL(url)))) {
      return yield* new HoldsKey({ asked });
    }
    const host = siteOf(fetched.at);
    const feed = yield* Effect.try({
      // The parser's words can quote the feed, so only the fact is kept.
      catch: () => new FeedRefused({ host, reason: "not_a_feed" }),
      try: () =>
        readFeed(
          fetched.text,
          fetched.at,
          // A redirect may lead to an address with a key of its own.
          isPrivate
            ? keysOf([
                Redacted.value(address),
                ...asked.map((url) => ({ url })),
              ])
            : undefined
        ),
    });
    // A host that sends an empty feed for a while must not empty what is kept.
    return feed.episodes.length === 0
      ? yield* new FeedRefused({ host, reason: "nothing_to_play" })
      : Option.some({ ...fetched, feed });
  });

/** What a host sent for an address not kept yet, and whether its feed is private after all. */
export const askFirst = (
  address: Redacted.Redacted<Address>,
  isPrivate: boolean
) =>
  askHost(address, isPrivate).pipe(
    Effect.map((answer) => ({ answer, isPrivate })),
    Effect.catchTag("HoldsKey", () =>
      askHost(address, true).pipe(
        Effect.map((answer) => ({ answer, isPrivate: true })),
        // Said of a public feed alone.
        Effect.catchTag("HoldsKey", Effect.die)
      )
    )
  );

/** A date a host sent, in the one form it is sent back in: the text itself could be anything. */
const dateOf = (value: string | undefined) => {
  const at = new Date(value ?? "");
  return Number.isNaN(at.getTime()) ? null : at.toUTCString();
};

/** What a host's answer may be asked for again with. A private feed's ETag could hold its key. */
export const kept = (
  isPrivate: boolean,
  { etag, lastModified }: Validators
) => ({
  etag: isPrivate ? null : (etag ?? null),
  last_modified: dateOf(lastModified),
});
