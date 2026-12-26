/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Migros's answers as its web app receives them, and how each becomes this worker's shapes.
// Field names follow Migros where they are known (routes.ts says which routes are); the rest are
// the stand-in's, to be checked against the shop's own pages before real use. Anything not
// named is dropped while decoding: payment details never get past this file.
import { Option, Schema } from "effect";

import type {
  Address,
  PaymentKind,
  CartLine,
  Line,
  Order,
  OrderState,
  Product,
  ProductDetail,
  Slot,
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
});
/** What is on offer. A list without its `items` is an answer not seen, never an empty one. */
export const OffersAnswer = Schema.Struct({
  items: Schema.Array(Schema.Unknown),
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

/** The person's lists. `createdAt` is missing for a visitor's. */
export const ListOverview = Schema.Array(
  Schema.Struct({
    collaborators: maybe(Schema.Array(Schema.Unknown)),
    createdAt: maybe(Schema.String),
    itemsCount: Schema.Int,
    shoppingListId: Id,
    shoppingListName: Schema.String,
  })
);

export const WireReplacement = Schema.Struct({
  mode: Schema.Literals(["SIMILAR", "NONE", "PRODUCT"]),
  productId: Schema.optionalKey(Id),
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
  shoppingListId: Id,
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
    return { product: replacement.productId };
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

export const WireAddress = Schema.Struct({
  addressId: Schema.String,
  city: Schema.String,
  isDefault: Schema.optionalKey(Schema.Boolean),
  street: Schema.String,
  zip: Schema.String,
});

export const toAddress = (wire: typeof WireAddress.Type): Address => ({
  default: wire.isDefault ?? false,
  id: wire.addressId,
  label: `${wire.street}, ${wire.zip} ${wire.city}`,
});

export const WireSlot = Schema.Struct({
  available: Schema.optionalKey(Schema.Boolean),
  fee: Schema.optionalKey(Price),
  from: Schema.String,
  pickupLocation: Schema.optionalKey(Schema.String),
  serviceType: Schema.Literals(["DELIVERY", "PICKUP"]),
  slotId: Schema.String,
  to: Schema.String,
});
export type WireSlot = typeof WireSlot.Type;

export const toSlot = (wire: WireSlot): Slot => ({
  available: wire.available ?? true,
  end: wire.to,
  fee: wire.fee === undefined ? 0 : centimes(wire.fee),
  id: wire.slotId,
  kind: wire.serviceType === "PICKUP" ? "pickup" : "delivery",
  ...given("place", wire.pickupLocation),
  start: wire.from,
});

export const booked = (slot: Slot) => ({
  end: slot.end,
  id: slot.id,
  ...given("place", slot.place),
  start: slot.start,
});

// Whether `productId` is a product's `uid` or another of its numbers has not been seen.
export const WireLine = Schema.Struct({
  name: Schema.String,
  productId: Schema.String,
  quantity: Schema.Int,
  total: Price,
});

export const toLine = (wire: typeof WireLine.Type): Line => ({
  name: wire.name,
  product: wire.productId,
  quantity: wire.quantity,
  total: centimes(wire.total),
});

const PAYMENT_KINDS = new Map<string, (typeof PaymentKind)["Type"]>([
  ["CARD", "card"],
  ["INVOICE", "invoice"],
  ["POSTFINANCE", "postfinance"],
  ["TWINT", "twint"],
]);

export const paymentKind = (type: string) => PAYMENT_KINDS.get(type) ?? "other";

export const CheckoutSummary = Schema.Struct({
  address: Schema.optionalKey(WireAddress),
  fees: Price,
  lines: Schema.Array(WireLine),
  // Only the kind of the saved method is read; whatever else the shop sends about it is dropped.
  paymentMethod: Schema.Struct({
    id: Schema.optionalKey(Schema.String),
    type: Schema.String,
  }),
  slot: WireSlot,
  subtotal: Price,
  total: Price,
});
export type CheckoutSummary = typeof CheckoutSummary.Type;

const STATES = new Map<string, OrderState>([
  ["CANCELLED", "cancelled"],
  ["CREATED", "placed"],
  ["DELIVERED", "delivered"],
  ["IN_DELIVERY", "on-the-way"],
  ["IN_PREPARATION", "in-preparation"],
  ["PICKED_UP", "picked-up"],
  ["READY_FOR_PICKUP", "ready-for-pickup"],
]);

export const stateOf = (status: string): OrderState =>
  STATES.get(status) ?? "placed";

export const WireOrder = Schema.Struct({
  createdAt: Schema.String,
  editableUntil: Schema.optionalKey(Schema.String),
  orderId: Schema.String,
  slot: WireSlot,
  status: Schema.String.check(
    Schema.makeFilter(
      (status: string) => STATES.has(status) || `unknown order status ${status}`
    )
  ),
  total: Price,
});
export type WireOrder = typeof WireOrder.Type;

export const toOrder = (wire: WireOrder): Order => {
  const slot = toSlot(wire.slot);
  return {
    fee: slot.fee,
    ...given("changeableUntil", wire.editableUntil),
    id: wire.orderId,
    kind: slot.kind,
    placed: wire.createdAt,
    slot: booked(slot),
    state: stateOf(wire.status),
    total: centimes(wire.total),
  };
};

export const WireOrderDetail = Schema.Struct({
  ...WireOrder.fields,
  address: Schema.optionalKey(WireAddress),
  lines: Schema.Array(WireLine),
});

export const PlacedAnswer = Schema.Struct({
  orderId: Schema.String,
  status: WireOrder.fields.status,
  total: Price,
});
