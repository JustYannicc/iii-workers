// How a caller goes through the cards of a collection, page after page.
import { Effect } from "effect";
import { EvlogLogger } from "iii-effect";
import type { Item } from "watching/backend";

import type { Read } from "./card.ts";
import { changed, invalid, problem } from "./reading.ts";

/** One page of cards, each as what it is. */
export interface CardPage {
  /** Whether the page itself says there is nothing. */
  readonly empty: boolean;
  readonly more: boolean;
  readonly things: readonly Read[];
}

/** Where a cursor stands: a page, and a card on it. */
export const placeOf = (cursor = "1:0") => {
  const parts = /^(?<page>[1-9]\d{0,7}):(?<offset>0|[1-9]\d{0,5})$/u.exec(
    cursor
  )?.groups;
  return parts === undefined
    ? Effect.fail(invalid())
    : Effect.succeed({
        offset: Number(parts.offset),
        page: Number(parts.page),
      });
};

/** Goes through the cards from a place on, past those web-sessions withholds. */
export const throughCards = <E, R>(
  read: (page: number) => Effect.Effect<CardPage, E, R>,
  {
    from,
    limit = Number.POSITIVE_INFINITY,
    list,
  }: {
    readonly from: Effect.Success<ReturnType<typeof placeOf>>;
    readonly limit?: number;
    readonly list: string;
  }
) =>
  Effect.gen(function* going() {
    const log = yield* EvlogLogger;
    const start = from.page;
    let { offset } = from;
    let omitted = 0;
    // Bound consecutive withheld pages so a read cannot chase an endless next link.
    for (let page = start; page < start + 3; page += 1) {
      const { empty, more, things } = yield* read(page);
      // Only the first page of a list can be one with nothing in it.
      if (things.length === 0) {
        if (page > 1 || offset > 0 || !empty) {
          return yield* changed();
        }
        log.set({ dropout: { count: 0, list, omitted, page } });
        return { items: [], next_cursor: null, omitted };
      }
      if (offset >= things.length) {
        return yield* invalid();
      }
      const items: Item[] = [];
      let next = more ? `${page + 1}:0` : null;
      for (const [index, card] of things.entries()) {
        if (index < offset) {
          continue;
        }
        if (card === "withheld") {
          omitted += 1;
          continue;
        }
        if (card === undefined) {
          return yield* changed();
        }
        // Resume at the next readable source card, even after skipped cards.
        if (items.length === limit) {
          next = `${page}:${index}`;
          break;
        }
        items.push(card);
      }
      log.set({ dropout: { count: items.length, list, omitted, page } });
      if (items.length > 0) {
        return { items, next_cursor: next, omitted };
      }
      if (!more) {
        break;
      }
      offset = 0;
    }
    return yield* problem(
      "unavailable",
      "Web sessions withheld every remaining item link on the Dropout pages read."
    );
  });
