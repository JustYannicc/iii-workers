/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Finding things and filling the cart: the catalogue (no account needed), the account's favourites and
// shopping lists, and the cart with its substitution rules.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { takesOnly } from "person-approval/line";

import {
  account,
  Counted,
  Failure,
  Id,
  Money,
  optional,
  Product,
  Quantity,
  readOnly,
  writes,
  NotOffered,
  UNCONFIRMED,
  unconfirmed,
} from "./shapes.ts";

const limit = optional(
  Schema.Int.check(Schema.isBetween({ maximum: 50, minimum: 1 })),
  "Most products to return; the searchLimit setting (20) unless given."
);

const Catalogue = Schema.Struct({
  looked: Schema.Int.annotate({
    description:
      "How many product cards were read, before picking out offers or limiting the answer.",
  }),
  mayHaveMore: Schema.Boolean.annotate({
    description:
      "When true, say how many products were looked at. More may match, even if none are listed here.",
  }),
  products: Schema.Array(Product),
  unreadable: Schema.Struct({
    cards: Schema.Int,
    hits: Schema.Int,
  }).annotate({
    description:
      "Say how many search hits could not be read and how many product cards were missing or unreadable.",
  }),
});

export const searchProducts = defineFunction({
  title: "Search products",
  ...readOnly,
  description:
    "Searches Migros's online shop for products: price, size, unit price, what is on offer, and whether the online shop sells it. Names are in German, and German words find most. Prices are the online shop's for a visitor. Needs no account.",
  error: Failure,
  id: "migros::product::search",
  input: Schema.Struct({
    limit,
    query: Schema.NonEmptyString.annotate({
      description: "What to look for, such as oat milk or M-Budget pasta.",
    }),
  }),
  output: Catalogue,
});

export const ProductDetail = Schema.Struct({
  ...Product.fields,
  allergens: optional(
    Schema.String,
    "The allergens in the shop's own words, in German. One it does not name is not ruled out, and without this field the shop names none, which is not the same as there being none."
  ),
  description: Schema.optionalKey(Schema.String),
  ingredients: optional(
    Schema.String,
    "In German; in capitals what the shop marks as an allergen."
  ),
  origin: Schema.optionalKey(Schema.String),
});
export type ProductDetail = typeof ProductDetail.Type;

export const viewProduct = defineFunction({
  title: "Show a product",
  ...readOnly,
  description:
    "Reads one product by the id a search gave: price, size, offer, availability, description, ingredients, allergens and origin, in German. Needs no account.",
  error: Failure,
  id: "migros::product::view",
  input: Schema.Struct({ product: Id }),
  output: ProductDetail,
});

export const listOffers = defineFunction({
  title: "List this week's offers",
  ...readOnly,
  description:
    "Lists what is on offer in the online shop this week: the first `limit` of about a thousand, never all of them. With a word, looks only through the first 100 products the shop's search finds for it, so an empty answer does not rule an offer out. A product listed without its `offer` is on offer all the same: the shop words it in a way this worker does not know. Needs no account.",
  error: Failure,
  id: "migros::offer::list",
  input: Schema.Struct({
    limit,
    query: optional(
      Schema.NonEmptyString,
      "Only offers the shop's search finds for this, such as Käse. The shop searches in German."
    ),
  }),
  output: Catalogue,
});

export const listFavourites = defineFunction({
  title: "List your favourites",
  ...readOnly,
  description:
    "Lists the account's favourites and the products it buys often (My products in the shop).",
  error: Failure,
  id: "migros::favourite::list",
  input: Schema.Struct({ account, limit }),
  output: Schema.Struct({
    mayHaveMore: Schema.Boolean.annotate({
      description:
        "When true, the favourites filled the requested limit. Tell the person there may be more.",
    }),
    products: Schema.Array(Product),
  }),
});

export const ShoppingList = Schema.Struct({
  id: Id,
  items: Schema.Int,
  name: Schema.String,
  shared: Schema.Boolean.annotate({
    description: "Shared with other people, who see changes to it.",
  }),
});

export const listLists = defineFunction({
  title: "List shopping lists",
  ...readOnly,
  description: "Lists the account's shopping lists, by name.",
  error: Failure,
  id: "migros::list::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ lists: Schema.Array(ShoppingList) }),
});

const Others = Schema.Int.annotate({
  description:
    "Entries that are no single product and are not listed here: words the person typed, ingredients of a recipe, or a promotion over several products.",
});

export const ListItem = Schema.Struct({
  note: Schema.optionalKey(Schema.String),
  product: Product,
  quantity: Counted,
});

