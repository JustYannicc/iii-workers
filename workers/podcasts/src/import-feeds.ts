// Another podcast app's list, which nearly every one exports as OPML: each feed in it is followed,
// and read when its turn comes.
import { Clock, Effect, Option, Redacted } from "effect";
import { parseOpml } from "feedsmith";
import { implement } from "iii-effect";

import { readAddress } from "./addresses.ts";
import { importFeeds } from "./contracts.ts";
import { FeedRefused } from "./errors.ts";
import { feedLike, insertFeed } from "./feed-store.ts";
import { alikeOf } from "./read.ts";
import { feedIdFor, note, privacy, unread, withAddress } from "./take-up.ts";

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
    const counts = { added: 0, already: 0, unusable: 0 };
    for (const each of found) {
      const address = Option.getOrUndefined(readAddress(each.address));
      if (address === undefined) {
        counts.unusable += 1;
        continue;
      }
      const isPrivate = privacy(address) !== "public";
      const alike = alikeOf(address.url);
      if ((yield* feedLike(isPrivate, undefined, [alike])) !== undefined) {
        counts.already += 1;
        continue;
      }
      const id = yield* feedIdFor(isPrivate, alike);
      const row = unread(
        id,
        each.title === "" ? new URL(address.url).hostname : each.title,
        address,
        isPrivate,
        yield* Clock.currentTimeMillis
      );
      yield* withAddress(row, Redacted.make(address), insertFeed(row));
      counts.added += 1;
    }
    yield* note({ import: counts });
    return counts;
  })
);
