// Another podcast app's list, which nearly every one exports as OPML: each feed in it is followed,
// and read when its turn comes.
import { randomUUID } from "node:crypto";

import { Clock, Effect, Option, Redacted } from "effect";
import { parseOpml } from "feedsmith";
import { implement } from "iii-effect";

import { readAddress } from "./addresses.ts";
import { importFeeds } from "./contracts.ts";
import { FeedRefused } from "./errors.ts";
import { feedAt, insertFeed } from "./feed-store.ts";
import { said } from "./feeds-change.ts";
import { keysOf } from "./keys.ts";
import { alikesOf, digestOf, knownMarks, markFor } from "./marks.ts";
import { isPrivateFeed, note, unread, withAddress } from "./take-up.ts";
import { plain, titled } from "./text.ts";

/** The addresses in an OPML file, folders within folders included, with the titles beside them. */
const feedsIn = (opml: string) => {
  type Outline = NonNullable<
    NonNullable<ReturnType<typeof parseOpml>["body"]>["outlines"]
  >[number];
  const found: { readonly address: string; readonly title: string }[] = [];
  const left: Outline[] = [...(parseOpml(opml).body?.outlines ?? [])];
  // The list grows as it is walked, one entry at a time: a file can hold a hundred thousand.
  for (const each of left) {
    for (const inside of each.outlines ?? []) {
      left.push(inside);
    }
    if (each.xmlUrl !== undefined) {
      found.push({
        address: each.xmlUrl,
        title: each.title ?? each.text ?? "",
      });
    }
  }
  return found;
};

export const importFeedsLive = implement(
  importFeeds,
  ({ opml, public: open }) =>
    Effect.gen(function* importHandler() {
      const found = yield* Effect.try({
        catch: () => new FeedRefused({ reason: "not_a_feed" }),
        try: () => feedsIn(opml),
      });
      const feeds = found.flatMap(({ address: text, title }) =>
        Option.match(readAddress(text), {
          onNone: () => [],
          onSome: (address) => [
            {
              address,
              isPrivate: isPrivateFeed(address, open),
              title,
            },
          ],
        })
      );
      // Read once for the whole list, and the key made only for a list with a private feed in it.
      const privateMark = yield* markFor(feeds.some((each) => each.isPrivate));
      const marks = yield* knownMarks;
      const counts = {
        added: 0,
        already: 0,
        stopped: 0,
        unusable: found.length - feeds.length,
      };
      for (const { address, isPrivate, title } of feeds) {
        const alikes = alikesOf(marks, [address.url]);
        const kept = yield* feedAt(alikes);
        if (kept !== undefined) {
          counts[kept.followed === 1 ? "already" : "stopped"] += 1;
          continue;
        }
        const shown = plain(
          title,
          200,
          isPrivate ? keysOf([address]) : undefined
        );
        const row = unread(
          randomUUID(),
          // Some apps write the address where the title belongs.
          titled(shown, address.url),
          address,
          isPrivate,
          isPrivate ? privateMark : digestOf,
          yield* Clock.currentTimeMillis
        );
        yield* withAddress(row, Redacted.make(address), insertFeed(row));
        counts.added += 1;
      }
      if (counts.added > 0) {
        yield* said("imported");
      }
      yield* note({ import: counts });
      return counts;
    })
);
