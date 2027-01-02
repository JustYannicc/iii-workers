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
import { takesOnly } from "person-approval/line";

import {
  Address,
  account,
  Currency,
  Day,
  Failure,
  Id,
  Line,
  Money,
  onePlace,
  optional,
  readOnly,
  Slot,
  SlotId,
  spendingAccount,
  SwissTime,
  writes,
  Zip,
  NotOffered,
  UNCONFIRMED,
  unconfirmed,
} from "./shapes.ts";
import { Cart } from "./shop.ts";

export { NeedsPersonApproval } from "person-approval/contract";

export const listAddresses = defineFunction({
  title: "List delivery addresses",
  ...readOnly,
  description:
    "Lists the account's addresses in the shop; `default` marks the one deliveries go to.",
  error: Failure,
  id: "migros::address::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ addresses: Schema.Array(Address) }),
});

export const SlotQuery = Schema.Struct({
  account,
  address: optional(
    Id,
    "The address id, from migros::address::list; the account's default address unless given."
  ),
  days: optional(
    Schema.Int.check(Schema.isBetween({ maximum: 14, minimum: 1 })),
    "How many days from `from`; 7 unless given."
  ),
  from: optional(Day, "First day, YYYY-MM-DD; today unless given."),
  zip: optional(
    Zip,
    "A postcode, in place of an address. Without `account` it is asked as any visitor, with no account needed."
  ),
}).check(onePlace);
export type SlotQuery = typeof SlotQuery.Type;

export const listSlots = defineFunction({
  title: "List delivery slots",
  ...readOnly,
  description:
    "Lists the delivery slots the shop offers for an address, or for a postcode without an account. The fee comes only where the shop names one. The shop's pages let a person pick any slot it lists; whether it also lists full ones has not been seen, so call none of them free.",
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
  end: SwissTime,
  id: SlotId,
  start: SwissTime,
});

/** Everything a placing commits to. A person approves exactly this. */
export const Quote = Schema.Struct({
  address: Schema.optionalKey(
    Schema.Struct({ id: Id, label: Address.fields.label })
  ),
  currency: Currency,
  fees: Money,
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
  title: "Price the cart for checkout",
  ...readOnly,
  description:
    "Prices the cart for checkout in one slot and returns a quote: the lines, slot, address, the saved payment method's kind, fees and total. Changes nothing; once its route is confirmed the quote goes to migros::checkout::place, which refuses with NotOffered until then.",
  error: Failure,
  id: "migros::checkout::prepare",
  input: Schema.Struct({
    account,
    address: optional(
      Id,
      "The address id; the account's default unless given."
    ),
    slot: SlotId.annotate({ description: "A slot from migros::slot::list." }),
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
  "delivered",
  "cancelled",
  "rejected",
]);
export type OrderState = typeof OrderState.Type;

/** The states of an order still to be delivered. */
export const OPEN_STATES: ReadonlySet<OrderState> = new Set<OrderState>([
  "placed",
  "in-preparation",
  "on-the-way",
]);

export const placeOrder = defineFunction({
  title: "Place the order (not offered)",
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
  input: takesOnly(
    Schema.Struct({ account: spendingAccount, ...Quote.fields })
  ),
  output: Schema.Struct({ order: Id, state: OrderState, total: Money }),
});

export const Order = Schema.Struct({
  delivery: Schema.Struct({ end: SwissTime, start: SwissTime }).annotate({
    description: "When it is or was to be delivered.",
  }),
  id: Id.annotate({ description: "What the other functions take." }),
  number: Schema.String.annotate({
    description:
      "The order number the shop shows the person. Name an order to them by it, never by its id.",
  }),
  state: OrderState,
  total: Money.annotate({
    description:
      "The order's total in centimes. It can still change until the order is packed, as with what is sold by weight.",
  }),
});
export type Order = typeof Order.Type;

export const OrderLine = Schema.Struct({
  delivered: optional(
    Schema.Finite,
    "How many came; only once the order is packed."
  ),
  name: Schema.String,
  price: optional(
    Money,
    "The price the shop's order page shows beside it, in centimes; whether for one or for all of them has not been seen."
  ),
  product: optional(
    Id,
    "The shop's number for it. It may not be the id migros::product::search gives: look the product up by its name."
  ),
  quantity: optional(Schema.Finite, "How many were ordered."),
  total: optional(
    Money,
    "What it came to, in centimes; only once the order is packed."
  ),
});
export type OrderLine = typeof OrderLine.Type;

export const OrderDetail = Schema.Struct({
  ...Order.fields,
  address: Schema.optionalKey(Schema.String),
  cancellable: Schema.Boolean.annotate({
    description:
      "Whether the shop still lets the person cancel it. Until when, it does not say.",
  }),
  fee: optional(Money, "What its delivery costs, in centimes."),
  lines: Schema.Array(OrderLine),
  placed: optional(Schema.String, "When it was placed, as the shop writes it."),
});
export type OrderDetail = typeof OrderDetail.Type;

export const listOrders = defineFunction({
  title: "List your orders",
  ...readOnly,
  description:
    "Lists the account's orders, in the order the shop's own page has them: number, state, when each is delivered, and total. When `mayHaveMore` is true the shop has orders that are not here: never say there is none without saying how many were looked at. Whether one can still be cancelled is in migros::order::view.",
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
      "Only orders still to be delivered, looked for among the first 30 orders of the shop's page."
    ),
  }),
  output: Schema.Struct({
    looked: Schema.Int.annotate({
      description: "How many of the account's orders were looked at for this.",
    }),
    mayHaveMore: Schema.Boolean.annotate({
      description:
        "true when the shop has more orders than these: some were not looked at, or `limit` left some out.",
    }),
    orders: Schema.Array(Order),
  }),
});

