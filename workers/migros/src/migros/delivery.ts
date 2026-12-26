/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The answers about getting it delivered, and how each becomes this worker's shapes: addresses,
// slots and orders as the shop's own scripts read them, and the checkout, whose shape is this
// worker's guess. A name, a phone number or a payment detail the shop sends beside them is dropped
// while decoding.
import { Schema } from "effect";

import type {
  Address,
  Line,
  Order,
  OrderDetail,
  OrderLine,
  OrderState,
  PaymentKind,
  Slot,
} from "../contracts.ts";
import { Id } from "../contracts/shapes.ts";
import { centimes, given, maybe, Price } from "./wire.ts";

/** A number the shop gives something; whether as text or as a number has not been seen. */
const Numbered = Schema.Union([Id, Schema.Int]);

const francs = (value: number | null | undefined) =>
  value === null || value === undefined ? undefined : centimes({ value });

const Postal = Schema.Struct({
  city: Schema.String,
  streetName: Schema.String,
  streetNumber: maybe(Schema.Union([Schema.String, Schema.Int])),
  zipCode: Schema.Union([Schema.String, Schema.Int]),
});

/** A street as it is said: the shop keeps some turned around, as `Gare, Rue de la`. */
const spoken = (streetName: string) => {
  const [name = "", before] = streetName.split(", ");
  return before === undefined
    ? name
    : `${before} ${name}`.replaceAll(/(?<joint>['-])\s+/gu, "$<joint>");
};

/** Street, postcode and town. */
export const labelOf = ({
  city,
  streetName,
  streetNumber,
  zipCode,
}: typeof Postal.Type) =>
  `${[spoken(streetName), streetNumber].filter(Boolean).join(" ")}, ${zipCode} ${city}`;

export const WireAddress = Schema.Struct({
  billing: maybe(Schema.Boolean),
  contact: maybe(Schema.Boolean),
  delivery: maybe(Schema.Boolean),
  postalAddress: Postal,
  uid: Numbered,
});
type WireAddress = typeof WireAddress.Type;

const toAddress = (wire: WireAddress, isDefault: boolean): Address => ({
  default: isDefault,
  id: String(wire.uid),
  label: labelOf(wire.postalAddress),
  zip: String(wire.postalAddress.zipCode),
});

const lowest = ([first, ...rest]: readonly WireAddress[]) => {
  let found = first;
  for (const each of rest) {
    if (found !== undefined && each.uid < found.uid) {
      found = each;
    }
  }
  return found;
};

/**
 * The account's addresses, the one its deliveries go to as the default: the shop's pages take the
 * first marked for delivery, else the contact address, else the billing one, else the lowest id.
 */
export const toAddresses = (wires: readonly WireAddress[]): Address[] => {
  const chosen =
    wires.find(({ delivery }) => delivery === true) ??
    wires.find(({ contact }) => contact === true) ??
    wires.find(({ billing }) => billing === true) ??
    lowest(wires);
  return wires.map((wire) => toAddress(wire, wire === chosen));
};

/** A slot's start or end, such as 2026-12-28T08:00:00: local, with no zone. */
const LocalTime = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/u)
);

/**
 * The shop's key of a slot: digits and underscores, such as 12345_12345_12345_1234. A value named
 * like a key that mixes in letters `web-sessions` takes for a credential and blanks: such a slot
 * fails here, since no slot can be asked for by the blank.
 */
const SlotKey = Schema.String.check(Schema.isPattern(/^\d[\d_]*$/u));

export const WireSlot = Schema.Struct({
  customerSpecific: maybe(
    Schema.Struct({
      // Missing for a visitor.
      fee: maybe(Schema.Struct({ amount: maybe(Schema.Finite) })),
    })
  ),
  timeslot: Schema.Struct({
    // Read by none of the shop's scripts: what a code means is not known.
    availabilityCodes: maybe(Schema.Array(Schema.Unknown)),
    deliveryRequestKey: SlotKey,
    end: LocalTime,
    start: LocalTime,
  }),
});
export type WireSlot = typeof WireSlot.Type;

export const WireSlots = Schema.Struct({ timeslots: Schema.Array(WireSlot) });

/** The codes among these slots, for the wide event: seen often enough, they say what they mean. */
export const availabilityCodes = (slots: readonly WireSlot[]) => [
  ...new Set(
    slots.flatMap(({ timeslot }) =>
      (timeslot.availabilityCodes ?? []).map(String)
    )
  ),
];

export const toSlot = ({ customerSpecific, timeslot }: WireSlot): Slot => ({
  end: timeslot.end,
  ...given("fee", francs(customerSpecific?.fee?.amount)),
  id: timeslot.deliveryRequestKey,
  start: timeslot.start,
});

/** A slot as a quote names it, by the id it was asked for. */
export const booked = (id: string, { end, start }: Slot) => ({
  end,
  id,
  start,
});

const STATES = new Map<string, OrderState>([
  ["CANCELLED", "cancelled"],
  ["DELIVERED", "delivered"],
  ["PACKING", "in-preparation"],
  ["PLACED", "placed"],
  ["REJECTED", "rejected"],
  ["SENT", "on-the-way"],
]);

export const stateOf = (status: string): OrderState =>
  STATES.get(status) ?? "placed";

/** One of the states the shop's pages know; they too fail on any other. */
const WireState = Schema.String.check(
  Schema.makeFilter(
    (status: string) => STATES.has(status) || "unknown order state"
  )
);

export const WireOrder = Schema.Struct({
  deliveryEndDate: Schema.String,
  deliveryStartDate: Schema.String,
  deliveryState: WireState,
  grandTotal: Schema.Finite,
  id: Numbered,
  orderNumber: Schema.Union([Schema.String, Schema.Int]),
});
export type WireOrder = typeof WireOrder.Type;

/** One page of the account's orders; `size` is how many there are in all. */
export const WireOrders = Schema.Struct({
  orders: Schema.Array(WireOrder),
  size: Schema.Int,
});

export const toOrder = (wire: WireOrder): Order => ({
  delivery: { end: wire.deliveryEndDate, start: wire.deliveryStartDate },
  id: String(wire.id),
  number: String(wire.orderNumber),
  state: stateOf(wire.deliveryState),
  total: centimes({ value: wire.grandTotal }),
});

const WirePosition = Schema.Struct({
  adjustedPrice: maybe(Schema.Finite),
  brand: maybe(Schema.String),
  deliveredQuantity: maybe(Schema.Finite),
  estimatedSellingOfferPrice: maybe(Schema.Finite),
  productId: maybe(Numbered),
  productName: maybe(Schema.String),
  requestedQuantity: maybe(Schema.Finite),
  versioning: maybe(Schema.String),
});

export const WireOrderDetail = Schema.Struct({
  ...WireOrder.fields,
  cancellable: maybe(Schema.Boolean),
  creationDate: maybe(Schema.String),
  deliveryCharges: maybe(Schema.Finite),
  destination: maybe(Postal),
  details: Schema.Struct({ positions: Schema.Array(WirePosition) }),
  picked: maybe(Schema.Boolean),
});
export type WireOrderDetail = typeof WireOrderDetail.Type;

/**
 * One product of an order. What was delivered and what it came to count once the order is packed:
 * the shop's own page shows them from then on.
 */
const toOrderLine = (
  wire: typeof WirePosition.Type,
  picked: boolean
): OrderLine => ({
  ...given("delivered", picked ? wire.deliveredQuantity : undefined),
  name: [wire.brand, wire.productName, wire.versioning]
    .filter(Boolean)
    .join(" · "),
  ...given("price", francs(wire.estimatedSellingOfferPrice)),
  ...given(
    "product",
    wire.productId === null || wire.productId === undefined
      ? undefined
      : String(wire.productId)
  ),
  ...given("quantity", wire.requestedQuantity),
  ...given("total", picked ? francs(wire.adjustedPrice) : undefined),
});

export const toOrderDetail = (wire: WireOrderDetail): OrderDetail => ({
  ...toOrder(wire),
  ...given("address", wire.destination && labelOf(wire.destination)),
  // The shop's page offers it only when this is true.
  cancellable: wire.cancellable === true,
  ...given("fee", francs(wire.deliveryCharges)),
  lines: wire.details.positions.map((line) =>
    toOrderLine(line, wire.picked === true)
  ),
  ...given("placed", wire.creationDate),
});

// The checkout, guessed from here on. Whether `productId` is a product's `uid` or another of its
// numbers has not been seen.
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
  slotFree: Schema.Boolean,
  subtotal: Price,
  total: Price,
});
export type CheckoutSummary = typeof CheckoutSummary.Type;

export const PlacedAnswer = Schema.Struct({
  orderId: Schema.String,
  status: WireState,
  total: Price,
});
