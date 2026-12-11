/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Migros's answers as its web app receives them, and how each becomes this worker's shapes.
// Field names follow Migros where they are known (routes.ts says which routes are); the rest are
// the stand-in's, to be checked against the shop's own pages before real use. Anything not
// named is dropped while decoding: payment details never get past this file.
import { Schema } from "effect";

import type {
  Address,
  PaymentKind,
  CartLine,
  Line,
  Order,
  OrderState,
  Product,
  Slot,
  Substitution,
} from "../contracts.ts";

/** CHF as Migros sends it, such as { value: 2.95 }. */
export const Price = Schema.Struct({ value: Schema.Finite });
export const centimes = (price: { readonly value: number }) =>
  Math.round(price.value * 100);

export const WireProduct = Schema.Struct({
  availability: Schema.optionalKey(Schema.Struct({ status: Schema.String })),
  brand: Schema.optionalKey(Schema.String),
  migrosId: Schema.String,
  name: Schema.String,
  offer: Schema.Struct({
    badges: Schema.optionalKey(
      Schema.Array(Schema.Struct({ description: Schema.String }))
    ),
    price: Price,
    promotionDateRange: Schema.optionalKey(
      Schema.Struct({ endDate: Schema.String })
    ),
    promotionPrice: Schema.optionalKey(Price),
    quantity: Schema.optionalKey(Schema.String),
    quantityPrice: Schema.optionalKey(Schema.String),
  }),
  onlineOnly: Schema.optionalKey(Schema.Boolean),
});
export type WireProduct = typeof WireProduct.Type;

export const WireProductDetail = Schema.Struct({
  ...WireProduct.fields,
  allergens: Schema.optionalKey(Schema.Array(Schema.String)),
  description: Schema.optionalKey(Schema.String),
  ingredients: Schema.optionalKey(Schema.String),
  origin: Schema.optionalKey(Schema.String),
});

const given = <K extends string, V>(
  key: K,
  value: V | undefined
): Partial<Record<K, V>> => {
  const field: Partial<Record<K, V>> = {};
  if (value !== undefined) {
    field[key] = value;
  }
  return field;
};

export const toProduct = (wire: WireProduct): Product => {
  const badge = wire.offer.badges?.[0]?.description;
  const promotion = wire.offer.promotionPrice;
  return {
    available: (wire.availability?.status ?? "AVAILABLE") === "AVAILABLE",
    ...given("brand", wire.brand),
    id: wire.migrosId,
    name: wire.name,
    ...(badge === undefined && promotion === undefined
      ? {}
      : {
          offer: {
            label: badge ?? "Offer",
            ...given("price", promotion && centimes(promotion)),
            ...given("until", wire.offer.promotionDateRange?.endDate),
          },
        }),
    onlineOnly: wire.onlineOnly ?? false,
    price: centimes(wire.offer.price),
    ...given("size", wire.offer.quantity),
    ...given("unitPrice", wire.offer.quantityPrice),
  };
};

export const SearchAnswer = Schema.Struct({
  productIds: Schema.Array(Schema.String),
});

export const ListOverview = Schema.Array(
  Schema.Struct({
    collaborators: Schema.optionalKey(Schema.Array(Schema.Unknown)),
    isActive: Schema.optionalKey(Schema.Boolean),
    itemsCount: Schema.Int,
    shoppingListId: Schema.String,
    shoppingListName: Schema.String,
  })
);

export const WireReplacement = Schema.Struct({
  mode: Schema.Literals(["SIMILAR", "NONE", "PRODUCT"]),
  productId: Schema.optionalKey(Schema.String),
});

export const WireItem = Schema.Struct({
  id: Schema.String,
  note: Schema.optionalKey(Schema.String),
  product: WireProduct,
  quantity: Schema.Int,
  replacement: Schema.optionalKey(WireReplacement),
  type: Schema.String,
});
export type WireItem = typeof WireItem.Type;

export const ListDetails = Schema.Struct({
  categories: Schema.Array(Schema.Struct({ items: Schema.Array(WireItem) })),
  name: Schema.String,
  shoppingListId: Schema.String,
  totals: Schema.Struct({ price: Price }),
});
export type ListDetails = typeof ListDetails.Type;

export const itemsOf = (list: ListDetails) =>
  list.categories.flatMap((category) => category.items);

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

export const toCartLine = (item: WireItem): CartLine => {
  const product = toProduct(item.product);
  return {
    ...given("note", item.note),
    product,
    quantity: item.quantity,
    substitution: toSubstitution(item.replacement),
    total: (product.offer?.price ?? product.price) * item.quantity,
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
