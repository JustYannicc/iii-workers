/* oxlint-disable no-redeclare, max-classes-per-file -- a schema and its type share a name; the failures live beside the contracts that raise them. */
// Getting it delivered: addresses and slots, checkout in two steps, and orders once placed.
//
// Checkout spends money, so it is a quote and then a placing. migros::checkout::prepare reads the
// cart, the slot, the address, the saved payment method's kind and the total, and hands back a
// quote. migros::checkout::place takes that quote as its whole input, so the approval a person
// sees shows exactly what will be bought, when, where, how it is paid and for how much. Right
// before placing it reads all five again and refuses with Changed if any differs.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
} from "person-approval/contract";

import {
  Address,
  account,
  Currency,
  Failure,
  Id,
  Line,
  Money,
  optional,
  readOnly,
  Slot,
  SlotKind,
  spendingAccount,
  writes,
  NotOffered,
  UNCONFIRMED,
  unconfirmed,
} from "./shapes.ts";
import { Cart } from "./shop.ts";

export { NeedsPersonApproval } from "person-approval/contract";

export const listAddresses = defineFunction({
  ...readOnly,
  description: "Lists the account's delivery addresses.",
  error: Failure,
  id: "migros::address::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ addresses: Schema.Array(Address) }),
});

export const SlotQuery = Schema.Struct({
  account,
  address: optional(
    Id,
    "For delivery: the address id; the account's default address unless given."
  ),
  days: optional(
    Schema.Int.check(Schema.isBetween({ maximum: 14, minimum: 1 })),
    "How many days from `from`; 7 unless given."
  ),
  from: optional(
    Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u)),
    "First day, YYYY-MM-DD; today unless given."
  ),
  kind: SlotKind,
});
export type SlotQuery = typeof SlotQuery.Type;

export const listSlots = defineFunction({
  ...readOnly,
  description:
    "Lists delivery or pickup slots with their fee and whether each is free. Free slots are what checkout can book.",
  error: Failure,
  id: "migros::slot::list",
  input: SlotQuery,
  output: Schema.Struct({ slots: Schema.Array(Slot) }),
});

export const PaymentKind = Schema.Literals([
  "card",
  "twint",
  "invoice",
  "postfinance",
  "other",
]).annotate({
  description:
    "The kind of the shop's saved payment method. Never its number or any other detail.",
});

export const BookedSlot = Schema.Struct({
  end: Schema.String,
  id: Id,
  place: Schema.optionalKey(Schema.String),
  start: Schema.String,
});

/** Everything a placing commits to. A person approves exactly this. */
export const Quote = Schema.Struct({
  address: Schema.optionalKey(
    Schema.Struct({ id: Id, label: Address.fields.label })
  ),
  currency: Currency,
  fees: Money,
  kind: SlotKind,
  lines: Schema.Array(Line),
  payment: PaymentKind,
  products: Money.annotate({ description: "The products' total." }),
  quote: Id.annotate({
    description: "From migros::checkout::prepare; good for one placing.",
  }),
  slot: BookedSlot,
  total: Money.annotate({ description: "What will be charged." }),
});
export type Quote = typeof Quote.Type;

export class Changed extends Schema.TaggedError<Changed>()("Changed", {
  detail: Schema.String,
  what: Schema.Array(
    Schema.Literals(["cart", "slot", "address", "payment", "total"])
  ),
}) {
  override get message() {
    return `Not placed: ${this.what.join(", ")} changed since the quote (${this.detail}). Prepare a new quote and ask again.`;
  }
}

export class QuoteGone extends Schema.TaggedError<QuoteGone>()("QuoteGone", {
  quote: Schema.String,
  why: Schema.Literals(["unknown", "used", "expired"]),
}) {
  override get message() {
    return `Quote ${this.quote} is ${this.why}: prepare a new one.`;
  }
}

export const prepareCheckout = defineFunction({
  ...readOnly,
  description:
    "Prices the cart for checkout in one slot and returns a quote: the lines, slot, address, the saved payment method's kind, fees and total. Changes nothing; once its route is confirmed the quote goes to migros::checkout::place, which refuses with NotOffered until then.",
  error: Failure,
  id: "migros::checkout::prepare",
  input: Schema.Struct({
    account,
    address: optional(
      Id,
      "For delivery: the address id; the account's default unless given."
    ),
    slot: Id.annotate({ description: "A free slot from migros::slot::list." }),
  }),
  output: Schema.Struct({
    ...Quote.fields,
    expires: Schema.String.annotate({
      description: "ISO 8601; the quote cannot be placed after.",
    }),
  }),
});

