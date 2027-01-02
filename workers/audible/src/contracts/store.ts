/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The store: searching the catalogue, one title in full with its price for this account, the
// wishlist, and the account's membership.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { takesOnly } from "person-approval/line";

import {
  account,
  Asin,
  Book,
  Failure,
  Marketplace,
  marketplace,
  Money,
  optional,
  paging,
  Price,
} from "./shapes.ts";

export const Product = Schema.Struct({
  ...Book.fields,
  in_plus_catalog: Schema.Boolean.annotate({
    description:
      "Whether a Plus membership lets the person listen without buying it.",
  }),
  marketplace: Marketplace.annotate({
    description:
      "The marketplace it was read in: buy it, wishlist it or read it again there.",
  }),
  price: Schema.NullOr(Price).annotate({
    description: "Null when Audible does not sell it to this account.",
  }),
});
export type Product = typeof Product.Type;

const pageDetails = {
  more: Schema.Boolean.annotate({
    description:
      "Whether more titles may follow, even at the page limit of 1000.",
  }),
  next_page: Schema.NullOr(Schema.Int).annotate({
    description:
      "Pass as page with the same limit, or null when no further page can be requested.",
  }),
  total: Schema.NullOr(Schema.Int),
};

export const searchCatalog = defineFunction({
  title: "Search Audible",
  description:
    "Searches Audible's catalogue in one marketplace (us unless given) by words, title, author or narrator, with each title's price and whether a credit buys it. total is null when unknown, more says another page may exist and next_page gives its number when available.",
  error: Failure,
  id: "audible::catalog::search",
  input: Schema.Struct({
    account,
    author: optional(Schema.NonEmptyString, "Only titles by this author."),
    keywords: optional(Schema.NonEmptyString, "Words to search for anywhere."),
    marketplace,
    narrator: optional(
      Schema.NonEmptyString,
      "Only titles read by this narrator."
    ),
    ...paging,
    sort: optional(
      Schema.Literals([
        "relevance",
        "newest",
        "bestsellers",
        "rating",
        "price_low",
        "price_high",
        "length",
      ]),
      "Order; relevance unless given."
    ),
    title: optional(Schema.NonEmptyString, "Words in the title."),
  }).check(
    Schema.makeFilter(({ author, keywords, narrator, title }) =>
      [author, keywords, narrator, title].some((value) => value !== undefined)
        ? true
        : "give keywords, title, author or narrator"
    )
  ),
  output: Schema.Struct({
    products: Schema.Array(Product),
    ...pageDetails,
  }),
  readOnly: true,
});

export const getBook = defineFunction({
  title: "Show a book",
  description:
    "Reads one Audible title in full: authors, narrators, length, series, summary, rating, its price for this account, whether a credit buys it, and whether the person owns it.",
  error: Failure,
  id: "audible::book::get",
  input: Schema.Struct({ account, asin: Asin, marketplace }),
  output: Schema.Struct({
    ...Product.fields,
    owned: Schema.Boolean,
  }),
  readOnly: true,
});

export const WishlistItem = Schema.Struct({
  ...Product.fields,
  added_at: Schema.optionalKey(Schema.String),
});

export const listWishlist = defineFunction({
  title: "Show your wishlist",
  description:
    "Lists the person's Audible wishlist in one marketplace (us unless given), most recently added first, with each title's current price. total is null when unknown, more says another page may exist and next_page gives its number when available.",
  error: Failure,
  id: "audible::wishlist::list",
  input: Schema.Struct({ account, marketplace, ...paging }),
  output: Schema.Struct({
    items: Schema.Array(WishlistItem),
    ...pageDetails,
  }),
  readOnly: true,
});

export const addToWishlist = defineFunction({
  title: "Add to your wishlist",
  description:
    "Puts a title on the person's Audible wishlist. Adding one already there changes nothing.",
  error: Failure,
  id: "audible::wishlist::add",
  onBehalf: "nobody_else",
  input: takesOnly(Schema.Struct({ account, asin: Asin, marketplace })),
  output: Schema.Struct({ asin: Asin, wishlisted: Schema.Literal(true) }),
});

export const removeFromWishlist = defineFunction({
  title: "Remove from your wishlist",
  description:
    "Takes a title off the person's Audible wishlist. Removing one not there changes nothing. It can be added again, but comes back as newly added: this worker cannot read when a title was first added.",
  error: Failure,
  id: "audible::wishlist::remove",
  keeps: "The title can be put on the list again, as newly added.",
  onBehalf: "nobody_else",
  input: takesOnly(Schema.Struct({ account, asin: Asin, marketplace })),
  output: Schema.Struct({ asin: Asin, wishlisted: Schema.Literal(false) }),
});

export const Membership = Schema.Struct({
  next_bill_at: Schema.optionalKey(Schema.String),
  next_credit_at: Schema.optionalKey(Schema.String),
  plan: Schema.String.annotate({
    description: "The plan's name as Audible gives it, such as Premium Plus.",
  }),
  price: Schema.optionalKey(Money),
  status: Schema.String.annotate({
    description: "Such as Active, Cancelled or Paused.",
  }),
});

export const getAccount = defineFunction({
  title: "Show your membership",
  description:
    "Reads the person's Audible membership in one marketplace (us unless given): their plan, its status, when the next credit and bill come. For the credit balance, audible::credits::get.",
  error: Failure,
  id: "audible::account::get",
  input: Schema.Struct({ account, marketplace }),
  output: Schema.Struct({
    marketplace: Marketplace.annotate({
      description: "The marketplace read, such as us, de or uk.",
    }),
    membership: Schema.NullOr(Membership),
  }),
  readOnly: true,
});