export const viewList = defineFunction({
  title: "Show a shopping list",
  ...readOnly,
  description:
    "Reads one shopping list with its products and quantities. migros::list::to-cart puts it in the cart.",
  error: Failure,
  id: "migros::list::view",
  input: Schema.Struct({ account, list: Id }),
  output: Schema.Struct({
    id: Id,
    items: Schema.Array(ListItem),
    name: Schema.String,
    others: Others,
    unavailable: Schema.Array(Id).annotate({
      description:
        "Products on the list the online shop does not sell now, or says nothing readable about.",
    }),
  }),
});

export const Substitution = Schema.Union([
  Schema.Literals(["similar", "none"]),
  Schema.Struct({ product: Id }),
]).annotate({
  description:
    'If the product is missing on the day: "similar" lets the shop pick, "none" leaves it out, { product } names the replacement.',
});
export type Substitution = typeof Substitution.Type;

export const CartLine = Schema.Struct({
  note: Schema.optionalKey(Schema.String),
  product: Product,
  quantity: Counted,
  substitution: Substitution,
  total: Money,
});
export type CartLine = typeof CartLine.Type;

export const Cart = Schema.Struct({
  lines: Schema.Array(CartLine),
  name: Schema.String.annotate({
    description:
      "The shopping list the shop opens as the cart: the account's newest. A person who picked another in the shop sees that one there, so say its name.",
  }),
  others: Others,
  total: Money.annotate({
    description:
      "The products' total before delivery fees: the shop's own estimate, which the lines need not add up to. Where it gives none, the lines' sum, without the unavailable products.",
  }),
  unavailable: Schema.Array(Id).annotate({
    description:
      "Products in the cart that cannot be bought online, for a day or for good, or that the shop says nothing readable about.",
  }),
});
export type Cart = typeof Cart.Type;

export const viewCart = defineFunction({
  title: "Show the cart",
  ...readOnly,
  description:
    "Reads the cart: each product, quantity, line total and substitution rule, the total, and what is unavailable.",
  error: Failure,
  id: "migros::cart::view",
  input: Schema.Struct({ account }),
  output: Cart,
});

export const addToCart = defineFunction({
  title: "Add to the cart (not offered)",
  onBehalf: "nobody_else",
  ...writes,
  description: unconfirmed(
    "Adds a product to the cart; a product already there gets the quantity added. Returns the cart."
  ),
  error: Schema.Union([Failure, NotOffered]),
  id: "migros::cart::add",
  refuses: UNCONFIRMED,
  input: takesOnly(
    Schema.Struct({
      account,
      note: optional(Schema.String, "A note for whoever picks it."),
      product: Id,
      quantity: Schema.optionalKey(Quantity),
    })
  ),
  output: Cart,
});

export const setInCart = defineFunction({
  title: "Change a cart amount (not offered)",
  onBehalf: "nobody_else",
  ...writes,
  description: unconfirmed(
    "Sets how many of a product the cart holds; 0 removes it. Returns the cart."
  ),
  error: Schema.Union([Failure, NotOffered]),
  id: "migros::cart::set",
  refuses: UNCONFIRMED,
  input: takesOnly(
    Schema.Struct({
      account,
      product: Id,
      quantity: Schema.Int.check(Schema.isBetween({ maximum: 99, minimum: 0 })),
    })
  ),
  output: Cart,
});

export const removeFromCart = defineFunction({
  title: "Remove from the cart (not offered)",
  keeps: "The product can be put in the cart again.",
  onBehalf: "nobody_else",
  ...writes,
  description: unconfirmed(
    "Removes a product from the cart. Returns the cart."
  ),
  error: Schema.Union([Failure, NotOffered]),
  id: "migros::cart::remove",
  refuses: UNCONFIRMED,
  input: takesOnly(Schema.Struct({ account, product: Id })),
  output: Cart,
});

export const substituteInCart = defineFunction({
  title: "Choose a substitute (not offered)",
  onBehalf: "nobody_else",
  ...writes,
  description: unconfirmed(
    "Sets what the shop does if a product in the cart is missing on the day: a similar one, nothing, or a named product. Returns the cart."
  ),
  error: Schema.Union([Failure, NotOffered]),
  id: "migros::cart::substitute",
  refuses: UNCONFIRMED,
  input: takesOnly(
    Schema.Struct({ account, product: Id, substitution: Substitution })
  ),
  output: Cart,
});

export const listToCart = defineFunction({
  title: "Put a list in the cart (not offered)",
  onBehalf: "nobody_else",
  ...writes,
  description: unconfirmed(
    'Puts every product of a shopping list in the cart, adding to what is there: "the usual" in one call. Returns the cart.'
  ),
  error: Schema.Union([Failure, NotOffered]),
  id: "migros::list::to-cart",
  refuses: UNCONFIRMED,
  input: takesOnly(Schema.Struct({ account, list: Id })),
  output: Cart,
});