export const viewOrder = defineFunction({
  title: "Show an order",
  ...readOnly,
  description:
    "Reads one order with its lines, address, delivery fee and whether it can still be cancelled.",
  error: Failure,
  id: "migros::order::view",
  input: Schema.Struct({
    account,
    order: Id.annotate({
      description:
        "The order's `id` from migros::order::list, not its order number.",
    }),
  }),
  output: OrderDetail,
});

export const reorder = defineFunction({
  title: "Order the same again (not offered)",
  onBehalf: "nobody_else",
  ...writes,
  description: unconfirmed(
    "Puts every product of a past order in the cart, adding to what is there. Returns the cart."
  ),
  error: Schema.Union([Failure, NotOffered]),
  id: "migros::order::reorder",
  refuses: UNCONFIRMED,
  input: takesOnly(Schema.Struct({ account, order: Id })),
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
  title: "Cancel an order (not offered)",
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
  input: takesOnly(
    Schema.Struct({
      account: spendingAccount,
      currency: Currency,
      order: Id,
      total: Money.annotate({
        description:
          "The order's total from migros::order::view, which the shop refunds.",
      }),
    })
  ),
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
  title: "Price another delivery slot",
  ...readOnly,
  description:
    "Prices moving an order that can still be changed to another slot, without moving it, and offers a quote: the new slot, its fee and the new total. Fails with NeedsAnotherRoute for now: how the shop prices a move is not known. Once its route is confirmed the quote goes to migros::order::reslot, which refuses with NotOffered until then.",
  error: OrderError,
  id: "migros::order::preview-reslot",
  input: Schema.Struct({ account, order: Id, slot: SlotId }),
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
  title: "Move an order (not offered)",
  ...writes,
  description: unconfirmed(
    "Moves an order to the slot migros::order::preview-reslot quoted, at that fee and total. The fee may change what is charged, so it runs only after a person allowed this very call in approval-gate, and refuses with Changed when the slot or fee moved."
  ),
  error: Spending,
  approvalDescribe: describeId({ id: "migros::order::reslot" }),
  id: "migros::order::reslot",
  refuses: UNCONFIRMED,
  onBehalf: "spends",
  input: takesOnly(
    Schema.Struct({
      account: spendingAccount,
      currency: Currency,
      fee: Money,
      order: Id,
      quote: QuoteId,
      slot: BookedSlot,
      total: Money,
    })
  ),
  output: Order,
});

export const EditLine = Schema.Struct({
  product: Id,
  quantity: Schema.Int.check(Schema.isBetween({ maximum: 99, minimum: 0 })),
});

export const previewEdit = defineFunction({
  title: "Price changes to an order",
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
  title: "Change an order (not offered)",
  ...writes,
  description: unconfirmed(
    "Changes an order's products as migros::order::preview-edit quoted, at that total. Changes what is charged, so it runs only after a person allowed this very call in approval-gate, and refuses with Changed when the total moved."
  ),
  error: Spending,
  approvalDescribe: describeId({ id: "migros::order::edit" }),
  id: "migros::order::edit",
  refuses: UNCONFIRMED,
  onBehalf: "spends",
  input: takesOnly(
    Schema.Struct({
      account: spendingAccount,
      changes: Schema.Array(EditLine),
      currency: Currency,
      order: Id,
      quote: QuoteId,
      total: Money.annotate({
        description: "The new total from migros::order::preview-edit.",
      }),
    })
  ),
  output: OrderDetail,
});

/** What the person approving a placing reads; approval-gate calls it. It changes nothing. */
export const describePlaceOrder = describeContract(placeOrder);
/** What the person approving a move to another slot reads. */
export const describeReslotOrder = describeContract(reslotOrder);
/** What the person approving a change to an order reads. */
export const describeEditOrder = describeContract(editOrder);

export const describeCancelOrder = describeContract(cancelOrder);
