// The store: the catalogue, one title and the wishlist.
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";

import {
  PRODUCT_GROUPS,
  RawProduct,
  toLibraryItem,
  toProduct,
} from "./answers.ts";
import {
  addToWishlist,
  getBook,
  listWishlist,
  removeFromWishlist,
  searchCatalog,
} from "./contracts.ts";
import { LAST_PAGE } from "./contracts/shapes.ts";
import { wishlist } from "./look.ts";
import { at, note, service } from "./service.ts";
import type { Marketplace } from "./service.ts";
import { settings } from "./settings.ts";

const SORTS = {
  bestsellers: "BestSellers",
  length: "-RuntimeLength",
  newest: "-ReleaseDate",
  price_high: "-Price",
  price_low: "Price",
  rating: "AvgRating",
  relevance: "Relevance",
} as const;

/** A title as this worker gives it, with the marketplace it was read in. */
const productIn =
  (marketplace: Marketplace | undefined) => (raw: typeof RawProduct.Type) => ({
    ...toProduct(raw),
    marketplace: marketplace ?? ("us" as const),
  });

const Products = Schema.Struct({
  products: Schema.Array(RawProduct),
  total_results: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
});

const pageDetails = (
  answer: typeof Products.Type,
  size: number,
  page: number
) => {
  const count = answer.total_results;
  const total =
    count === undefined || count === null ? null : Math.round(count);
  // A page without a title is the end, whatever total says: nobody is sent on through empty ones.
  const more =
    answer.products.length > 0 &&
    (total === null ? answer.products.length >= size : page * size < total);
  return { more, next_page: more && page < LAST_PAGE ? page + 1 : null, total };
};

export const searchCatalogLive = implement(
  searchCatalog,
  ({
    account,
    author,
    keywords,
    limit,
    marketplace,
    narrator,
    page,
    sort,
    title,
  }) =>
    Effect.gen(function* searching() {
      const size = limit ?? (yield* settings.get).pageSize;
      yield* note({
        keywords,
        marketplace,
        page: page ?? 1,
        sort: sort ?? "relevance",
      });
      const answer = yield* service
        .send({
          account,
          method: "GET",
          path: "/1.0/catalog/products",
          query: {
            author,
            image_sizes: "500",
            keywords,
            narrator,
            num_results: size,
            page: page ?? 1,
            products_sort_by: SORTS[sort ?? "relevance"],
            response_groups: PRODUCT_GROUPS,
            title,
          },
          ...at(marketplace),
        })
        .pipe(service.as(Products));
      const products = answer.products.map(productIn(marketplace));
      yield* note({ count: products.length });
      return {
        products,
        ...pageDetails(answer, size, page ?? 1),
      };
    })
);

/** One title as a marketplace's catalogue has it, with this account's price. */
export const productOf = (
  account: string | undefined,
  marketplace: Marketplace | undefined,
  asin: string
) =>
  service
    .send({
      account,
      method: "GET",
      path: `/1.0/catalog/products/${encodeURIComponent(asin)}`,
      query: { image_sizes: "500", response_groups: PRODUCT_GROUPS },
      ...at(marketplace),
    })
    .pipe(
      service.as(Schema.Struct({ product: RawProduct })),
      Effect.map(({ product }) => product)
    );

/**
 * Whether the account owns the title: the library answers 404 for one it does not. A Plus loan
 * is in the library without being owned, so it can still be bought.
 */
export const owns = (
  account: string | undefined,
  marketplace: Marketplace | undefined,
  asin: string
) =>
  service
    .send({
      account,
      method: "GET",
      path: `/1.0/library/${encodeURIComponent(asin)}`,
      query: { response_groups: "product_attrs,origin_asin" },
      ...at(marketplace),
    })
    .pipe(
      service.as(Schema.Struct({ item: RawProduct })),
      Effect.map(({ item }): boolean => toLibraryItem(item).kind !== "plus"),
      Effect.catchTag("ServiceRefused", (refused) =>
        refused.status === 404 ? Effect.succeed(false) : Effect.fail(refused)
      )
    );

