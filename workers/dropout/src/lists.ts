import { Effect, Schema } from "effect";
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

export const listsLive = implement(
  watchingLists,
  ({ account, cursor, limit = 50 }) =>
    Effect.gen(function* listsLiveHandler() {
      const start = cursor === undefined ? 0 : 1;
      if (cursor !== undefined && cursor !== "1") {
        return yield* invalid();
      }
      const viewer = yield* resolve(account);
      const selected = lists.slice(start, start + limit);
      const found: List[] = [];
      for (const list of selected) {
        yield* readCollection(viewer, sourceOf(list), 1);
        found.push({
          account: viewer.account,
          editable: false,
          id: list.id,
          kind: list.kind,
          name: list.name,
          service: web.id,
          url: storefront + list.path,
        });
      }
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
      const { items, next_cursor } = yield* throughCards(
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
      return {
        account: viewer.account,
        entries: items.map((item) => ({ item })),
        next_cursor,
      };
    })
);