export const OrderState = Schema.Literals([
  "placed",
  "in-preparation",
  "on-the-way",
  "ready-for-pickup",
  "delivered",
  "picked-up",
  "cancelled",
]);
export type OrderState = typeof OrderState.Type;

/** The states of an order not yet delivered, picked up or cancelled. */
export const OPEN_STATES: ReadonlySet<OrderState> = new Set<OrderState>([
  "placed",
  "in-preparation",
  "on-the-way",
  "ready-for-pickup",
]);

export const placeOrder = defineFunction({
  ...writes,
  description: unconfirmed(
    "Places the order a quote describes and pays with the shop's saved payment method. Spends money: places only after a person allowed this very call in approval-gate (NeedsPersonApproval otherwise, with its reason), and refuses with Changed when the cart, slot, address, payment method or total moved since the quote."
  ),
  error: Schema.Union([
    NotOffered,
    Failure,
    Changed,
    QuoteGone,
    NeedsPersonApproval,
  ]),
  approvalDescribe: describeId({ id: "migros::checkout::place" }),
  id: "migros::checkout::place",
  refuses: UNCONFIRMED,
  onBehalf: "spends",
  input: Schema.Struct({ account: spendingAccount, ...Quote.fields }),
  output: Schema.Struct({ order: Id, state: OrderState, total: Money }),
});

export const Order = Schema.Struct({
  changeableUntil: Schema.optionalKey(Schema.String),
  fee: Money.annotate({ description: "The delivery fee of its slot." }),
  id: Id,
  kind: SlotKind,
  placed: Schema.String,
  slot: BookedSlot,
  state: OrderState,
  total: Money,
});
export type Order = typeof Order.Type;

export const OrderDetail = Schema.Struct({
  ...Order.fields,
  address: Schema.optionalKey(Schema.String),
  lines: Schema.Array(Line),
});
export type OrderDetail = typeof OrderDetail.Type;

export const listOrders = defineFunction({
  ...readOnly,
  description:
    "Lists the account's orders, newest first: state, slot, total and until when each can still be changed.",
  error: Failure,
  id: "migros::order::list",
  input: Schema.Struct({
    account,
    limit: optional(
      Schema.Int.check(Schema.isBetween({ maximum: 50, minimum: 1 })),
      "Most orders; 10 unless given."
    ),
    open: optional(
      Schema.Boolean,
      "Only orders not yet delivered or picked up."
    ),
  }),
  output: Schema.Struct({ orders: Schema.Array(Order) }),
});

export const viewOrder = defineFunction({
  ...readOnly,
  description: "Reads one order with its lines and address.",
  error: Failure,
  id: "migros::order::view",
  input: Schema.Struct({ account, order: Id }),
  output: OrderDetail,
});

export const reorder = defineFunction({
  onBehalf: "nobody_else",
  ...writes,
  description: unconfirmed(
    "Puts every product of a past order in the cart, adding to what is there. Returns the cart."
  ),
  error: Schema.Union([Failure, NotOffered]),
  id: "migros::order::reorder",
  refuses: UNCONFIRMED,
  input: Schema.Struct({ account, order: Id }),
  output: Cart,
});

export class OrderLocked extends Schema.TaggedError<OrderLocked>()(
  "OrderLocked",
  { order: Schema.String, state: OrderState }
) {
  override get message() {
    return `Order ${this.order} can no longer be changed (${this.state}).`;
  }
}

const OrderError = Schema.Union([Failure, OrderLocked]);

/**
 * Cancelling gives up the booked slot and moves the order's money back, so it runs only after the
 * person allowed exactly this call: marked as a spend, with the order's total among its
 * arguments, so the person approves the amount too.
 */
