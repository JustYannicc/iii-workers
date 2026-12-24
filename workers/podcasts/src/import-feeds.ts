// Another podcast app's list, which nearly every one exports as OPML: each feed in it is followed,
// and read when its turn comes.
import { Clock, Effect, Option, Redacted } from "effect";
import { parseOpml } from "feedsmith";
import { implement } from "iii-effect";

import { readAddress } from "./addresses.ts";
import { importFeeds } from "./contracts.ts";
import { FeedRefused } from "./errors.ts";
import { feedLike, insertFeed } from "./feed-store.ts";
import { alikesOf, digestOf, knownMarks, markFor } from "./marks.ts";
import { note, privacy, unread, withAddress } from "./take-up.ts";

/** The addresses in an OPML file, folders within folders included, with the titles beside them. */
const feedsIn = (opml: string) => {
  type Outline = NonNullable<
    NonNullable<ReturnType<typeof parseOpml>["body"]>["outlines"]
  >[number];
  const found: { readonly address: string; readonly title: string }[] = [];
  const left: Outline[] = [...(parseOpml(opml).body?.outlines ?? [])];
  for (let each = left.shift(); each !== undefined; each = left.shift()) {
    left.push(...(each.outlines ?? []));
    if (each.xmlUrl !== undefined) {
      found.push({
        address: each.xmlUrl,
        title: each.title ?? each.text ?? "",
      });
    }
  }
  return found;
};

export const importFeedsLive = implement(importFeeds, ({ opml }) =>
  Effect.gen(function* importHandler() {
    const found = yield* Effect.try({
      catch: () => new FeedRefused({ reason: "not_a_feed" }),
      try: () => feedsIn(opml),
    });
    const feeds = found.flatMap(({ address: text, title }) =>
      Option.match(readAddress(text), {
        onNone: () => [],
        onSome: (address) => [
          { address, isPrivate: privacy(address) !== "public", title },
        ],
      })
    );
    // Read once for the whole list, and the key made only for a list with a private feed in it.
    const privateMark = yield* markFor(feeds.some((each) => each.isPrivate));
    const marks = yield* knownMarks;
    const counts = {
      added: 0,
      already: 0,
      unusable: found.length - feeds.length,
    };
    for (const { address, isPrivate, title } of feeds) {
      const alikes = alikesOf(marks, [address.url]);
      if ((yield* feedLike(isPrivate, undefined, alikes)) !== undefined) {
        counts.already += 1;
        continue;
      }
      const row = unread(
        title === "" ? new URL(address.url).hostname : title,
        address,
        isPrivate,
        isPrivate ? privateMark : digestOf,
        yield* Clock.currentTimeMillis
      );
      yield* withAddress(row, Redacted.make(address), insertFeed(row));
      counts.added += 1;
    }
    yield* note({ import: counts });
    return counts;
  })
);
