import { Effect, Schema } from "effect";
import { ServiceFailed } from "watching/backend";

import { home } from "./service.ts";
import { isItemLink, nebula } from "./site.ts";
import type { LibraryPage } from "./site.ts";

const Cards = Schema.Array(
  Schema.Struct({
    href: Schema.NonEmptyString,
    title: Schema.NonEmptyString,
  })
);

export const changed = () =>
  new ServiceFailed({
    code: "unexpected",
    reason: "The Nebula Library page did not have the expected shape.",
    service: nebula.site.id,
  });

// Validate the surrounding path even when web-sessions withholds a slug.
const withheld = "[withheld]";

export const readItems = (
  account: string,
  page: LibraryPage,
  empty: string | null,
  result: Schema.Json | undefined
) =>
  Effect.gen(function* mapCards() {
    const cards = yield* nebula.as(Cards, "Library cards")(result);
    if (cards.length === 0 && empty !== page.empty) {
      return yield* changed();
    }

    const items = [];
    for (const { href, title: name } of cards) {
      const checked = href
        .split("/")
        .map((part) => (part === withheld ? "_" : part))
        .join("/");
      if (
        !isItemLink(page, checked) ||
        name.trim() === "" ||
        name === withheld
      ) {
        return yield* changed();
      }
      if (checked === href) {
        items.push({
          account,
          name,
          service: nebula.site.id,
          id: href.slice(1),
          url: home + href,
        });
      }
    }
    return { items, omitted: cards.length - items.length };
  });
