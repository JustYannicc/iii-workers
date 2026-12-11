// The store: the catalogue, one title, the wishlist and the account's membership.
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
  getAccount,
  getBook,
  listWishlist,
  removeFromWishlist,
  searchCatalog,
} from "./contracts.ts";
import type { Money } from "./contracts.ts";
import { note, service, storeOf } from "./service.ts";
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

const Products = Schema.Struct({
  products: Schema.Array(RawProduct),
  total_results: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
});

export const searchCatalogLive = implement(
  searchCatalog,
  ({ account, author, keywords, limit, narrator, page, sort, title }) =>
    Effect.gen(function* searching() {
      const size = limit ?? (yield* settings.get).pageSize;
      yield* note({ keywords, page: page ?? 1, sort: sort ?? "relevance" });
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
        })
        .pipe(service.as(Products));
      const products = answer.products.map(toProduct);
      yield* note({ count: products.length });
      return {
        products,
        total: Math.round(answer.total_results ?? products.length),
      };
    })
);

/** One title as the catalogue has it, with this account's price. */
export const productOf = (account: string | undefined, asin: string) =>
  service
    .send({
      account,
      method: "GET",
      path: `/1.0/catalog/products/${encodeURIComponent(asin)}`,
      query: { image_sizes: "500", response_groups: PRODUCT_GROUPS },
    })
    .pipe(
      service.as(Schema.Struct({ product: RawProduct })),
      Effect.map(({ product }) => product)
    );

/**
 * Whether the account owns the title: the library answers 404 for one it does not. A Plus loan
 * is in the library without being owned, so it can still be bought.
 */
export const owns = (account: string | undefined, asin: string) =>
  service
    .send({
      account,
      method: "GET",
      path: `/1.0/library/${encodeURIComponent(asin)}`,
      query: { response_groups: "product_attrs,origin_asin" },
    })
    .pipe(
      service.as(Schema.Struct({ item: RawProduct })),
      Effect.map(({ item }): boolean => toLibraryItem(item).kind !== "plus"),
      Effect.catchTag("ServiceRefused", (refused) =>
        refused.status === 404 ? Effect.succeed(false) : Effect.fail(refused)
      )
    );

export const getBookLive = implement(getBook, ({ account, asin }) =>
  Effect.gen(function* reading() {
    yield* note({ asin });
    const [product, owned] = yield* Effect.all(
      [productOf(account, asin), owns(account, asin)],
      {
        concurrency: 2,
      }
    );
    return { ...toProduct(product), owned };
  })
);

export const listWishlistLive = implement(
  listWishlist,
  ({ account, limit, page }) =>
    Effect.gen(function* listing() {
      const size = limit ?? (yield* settings.get).pageSize;
      yield* note({ page: page ?? 1 });
      const answer = yield* service
        .send({
          account,
          method: "GET",
          path: "/1.0/wishlist",
          // The wishlist counts pages from 0, unlike the library and the catalogue.
          query: {
            image_sizes: "500",
            num_results: size,
            page: (page ?? 1) - 1,
            response_groups: PRODUCT_GROUPS,
            sort_by: "-DateAdded",
          },
        })
        .pipe(service.as(Products));
      const items = answer.products.map(toProduct);
      yield* note({ count: items.length });
      return { items, total: Math.round(answer.total_results ?? items.length) };
    })
);

export const addToWishlistLive = implement(addToWishlist, ({ account, asin }) =>
  Effect.gen(function* adding() {
    yield* note({ asin });
    yield* service
      .send({ account, body: { asin }, method: "POST", path: "/1.0/wishlist" })
      .pipe(
        // Already there: Audible says so with a 4xx, and the wishlist is as asked.
        Effect.catchTag("ServiceRefused", (refused) =>
          /already/iu.test(refused.reason) ? Effect.void : Effect.fail(refused)
        )
      );
    return { asin, wishlisted: true as const };
  })
);

