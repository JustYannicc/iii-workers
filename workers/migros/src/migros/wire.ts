/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Migros's answers as its web app receives them, and how each becomes this worker's shapes: products,
// lists and the cart here; addresses, slots, orders and the checkout in delivery.ts.
// Field names follow Migros where they are known (routes.ts says which routes are); the rest are
// the stand-in's, to be checked against the shop's own pages before real use. Anything not
// named is dropped while decoding: payment details never get past this file.
import { Option, Schema } from "effect";

import type {
  CartLine,
  Product,
  ProductDetail,
  Substitution,
} from "../contracts.ts";
import { Id } from "../contracts/shapes.ts";

/** CHF as Migros sends it, such as { value: 2.95 }. */
export const Price = Schema.Struct({ value: Schema.Finite });
export const centimes = (price: { readonly value: number }) =>
  Math.round(price.value * 100);

/** A field the shop leaves out, or may say null for. */
export const maybe = <S extends Schema.Top>(schema: S) =>
  Schema.optionalKey(Schema.NullOr(schema));

/** A product's price: what the shop shows and charges for the size on its card. */
const OnlinePrice = Schema.Struct({ effectiveValue: Schema.Finite });

export const WireProduct = Schema.Struct({
  brand: maybe(Schema.String),
  name: Schema.String,
  offer: Schema.Struct({
    // Such as { type: "PERCENTAGE_PROMOTION", description: "30%" }; one of type PARTNER, on what
    // another company sells here, is no offer.
    badges: maybe(
      Schema.Array(
        Schema.Struct({
          description: maybe(Schema.String),
          type: Schema.String,
        })
      )
    ),
    price: OnlinePrice,
    promotionPrice: maybe(OnlinePrice),
    quantity: maybe(Schema.String),
    quantityPrice: maybe(Schema.String),
  }),
  // ONLINE_AND_INSTORE and ONLINE_ONLY have been seen.
  productAvailability: Schema.String,
  // The brand, the product and its kind: "Emmi · Yogi Drink · Himbeere", where the name alone is
  // "Yogi Drink".
  title: maybe(Schema.String),
  // Every product has one. Its Migros number (migrosId) is missing on what is sold only online.
  uid: Schema.Int,
});
export type WireProduct = typeof WireProduct.Type;

/** A field with its value, or nothing when the shop gave none. */
export const given = <K extends string, V>(
  key: K,
  value: V | null | undefined
): Partial<Record<K, V>> => {
  const field: Partial<Record<K, V>> = {};
  if (value !== undefined && value !== null) {
    field[key] = value;
  }
  return field;
};

const BOLD = /<(?<tag>strong|b)>(?<words>[^<>]*)<\/\k<tag>>/giu;
const INLINE =
  /<\/?(?:strong|b|em|i|u|span|sup|sub)(?:\s+[a-z-]+="[^"<>]*")*\s*\/?>/giu;
const BLOCK = /<\/?(?:br|p|li|ul|ol|div)(?:\s+[a-z-]+="[^"<>]*")*\s*\/?>/giu;

/**
 * The shop's text without its markup, or nothing when no words are left. Only tags known to be
 * markup go: anything else in angle brackets can be a word of the text, an allergen among them.
 * The shop sets an allergen among the ingredients in bold, which becomes capitals.
 */
const plain = (text: string | null | undefined) => {
  const words = text
    ?.replaceAll(BOLD, (_all, _tag: string, bold: string) =>
      bold.toLocaleUpperCase("de")
    )
    .replaceAll(INLINE, "")
    .replaceAll(BLOCK, " ")
    .replaceAll(/\s+/gu, " ")
    .trim();
  return words === "" ? undefined : words;
};

const PARTNER = "PARTNER";
const isPromotion = (type: string) => type.includes("PROMOTION");

/** The badge that words the offer: with a promotion price, one of a type not seen yet too. */
const offerBadge = ({ badges, promotionPrice }: WireProduct["offer"]) =>
  badges?.find(({ type }) => isPromotion(type)) ??
  ((promotionPrice ?? undefined) === undefined
    ? undefined
    : badges?.find(({ type }) => type !== PARTNER));

/** Badge types this worker does not know: they can be offers it does not name. */
export const unknownBadges = (products: readonly WireProduct[]) => [
  ...new Set(
    products.flatMap(({ offer: { badges } }) =>
      (badges ?? []).flatMap(({ type }) =>
        type === PARTNER || isPromotion(type) ? [] : [type]
      )
    )
  ),
];

/** Where the shop sells a product: both online values it has been seen to give. */
const SOLD_ONLINE = new Set(["ONLINE_AND_INSTORE", "ONLINE_ONLY"]);

const online = (price: typeof OnlinePrice.Type) =>
  centimes({ value: price.effectiveValue });

export const toProduct = (wire: WireProduct): Product => {
  const found = offerBadge(wire.offer);
  const promotion = wire.offer.promotionPrice ?? undefined;
  return {
    available: SOLD_ONLINE.has(wire.productAvailability),
    ...given("brand", wire.brand),
    id: String(wire.uid),
    name: plain(wire.title) ?? wire.name,
    ...(found === undefined && promotion === undefined
      ? {}
      : {
          offer: {
            label: plain(found?.description) ?? "Offer",
            ...given("price", promotion && online(promotion)),
          },
        }),
    onlineOnly: wire.productAvailability === "ONLINE_ONLY",
    price: online(wire.offer.price),
    ...given("size", wire.offer.quantity),
    ...given("unitPrice", wire.offer.quantityPrice),
  };
};

