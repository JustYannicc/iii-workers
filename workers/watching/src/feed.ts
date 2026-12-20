import { createHash } from "node:crypto";

import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { FeedRefused, parseFeed } from "./contracts.ts";
import { readRss } from "./rss.ts";

const digest = (...parts: string[]) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex");

const pageOffset = (snapshot: string, cursor: string | undefined) => {
  if (cursor === undefined) {
    return Effect.succeed(0);
  }
  const offset = Number(cursor.slice(snapshot.length + 1));
  return Number.isSafeInteger(offset) &&
    offset > 0 &&
    cursor === `${snapshot}:${offset}`
    ? Effect.succeed(offset)
    : Effect.fail(new FeedRefused({ reason: "stale_cursor" }));
};

export const parseFeedLive = implement(
  parseFeed,
  ({ xml, feed_key, cursor, limit = 50 }) =>
    Effect.gen(function* parse() {
      const log = yield* EvlogLogger;
      const feed = yield* Effect.try({
        catch: () => new FeedRefused({ reason: "invalid_feed" }),
        try: () => readRss(xml),
      });
      if (!feed.guid && feed_key === undefined) {
        return yield* new FeedRefused({ reason: "missing_feed_id" });
      }
      const feed_id = feed.guid ? `podcast:${feed.guid}` : `local:${feed_key}`;
      const snapshot = digest(feed_id, xml);
      const offset = yield* pageOffset(snapshot, cursor);
      const seen = new Set<string>();
      const episodes = [];
      let eligible = 0;
      for (const {
        guid,
        title,
        enclosures,
        chapters,
        transcripts,
      } of feed.items) {
        const [first, ...others] = enclosures;
        if (guid && seen.has(guid)) {
          return yield* new FeedRefused({ reason: "duplicate_item" });
        }
        if (guid) {
          seen.add(guid);
        }
        if (!guid || !title || !first) {
          continue;
        }
        eligible += 1;
        if (eligible > offset && episodes.length < limit) {
          episodes.push({
            chapters,
            enclosures: [first, ...others] as const,
            item: {
              id: digest(feed_id, guid),
              kind: "episode" as const,
              plays_in: "RSS",
              service: "rss",
              show: { title: feed.title },
              title,
              url: first.url,
            },
            transcripts,
          });
        }
      }
      if (cursor !== undefined && offset >= eligible) {
        return yield* new FeedRefused({ reason: "stale_cursor" });
      }
      const next = offset + episodes.length;
      const skipped = feed.items.length - eligible;
      log.set({ watching: { episodes: episodes.length, skipped } });
      return {
        episodes,
        feed_id,
        medium: feed.medium,
        next_cursor: next < eligible ? `${snapshot}:${next}` : null,
        skipped,
        title: feed.title,
      };
    })
);
