// What changes in the person's Audible account, as events other workers observe: a new book in the
// library, a pre-order that arrived, a wishlist title whose price dropped. They come from a check
// of the library and the wishlist every `checkEveryMinutes` (src/watch.ts), so they arrive within
// that time of the change, and a change between two checks that undoes itself is not seen. Each
// marketplace the account reaches is checked on its own, and each event names its marketplace.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { Asin, Marketplace, Money } from "./shapes.ts";

const about = {
  account: Schema.String.annotate({
    description: "The account's name in connect.",
  }),
  asin: Asin,
  authors: Schema.Array(Schema.String),
  marketplace: Marketplace,
  title: Schema.String,
};

export const Purchase = Schema.Struct({
  ...about,
  kind: Schema.Literals(["owned", "plus", "free"]),
  purchased_at: Schema.optionalKey(Schema.String),
});

export const onPurchase = defineFunction({
  description:
    "Raised when a book appears in the person's Audible library: bought, added from Plus or free, or a pre-order released (which also raises audible::on-preorder-arrived). Observe it to act on new books, such as copying them.",
  id: "audible::on-purchase",
  input: Purchase,
  output: Purchase,
  private: true,
});

export const Arrival = Schema.Struct({
  ...about,
  release_date: Schema.optionalKey(Schema.String),
});

export const onPreorderArrived = defineFunction({
  description:
    "Raised when a pre-ordered book is released and can be listened to.",
  id: "audible::on-preorder-arrived",
  input: Arrival,
  output: Arrival,
  private: true,
});

export const Sale = Schema.Struct({
  ...about,
  list: Schema.NullOr(Money),
  price: Money.annotate({ description: "The new lowest price." }),
  was: Schema.NullOr(Money).annotate({
    description: "The lowest price at the check before.",
  }),
});

export const onWishlistSale = defineFunction({
  description:
    "Raised when a title on the person's wishlist becomes cheaper than at the last check and below its list price.",
  id: "audible::on-wishlist-sale",
  input: Sale,
  output: Sale,
  private: true,
});
