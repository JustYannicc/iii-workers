// What a check reads of an account: the whole library, the pending pre-orders and the whole
// wishlist, a page at a time up to a bound.
import { Effect, Schema } from "effect";

import { PRODUCT_GROUPS, RawProduct } from "./answers.ts";
import { ordersOf } from "./library.ts";
import { service } from "./service.ts";

const PAGE = 1000;
const LIBRARY_PAGES = 20;
const WISHLIST_PAGES = 20;

const library = (account: string | undefined) =>
  Effect.gen(function* readLibrary() {
    const items: (typeof RawProduct.Type)[] = [];
    for (let page = 1; page <= LIBRARY_PAGES; page += 1) {
      const answer = yield* service
        .send({
          account,
          method: "GET",
          path: "/1.0/library",
          query: {
            num_results: PAGE,
            page,
            response_groups: "contributors,product_attrs,origin_asin",
            sort_by: "-PurchaseDate",
          },
        })
        .pipe(service.as(Schema.Struct({ items: Schema.Array(RawProduct) })));
      items.push(...answer.items);
      if (answer.items.length < PAGE) {
        break;
      }
    }
    return items;
  });

const wishlist = (account: string | undefined) =>
  Effect.gen(function* readWishlist() {
    const items: (typeof RawProduct.Type)[] = [];
    for (let page = 0; page < WISHLIST_PAGES; page += 1) {
      const answer = yield* service
        .send({
          account,
          method: "GET",
          path: "/1.0/wishlist",
          query: {
            num_results: 50,
            page,
            response_groups: PRODUCT_GROUPS,
            sort_by: "-DateAdded",
          },
        })
        .pipe(
          service.as(Schema.Struct({ products: Schema.Array(RawProduct) }))
        );
      items.push(...answer.products);
      if (answer.products.length < 50) {
        break;
      }
    }
    return items;
  });

/** The library, the books pre-ordered and not yet released, and the wishlist, read together. */
export const look = (account: string | undefined) =>
  Effect.gen(function* lookAtAccount() {
    const [items, orders, wished] = yield* Effect.all(
      [library(account), ordersOf(account), wishlist(account)],
      { concurrency: 3 }
    );
    const preorders = [
      ...new Set(
        orders.filter((order) => order.preorder).flatMap((order) => order.asins)
      ),
    ];
    return { items, preorders, wished };
  });