export const removeFromWishlistLive = implement(
  removeFromWishlist,
  ({ account, asin }) =>
    Effect.gen(function* removing() {
      yield* note({ asin });
      yield* service
        .send({
          account,
          method: "DELETE",
          path: `/1.0/wishlist/${encodeURIComponent(asin)}`,
        })
        .pipe(
          Effect.catchTag("ServiceRefused", (refused) =>
            refused.status === 404 ? Effect.void : Effect.fail(refused)
          )
        );
      return { asin, wishlisted: false as const };
    })
);

const RawBill = Schema.Struct({
  base: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  currency_code: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
const RawAccount = Schema.Struct({
  account: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        plan_summary: Schema.optionalKey(
          Schema.NullOr(
            Schema.Array(
              Schema.Struct({
                plan_display_name: Schema.optionalKey(
                  Schema.NullOr(Schema.String)
                ),
                plan_name: Schema.optionalKey(Schema.NullOr(Schema.String)),
              })
            )
          )
        ),
        subscription_details: Schema.optionalKey(
          Schema.NullOr(
            Schema.Array(
              Schema.Struct({
                name: Schema.optionalKey(Schema.NullOr(Schema.String)),
                next_bill_amount: Schema.optionalKey(Schema.NullOr(RawBill)),
                next_bill_date: Schema.optionalKey(
                  Schema.NullOr(Schema.String)
                ),
                next_credit_date: Schema.optionalKey(
                  Schema.NullOr(Schema.String)
                ),
                plan_display_name: Schema.optionalKey(
                  Schema.NullOr(Schema.String)
                ),
                status: Schema.optionalKey(Schema.NullOr(Schema.String)),
              })
            )
          )
        ),
      })
    )
  ),
});

const present = (text: string | null | undefined): text is string =>
  typeof text === "string" && text !== "";

type RawAccountInfo = typeof RawAccount.Type;

/** What the next bill costs, when the answer says. */
const billOf = (
  subscription:
    | NonNullable<
        NonNullable<RawAccountInfo["account"]>["subscription_details"]
      >[number]
    | undefined
): Money | undefined => {
  const bill = subscription?.next_bill_amount;
  return typeof bill?.base === "number" && present(bill.currency_code)
    ? { amount: bill.base, currency: bill.currency_code }
    : undefined;
};

/** The plan's name: the subscription's own, else the plan summary's. */
const planName = (answer: RawAccountInfo) => {
  const subscription = answer.account?.subscription_details?.[0];
  const plan = answer.account?.plan_summary?.[0];
  return (
    subscription?.plan_display_name ??
    subscription?.name ??
    plan?.plan_display_name ??
    plan?.plan_name
  );
};

/** The person's plan as the account answer describes it; null when they have none. */
const membershipOf = (answer: RawAccountInfo) => {
  const subscription = answer.account?.subscription_details?.[0];
  const price = billOf(subscription);
  const name = planName(answer);
  if (name === undefined || name === null) {
    return null;
  }
  const nextBill = subscription?.next_bill_date;
  const nextCredit = subscription?.next_credit_date;
  return {
    plan: name,
    status: subscription?.status ?? "Active",
    ...(present(nextBill) ? { next_bill_at: nextBill } : {}),
    ...(present(nextCredit) ? { next_credit_at: nextCredit } : {}),
    ...(price ? { price } : {}),
  };
};

export const getAccountLive = implement(getAccount, ({ account }) =>
  Effect.gen(function* reading() {
    const found = yield* service.find(account);
    const answer = yield* service
      .send({
        account,
        method: "GET",
        path: "/1.0/account/information",
        // Without source=Credit the subscription is left out of the answer.
        query: {
          response_groups:
            "plan_summary,subscription_details,customer_benefits",
          source: "Credit",
        },
      })
      .pipe(service.as(RawAccount));
    const membership = membershipOf(answer);
    yield* note({ member: membership !== null });
    return {
      credits: null,
      marketplace: storeOf(found.site),
      membership,
    };
  })
);
