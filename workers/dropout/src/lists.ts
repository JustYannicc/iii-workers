import { Effect, Schema } from "effect";
import type { Types } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import type { List } from "watching/backend";

import { Card, itemOf } from "./card.ts";
import { watchingListItems, watchingLists } from "./contracts.ts";
import { placeOf, throughCards } from "./paging.ts";
import { invalid, problem, readCollection, resolve } from "./reading.ts";
import { web } from "./service.ts";
import { myList, storefront, watching } from "./site.ts";

const lists = [
  { id: "my-list", kind: "watchlist", name: "My List", path: myList },
  {
    id: "continue-watching",
    kind: "continue",
    name: "Continue Watching",
    path: watching,
  },
] as const;

const Cards = Schema.Struct({ items: Schema.Array(Card) });

const sourceOf = ({ name, path }: (typeof lists)[number]) => ({
  path,
  title: name,
});

/**
 * The lists are always these two, so naming them opens no page: a visit to each left a caller no
 * time to read one. Whether the account's session still works, reading a list says.
 */
export const listsLive = implement(
  watchingLists,
  ({ account, cursor, limit = 50 }) =>
    Effect.gen(function* listsLiveHandler() {
      const start = cursor === undefined ? 0 : 1;
      if (cursor !== undefined && cursor !== "1") {
        return yield* invalid();
      }
      const viewer = yield* resolve(account);
      const found = lists.slice(start, start + limit).map((list): List => ({
        account: viewer.account,
        editable: false,
        id: list.id,
        kind: list.kind,
        name: list.name,
        service: web.id,
        url: storefront + list.path,
      }));
      const log = yield* EvlogLogger;
      log.set({ dropout: { lists: found.length } });
      return {
        account: viewer.account,
        lists: found,
        next_cursor: start + found.length < lists.length ? "1" : null,
      };
    })
);

export const itemsLive = implement(
  watchingListItems,
  ({ account, cursor, limit = 50, list }) =>
    Effect.gen(function* itemsLiveHandler() {
      const collection = lists.find(({ id }) => id === list);
      if (!collection) {
        return yield* problem(
          "not_found",
          "Choose My List or Continue Watching."
        );
      }
      const from = yield* placeOf(cursor);
      const viewer = yield* resolve(account);
      // The storefront sends the cards with the page, and a viewer with nothing in a list gets
      // its grid bare.
      const { items, next_cursor, omitted } = yield* throughCards(
        (page) =>
          Effect.gen(function* listPage() {
            const { also, empty, more } = yield* readCollection(
              viewer,
              sourceOf(collection),
              page
            );
            const { items: cards } = yield* also(Cards);
            return {
              empty,
              more,
              things: cards.map((card) => itemOf(viewer.account, card)),
            };
          }),
        { from, limit, list }
      );
      const answer: Types.Mutable<typeof watchingListItems.output.Type> = {
        account: viewer.account,
        entries: items.map((item) => ({ item })),
        next_cursor,
      };
      if (omitted > 0) {
        answer.incomplete = {
          code: "unavailable",
          reason: `cards whose link or title web-sessions withheld are missing, and Dropout itself shows them: ${omitted}`,
        };
      }
      return answer;
    })
);