export const getBookLive = implement(
  getBook,
  ({ account, asin, marketplace }) =>
    Effect.gen(function* reading() {
      yield* note({ asin, marketplace });
      const [product, owned] = yield* Effect.all(
        [
          productOf(account, marketplace, asin),
          owns(account, marketplace, asin),
        ],
        { concurrency: 2 }
      );
      return { ...productIn(marketplace)(product), owned };
    })
);

/** One page of a marketplace's wishlist, the newest first, counted from 1. */
export const wishlistPage = (
  account: string | undefined,
  marketplace: Marketplace | undefined,
  size: number,
  page: number
) =>
  service
    .send({
      account,
      method: "GET",
      path: "/1.0/wishlist",
      // The wishlist counts pages from 0, unlike the library and the catalogue.
      query: {
        image_sizes: "500",
        num_results: size,
        page: page - 1,
        response_groups: PRODUCT_GROUPS,
        sort_by: "-DateAdded",
      },
      ...at(marketplace),
    })
    .pipe(
      service.as(Products),
      Effect.map((answer) => ({
        items: answer.products.map(productIn(marketplace)),
        ...pageDetails(answer, size, page),
      }))
    );

export const listWishlistLive = implement(
  listWishlist,
  ({ account, limit, marketplace, page }) =>
    Effect.gen(function* listing() {
      const size = limit ?? (yield* settings.get).pageSize;
      yield* note({ marketplace, page: page ?? 1 });
      const found = yield* wishlistPage(account, marketplace, size, page ?? 1);
      yield* note({ count: found.items.length });
      return found;
    })
);

/** Puts a title on the wishlist; one that is there already is as asked. */
export const putOnWishlist = (
  account: string | undefined,
  marketplace: Marketplace | undefined,
  asin: string
) =>
  service
    .send({
      account,
      body: { asin },
      method: "POST",
      path: "/1.0/wishlist",
      ...at(marketplace),
    })
    .pipe(
      // Already there: Audible refuses the add with a 4xx and says why only in words, which
      // connect does not pass on, so the wishlist is read: with the title on it, it is as
      // asked. A read that fails leaves Audible's refusal as it was.
      Effect.catchTag("ServiceRefused", (refused) =>
        refused.status >= 400 && refused.status < 500 && refused.status !== 429
          ? wishlist(account, marketplace).pipe(
              Effect.map((items) => items.some((item) => item.asin === asin)),
              Effect.orElseSucceed(() => false),
              Effect.flatMap((there) =>
                there ? Effect.void : Effect.fail(refused)
              )
            )
          : Effect.fail(refused)
      )
    );

export const addToWishlistLive = implement(
  addToWishlist,
  ({ account, asin, marketplace }) =>
    Effect.gen(function* adding() {
      yield* note({ asin, marketplace });
      yield* putOnWishlist(account, marketplace, asin);
      return { asin, wishlisted: true as const };
    })
);

/** Takes a title off the wishlist; one that is not there is as asked. */
export const takeOffWishlist = (
  account: string | undefined,
  marketplace: Marketplace | undefined,
  asin: string
) =>
  service
    .send({
      account,
      method: "DELETE",
      path: `/1.0/wishlist/${encodeURIComponent(asin)}`,
      ...at(marketplace),
    })
    .pipe(
      Effect.catchTag("ServiceRefused", (refused) =>
        refused.status === 404 ? Effect.void : Effect.fail(refused)
      )
    );

export const removeFromWishlistLive = implement(
  removeFromWishlist,
  ({ account, asin, marketplace }) =>
    Effect.gen(function* removing() {
      yield* note({ asin, marketplace });
      yield* takeOffWishlist(account, marketplace, asin);
      return { asin, wishlisted: false as const };
    })
);
