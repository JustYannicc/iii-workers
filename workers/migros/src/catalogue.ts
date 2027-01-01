// The catalogue, read signed out as any visitor would: a search gives product ids, and the shop's
// product cards give their online price, size, offer and availability.
import { Array as Arr, Clock, Effect, Option, Schema } from "effect";
import { implement } from "iii-effect";

import {
  listOffers,
  NotFound,
  searchProducts,
  UnexpectedAnswer,
  viewProduct,
} from "./contracts.ts";
import { ask, noteOn } from "./migros/client.ts";
import { routes } from "./migros/routes.ts";
import {
  given,
  OffersAnswer,
  readEach,
  SearchAnswer,
  SearchHit,
  toProduct,
  toProductDetail,
  unknownBadges,
  WireProduct,
  WireProductDetail,
} from "./migros/wire.ts";
import type { ShopRequest } from "./route.ts";
import { settings } from "./settings.ts";

const found = noteOn("catalogue");

const swiss = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Zurich" });

/** The day it is in Switzerland, YYYY-MM-DD: the one whose offers the shop is asked for. */
export const swissDay = (now: number) => swiss.format(now);

/** What can be read of the shop's answer; fails when it holds something and none of it can be. */
const readable = <S extends Schema.Top & { readonly DecodingServices: never }>(
  schema: S,
  items: readonly unknown[],
  { method, path }: ShopRequest
) => {
  const answer = readEach(schema, items);
  return items.length > 0 && answer.read.length === 0
    ? Effect.fail(
        new UnexpectedAnswer({
          reason: "nothing in the answer is in the shape this worker reads",
          route: `${method} ${path}`,
        })
      )
    : Effect.succeed(answer);
};

const Anything = Schema.Array(Schema.Unknown);

/** How many products the shop's own pages ask for the cards of at once. */
const CARDS_AT_ONCE = 200;

/**
 * The products with these uids as the online shop has them for a visitor, in the shop's order: one
 * it no longer sells is missing.
 */
export const productsWith = (ids: readonly number[]) =>
  Effect.gen(function* cardsOf() {
    const day = swissDay(yield* Clock.currentTimeMillis);
    const answers = yield* Effect.forEach(
      Arr.chunksOf(ids, CARDS_AT_ONCE),
      (part) => {
        const request = routes.cards(part, day);
        return ask(request, Anything).pipe(
          Effect.flatMap((cards) => readable(WireProduct, cards, request))
        );
      }
    );
    return {
      /** Whether each part was answered with something: an empty answer may be a passing fault. */
      answered: answers.every(({ read, unread }) => read.length + unread > 0),
      read: answers.flatMap(({ read }) => read),
      unread: answers.reduce((sum, { unread }) => sum + unread, 0),
    };
  });

/** How many there are in all, when the shop's answer says so in a way that can be read. */
const totalOf = Schema.decodeUnknownOption(
  Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
);

/** The products a list of the shop's names, best first: the ids in its answer, then their cards. */
const productsOf = (
  list: ShopRequest,
  items: readonly unknown[],
  most: number,
  total: Option.Option<number>
) =>
  Effect.gen(function* listed() {
    const hits = yield* readable(SearchHit, items, list);
    const ids = hits.read
      .flatMap(({ id, type }) => (type === "PRODUCT" ? [id] : []))
      .slice(0, most);
    const cards = yield* productsWith(ids);
    const unknown = unknownBadges(cards.read);
    yield* found({
      results: cards.read.length,
      unread: hits.unread + cards.unread,
      ...given("unknown_badges", unknown.length === 0 ? undefined : unknown),
    });
    const looked = cards.read.length;
    const unreadable = {
      cards: Math.max(cards.unread, ids.length - looked),
      hits: hits.unread,
    };
    // Without a total that can be read, a full page may be only the first.
    const more = Option.match(total, {
      onNone: () => items.length >= most,
      onSome: (all) => all > ids.length,
    });
    return {
      looked,
      mayHaveMore:
        more ||
        items.length > most ||
        unreadable.cards > 0 ||
        unreadable.hits > 0,
      products: cards.read.map(toProduct),
      unreadable,
    };
  });

const searched = (query: string, most: number) =>
  Effect.gen(function* search() {
    const request = routes.search(query, most);
    const { items, numberOfProducts } = yield* ask(request, SearchAnswer);
    return yield* productsOf(
      request,
      items ?? [],
      most,
      totalOf(numberOfProducts)
    );
  });

export const searchProductsLive = implement(
  searchProducts,
  ({ limit, query }) =>
    Effect.gen(function* searching() {
      const most = limit ?? (yield* settings.get).searchLimit;
      return yield* searched(query, most);
    })
);

export const viewProductLive = implement(viewProduct, ({ product }) =>
  Effect.gen(function* viewing() {
    const request = routes.detail(product);
    const { read } = yield* readable(
      WireProductDetail,
      yield* ask(request, Anything),
      request
    );
    const [detail] = read;
    if (detail === undefined) {
      return yield* new NotFound({ id: product, what: "product" });
    }
    yield* found({ product });
    return toProductDetail(detail);
  })
);

/** How many products of a search are looked through for offers: the shop's offers take no word. */
const LOOKED_THROUGH = 100;

/**
 * What the shop's own list names: on offer, also where its card words that in a way not seen yet.
 * There is always something on offer, so an answer nothing can be read of is no empty list.
 */
const listed = (most: number) =>
  Effect.gen(function* list() {
    const request = routes.offers(most);
    const { items, numberOfItems } = yield* ask(request, OffersAnswer);
    const answer = yield* productsOf(
      request,
      items,
      most,
      totalOf(numberOfItems)
    );
    return answer.products.length === 0
      ? yield* new UnexpectedAnswer({
          reason: "the shop's list of offers names no product",
          route: `${request.method} ${request.path}`,
        })
      : answer;
  });

const matchingOffers = (query: string, most: number) =>
  Effect.gen(function* matching() {
    const answer = yield* searched(query, LOOKED_THROUGH);
    const offers = answer.products.filter(({ offer }) => offer !== undefined);
    return {
      ...answer,
      mayHaveMore: answer.mayHaveMore || offers.length > most,
      products: offers.slice(0, most),
    };
  });

export const listOffersLive = implement(listOffers, ({ limit, query }) =>
  Effect.gen(function* offers() {
    const most = limit ?? (yield* settings.get).searchLimit;
    const answer =
      query === undefined
        ? yield* listed(most)
        : yield* matchingOffers(query, most);
    yield* found({ offers: answer.products.length });
    return answer;
  })
);
