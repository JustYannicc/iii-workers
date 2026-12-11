// The catalogue, read signed out as any visitor would: a search gives product ids, and the shop's
// product cards give their online price, size, offer and availability.
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";

import {
  listOffers,
  NotFound,
  searchProducts,
  viewProduct,
} from "./contracts.ts";
import { ask, noteOn } from "./migros/client.ts";
import { routes } from "./migros/routes.ts";
import {
  SearchAnswer,
  toProduct,
  WireProduct,
  WireProductDetail,
} from "./migros/wire.ts";
import { settings } from "./settings.ts";

const found = noteOn("catalogue");

export const searchProductsLive = implement(
  searchProducts,
  ({ limit, query }) =>
    Effect.gen(function* searching() {
      const { searchLimit } = yield* settings.get;
      const { productIds } = yield* ask(
        routes.search(query, limit ?? searchLimit),
        SearchAnswer
      );
      const ids = productIds.slice(0, limit ?? searchLimit);
      const cards =
        ids.length === 0
          ? []
          : yield* ask(routes.cards(ids), Schema.Array(WireProduct));
      yield* found({ results: cards.length });
      return { products: cards.map(toProduct) };
    })
);

export const viewProductLive = implement(viewProduct, ({ product }) =>
  Effect.gen(function* viewing() {
    const details = yield* ask(
      routes.detail(product),
      Schema.Array(WireProductDetail)
    );
    const [detail] = details;
    if (detail === undefined) {
      return yield* new NotFound({ id: product, what: "product" });
    }
    yield* found({ product });
    return {
      ...toProduct(detail),
      allergens: detail.allergens ?? [],
      ...(detail.description === undefined
        ? {}
        : { description: detail.description }),
      ...(detail.ingredients === undefined
        ? {}
        : { ingredients: detail.ingredients }),
      ...(detail.origin === undefined ? {} : { origin: detail.origin }),
    };
  })
);

export const listOffersLive = implement(listOffers, ({ limit, query }) =>
  Effect.gen(function* offers() {
    const { searchLimit } = yield* settings.get;
    const answer = yield* ask(
      routes.offers(query, limit ?? searchLimit),
      Schema.Struct({ items: Schema.Array(WireProduct) })
    );
    yield* found({ offers: answer.items.length });
    return { products: answer.items.map(toProduct) };
  })
);