export const cancelOrder = defineFunction({
  ...writes,
  approvalDescribe: describeId({ id: "migros::order::cancel" }),
  description: unconfirmed(
    "Cancels an order that can still be changed; the shop refunds what was charged. Runs only after a person allowed this very call in approval-gate (NeedsPersonApproval otherwise), and refuses with Changed when the order's total is no longer the one given."
  ),
  error: Schema.Union([
    NotOffered,
    Failure,
    OrderLocked,
    Changed,
    NeedsPersonApproval,
  ]),
  id: "migros::order::cancel",
  refuses: UNCONFIRMED,
  input: Schema.Struct({
    account: spendingAccount,
    currency: Currency,
    order: Id,
    total: Money.annotate({
      description:
        "The order's total from migros::order::view, which the shop refunds.",
    }),
  }),
  onBehalf: "spends",
  output: Order,
});

const QuoteId = Id.annotate({
  description: "The quote its preview offered; good for one call.",
});
const Expires = Schema.String.annotate({
  description: "ISO 8601; the quote cannot be used after.",
});
const Spending = Schema.Union([
  NotOffered,
  Failure,
  OrderLocked,
  Changed,
  QuoteGone,
  NeedsPersonApproval,
]);

export const previewReslot = defineFunction({
  ...readOnly,
  description:
    "Prices moving an order that can still be changed to another free slot of the same kind, without moving it, and offers a quote: the new slot, its fee and the new total. Once its route is confirmed it goes to migros::order::reslot, which refuses with NotOffered until then.",
  error: OrderError,
  id: "migros::order::preview-reslot",
  input: Schema.Struct({ account, order: Id, slot: Id }),
  output: Schema.Struct({
    currency: Currency,
    expires: Expires,
    fee: Money,
    order: Id,
    quote: QuoteId,
    slot: BookedSlot,
    total: Money.annotate({ description: "What the order will cost." }),
    was: Money,
  }),
});

export const reslotOrder = defineFunction({
  ...writes,
  description: unconfirmed(
    "Moves an order to the slot migros::order::preview-reslot quoted, at that fee and total. The fee may change what is charged, so it runs only after a person allowed this very call in approval-gate, and refuses with Changed when the slot or fee moved."
  ),
  error: Spending,
  approvalDescribe: describeId({ id: "migros::order::reslot" }),
  id: "migros::order::reslot",
  refuses: UNCONFIRMED,
  onBehalf: "spends",
  input: Schema.Struct({
    account: spendingAccount,
    currency: Currency,
    fee: Money,
    order: Id,
    quote: QuoteId,
    slot: BookedSlot,
    total: Money,
  }),
  output: Order,
});

export const EditLine = Schema.Struct({
  product: Id,
  quantity: Schema.Int.check(Schema.isBetween({ maximum: 99, minimum: 0 })),
});

export const previewEdit = defineFunction({
  ...readOnly,
  description:
    "Prices an order with its products changed (quantity 0 removes one, a new product adds it), without changing it, and offers a quote. Once its route is confirmed it goes to migros::order::edit, which refuses with NotOffered until then.",
  error: OrderError,
  id: "migros::order::preview-edit",
  input: Schema.Struct({ account, changes: Schema.Array(EditLine), order: Id }),
  output: Schema.Struct({
    changes: Schema.Array(EditLine),
    currency: Currency,
    expires: Expires,
    lines: Schema.Array(Line),
    order: Id,
    quote: QuoteId,
    total: Money,
    was: Money,
  }),
});

export const editOrder = defineFunction({
  ...writes,
  description: unconfirmed(
    "Changes an order's products as migros::order::preview-edit quoted, at that total. Changes what is charged, so it runs only after a person allowed this very call in approval-gate, and refuses with Changed when the total moved."
  ),
  error: Spending,
  approvalDescribe: describeId({ id: "migros::order::edit" }),
  id: "migros::order::edit",
  refuses: UNCONFIRMED,
  onBehalf: "spends",
  input: Schema.Struct({
    account: spendingAccount,
    changes: Schema.Array(EditLine),
    currency: Currency,
    order: Id,
    quote: QuoteId,
    total: Money.annotate({
      description: "The new total from migros::order::preview-edit.",
    }),
  }),
  output: OrderDetail,
});

/** What the person approving a placing reads; approval-gate calls it. It changes nothing. */
export const describePlaceOrder = describeContract(placeOrder);
/** What the person approving a move to another slot reads. */
export const describeReslotOrder = describeContract(reslotOrder);
/** What the person approving a change to an order reads. */
export const describeEditOrder = describeContract(editOrder);

export const describeCancelOrder = describeContract(cancelOrder);