export const WireProductDetail = Schema.Struct({
  ...WireProduct.fields,
  description: maybe(Schema.String),
  productInformation: maybe(
    Schema.Struct({
      mainInformation: maybe(
        Schema.Struct({
          allergens: maybe(Schema.String),
          ingredients: maybe(Schema.String),
          origin: maybe(Schema.String),
        })
      ),
    })
  ),
});

export const toProductDetail = (
  wire: typeof WireProductDetail.Type
): ProductDetail => {
  const main = wire.productInformation?.mainInformation;
  return {
    ...toProduct(wire),
    ...given("allergens", plain(main?.allergens)),
    ...given("description", plain(wire.description)),
    ...given("ingredients", plain(main?.ingredients)),
    ...given("origin", plain(main?.origin)),
  };
};

/** The products a search found, best first; without `items` when it found none. */
export const SearchAnswer = Schema.Struct({
  items: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.Unknown))),
  numberOfProducts: Schema.optionalKey(Schema.Unknown),
});
/** What is on offer. A list without its `items` is an answer not seen, never an empty one. */
export const OffersAnswer = Schema.Struct({
  items: Schema.Array(Schema.Unknown),
  numberOfItems: Schema.optionalKey(Schema.Unknown),
});
export const SearchHit = Schema.Struct({
  id: Schema.Int,
  type: Schema.String,
});

/** Each of `items` that can be read, and how many could not: one odd product hides no other. */
export const readEach = <
  S extends Schema.Top & { readonly DecodingServices: never },
>(
  schema: S,
  items: readonly unknown[]
) => {
  const one = Schema.decodeUnknownOption(schema);
  const read = items.flatMap((item) => Option.toArray(one(item)));
  return { read, unread: items.length - read.length };
};

/**
 * A list's id. Whether the shop says it as text or as a number has not been seen, so both are read,
 * and it goes back to the shop the way it came (checkout, whose requests are guesses, says it as
 * text). One that `web-sessions` withheld fails here: no list can be asked for by the blank.
 */
export const ListId = Schema.Union([Id, Schema.Int]);
export type ListId = typeof ListId.Type;

/** The person's lists. `createdAt` is missing for a visitor's, and so is the id. */
export const ListOverview = Schema.Array(
  Schema.Struct({
    collaborators: maybe(Schema.Array(Schema.Unknown)),
    createdAt: maybe(Schema.String),
    itemsCount: Schema.Int,
    shoppingListId: ListId,
    shoppingListName: Schema.String,
  })
);

export const WireReplacement = Schema.Struct({
  mode: Schema.Literals(["SIMILAR", "NONE", "PRODUCT"]),
  // Its form has not been seen, and an odd one must not hide the list.
  productId: maybe(Schema.Union([Id, Schema.Int])),
});

// One entry of a list. A product's `id` is its `uid`, by which its card is read: the shop's pages
// match the two. Entries of other types are the person's own words or a group of products.
export const WireItem = Schema.Struct({
  id: Schema.Union([Schema.String, Schema.Int]),
  note: maybe(Schema.String),
  quantity: maybe(Schema.Int),
  replacement: maybe(WireReplacement),
  type: Schema.String,
});
export type WireItem = typeof WireItem.Type;

export const ListDetails = Schema.Struct({
  categories: Schema.Array(
    Schema.Struct({ id: maybe(Schema.Int), items: Schema.Array(WireItem) })
  ),
  name: Schema.String,
  shoppingListId: ListId,
  // The products' total as the online shop estimates it, in francs.
  totals: maybe(
    Schema.Struct({
      onlineTotal: maybe(
        Schema.Struct({ estimatedTotal: maybe(Schema.Finite) })
      ),
    })
  ),
});
export type ListDetails = typeof ListDetails.Type;

/**
 * A list's entries as the shop's pages show them, which leave out promotions in no category; none
 * of an amount of zero.
 */
export const itemsOf = (list: ListDetails) =>
  list.categories.flatMap(({ id, items }) =>
    items.filter(
      ({ quantity, type }) =>
        (quantity ?? 1) > 0 && (id !== 0 || type !== "GROUPED_PROMOTION")
    )
  );

export const toSubstitution = (
  replacement: typeof WireReplacement.Type | undefined
): Substitution => {
  if (replacement?.mode === "NONE") {
    return "none";
  }
  if (replacement?.mode === "PRODUCT" && replacement.productId !== undefined) {
    return { product: String(replacement.productId) };
  }
  return "similar";
};

export const fromSubstitution = (substitution: Substitution) =>
  typeof substitution === "string"
    ? { mode: substitution === "none" ? "NONE" : "SIMILAR" }
    : { mode: "PRODUCT", productId: substitution.product };

export const toCartLine = (item: WireItem, product: Product): CartLine => {
  const quantity = item.quantity ?? 1;
  return {
    ...given("note", item.note),
    product,
    quantity,
    substitution: toSubstitution(item.replacement ?? undefined),
    total: (product.offer?.price ?? product.price) * quantity,
  };
};
