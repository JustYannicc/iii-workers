// Addresses, slots and orders once placed. An order can be changed while the shop still allows
// it; each change reads the order first and refuses with OrderLocked once it is past that. A
// change that moves money (cancelling, moving to another slot, changing the products) goes to the
// shop as the request the person approved, its total and what it changes bound to the arguments
// they approved (src/migros/approved.ts). Until their routes are confirmed against the shop those
// and reorder refuse (src/functions.ts), their code waiting here as `<name>OnceConfirmed`.
import { DateTime, Duration, Effect, Schema } from "effect";
import { implement } from "iii-effect";
import type { PersonApproved } from "person-approval";

import { addAll } from "./cart.ts";
import {
  CHF,
  OPEN_STATES,
  Changed,
  editOrder,
  listAddresses,
  listOrders,
  listSlots,
  OrderLocked,
  previewEdit,
  previewReslot,
  reslotOrder,
  ShopRefused,
  viewOrder,
} from "./contracts.ts";
import type { SlotKind, SlotQuery, cancelOrder, reorder } from "./contracts.ts";
import { approvedRequest, askApproved } from "./migros/approved.ts";
import { ask, noteOn } from "./migros/client.ts";
import { routes, spends } from "./migros/routes.ts";
import {
  booked,
  centimes,
  Price,
  toAddress,
  toLine,
  toOrder,
  toSlot,
  WireAddress,
  WireLine,
  WireOrder,
  WireOrderDetail,
  WireSlot,
} from "./migros/wire.ts";
import { offer } from "./quotes.ts";

const note = noteOn("order");

export const addressesOf = (account: string | undefined) =>
  ask(routes.addresses(account), Schema.Array(WireAddress)).pipe(
    Effect.map((addresses) => addresses.map(toAddress))
  );

export const listAddressesLive = implement(listAddresses, ({ account }) =>
  addressesOf(account).pipe(Effect.map((addresses) => ({ addresses })))
);

const today = DateTime.now.pipe(
  Effect.map((now) => DateTime.formatIsoDateUtc(now))
);

/** The address a delivery goes to: the one named, else the account's default. */
export const deliveryAddress = (
  account: string | undefined,
  given: string | undefined
) =>
  given === undefined
    ? addressesOf(account).pipe(
        Effect.map(
          (addresses) =>
            (addresses.find((address) => address.default) ?? addresses[0])?.id
        )
      )
    : Effect.succeed(given);

export const slotsOf = (query: SlotQuery) =>
  Effect.gen(function* findSlots() {
    const address =
      query.kind === "delivery"
        ? yield* deliveryAddress(query.account, query.address)
        : undefined;
    const slots = yield* ask(
      routes.slots(query.account, {
        addressId: address,
        days: query.days ?? 7,
        from: query.from ?? (yield* today),
        serviceType: query.kind === "pickup" ? "PICKUP" : "DELIVERY",
      }),
      Schema.Array(WireSlot)
    );
    return slots.map(toSlot);
  });

export const listSlotsLive = implement(listSlots, (query) =>
  slotsOf(query).pipe(
    Effect.tap((slots) =>
      note({
        free: slots.filter((slot) => slot.available).length,
        kind: query.kind,
      })
    ),
    Effect.map((slots) => ({ slots }))
  )
);

export const ordersOf = (
  account: string | undefined,
  limit = 10,
  open = false
) =>
  ask(routes.orders(account, { limit }), Schema.Array(WireOrder)).pipe(
    Effect.map((orders) =>
      orders
        .map(toOrder)
        .filter((order) => !open || OPEN_STATES.has(order.state))
    )
  );

export const listOrdersLive = implement(
  listOrders,
  ({ account, limit, open }) =>
    ordersOf(account, limit, open).pipe(
      Effect.tap((orders) => note({ listed: orders.length })),
      Effect.map((orders) => ({ orders }))
    )
);

const toOrderDetail = (wire: typeof WireOrderDetail.Type) => ({
  ...toOrder(wire),
  ...(wire.address === undefined
    ? {}
    : { address: toAddress(wire.address).label }),
  lines: wire.lines.map(toLine),
});

const readOrder = (account: string | undefined, id: string) =>
  ask(routes.order(account, id), WireOrderDetail, { id, what: "order" }).pipe(
    Effect.map(toOrderDetail)
  );

export const viewOrderLive = implement(viewOrder, ({ account, order }) =>
  note({ id: order }).pipe(Effect.andThen(readOrder(account, order)))
);

export const reorderOnceConfirmed = ({
  account,
  order,
}: typeof reorder.input.Type) =>
  Effect.gen(function* reordering() {
    const detail = yield* readOrder(account, order);
    yield* note({ id: order, reordered: detail.lines.length });
    return yield* addAll(
      account,
      detail.lines.map((line) => ({
        product: line.product,
        quantity: line.quantity,
      }))
    );
  });

/** The order, if it can still be changed; OrderLocked if not. */
const changeable = (account: string | undefined, id: string) =>
  Effect.gen(function* checkChangeable() {
    const order = yield* readOrder(account, id);
    const now = yield* DateTime.now;
    const passed =
      order.changeableUntil !== undefined &&
      DateTime.isGreaterThan(now, DateTime.makeUnsafe(order.changeableUntil));
    if (order.state !== "placed" || passed) {
      return yield* new OrderLocked({ order: id, state: order.state });
    }
    return order;
  });

/** A 409 the shop answers when what was asked no longer holds. */
const conflicts = <A, E, R>(
  effect: Effect.Effect<A, E | ShopRefused, R>,
  what: Changed["what"]
) =>
  effect.pipe(
    Effect.catchIf(
      (failure): failure is ShopRefused =>
        failure instanceof ShopRefused && failure.status === 409,
      (refused) => Effect.fail(new Changed({ detail: refused.reason, what }))
    )
  );

/**
 * Cancelling, once the person approved this very call (`proof`): refuse when the order's total
 * moved, then send the request the person approved. Served once the route is confirmed; until
 * then the contract refuses (README, "Confirming a route").
 */
export const cancelOrderOnceConfirmed = (
  input: typeof cancelOrder.input.Type,
  proof: PersonApproved<typeof cancelOrder>
) =>
  Effect.gen(function* cancelling() {
    const { account, order, total } = input;
    const current = yield* changeable(account, order);
    yield* note({ cancel: order });
    if (current.total !== total) {
      return yield* new Changed({
        detail: `the order's total is now ${current.total} centimes, not ${total}`,
        what: ["total"],
      });
    }
    const answer = yield* conflicts(
      askApproved(
        proof,
        approvedRequest(spends.cancel(order), input),
        WireOrder,
        { id: order, what: "order" }
      ),
      ["total"]
    );
    return toOrder(answer);
  });

/**
 * A free slot of the order's kind, by its id: looked for in the two weeks from a week before the
 * order's own slot, never before today.
 */
const freeSlot = (
  account: string | undefined,
  current: {
    readonly kind: SlotKind;
    readonly slot: { readonly start: string };
  },
  slot: string
) =>
  Effect.gen(function* findSlot() {
    const weekBefore = DateTime.subtractDuration(
      DateTime.makeUnsafe(current.slot.start),
      Duration.days(7)
    );
    const now = yield* DateTime.now;
    const from = DateTime.isGreaterThan(weekBefore, now) ? weekBefore : now;
    const slots = yield* slotsOf({
      ...(account === undefined ? {} : { account }),
      days: 14,
      from: DateTime.formatIsoDateUtc(from),
      kind: current.kind,
    });
    const found = slots.find((each) => each.id === slot);
    if (found === undefined || !found.available) {
      return yield* new Changed({
        detail: `slot ${slot} is not free`,
        what: ["slot"],
      });
    }
    return found;
  });

/** Moving an order: the slot, its fee, and what the order then costs. */
const reslotPrice = (
  account: string | undefined,
  order: string,
  slot: string
) =>
  Effect.gen(function* pricingReslot() {
    const current = yield* changeable(account, order);
    const target = yield* freeSlot(account, current, slot);
    return {
      currency: CHF,
      fee: target.fee,
      order,
      slot: booked(target),
      total: current.total - current.fee + target.fee,
      was: current.total,
    };
  });

export const previewReslotLive = implement(
  previewReslot,
  ({ account, order, slot }) =>
    Effect.gen(function* previewingReslot() {
      const priced = yield* reslotPrice(account, order, slot);
      const { was: _, ...shown } = priced;
      const offered = yield* offer({
        account,
        function: reslotOrder.id,
        shown,
        total: priced.total,
      });
      yield* note({ id: order, reslot: slot, total: priced.total });
      return { ...priced, ...offered };
    }).pipe(
      Effect.catchTag("Changed", (changed) =>
        Effect.fail(new ShopRefused({ reason: changed.detail, status: 409 }))
      )
    )
);

/** The quote a move spends, as quotes.spend compares it: the call's arguments but the account. */
const reslotQuote = (input: typeof reslotOrder.input.Type) => {
  const { account: _, ...shown } = input;
  return shown;
};

/**
 * Moving an order, once the person approved this very call and its quote is spent (`approval`,
 * from quotes.spend with reslotSpend). Served once the route is confirmed.
 */
export const reslotOrderOnceConfirmed = (
  input: typeof reslotOrder.input.Type,
  approval: PersonApproved<typeof reslotOrder>
) =>
  Effect.gen(function* reslotting() {
    const { account } = input;
    const now = yield* reslotPrice(account, input.order, input.slot.id);
    if (now.fee !== input.fee || now.total !== input.total) {
      return yield* new Changed({
        detail: `the fee is now ${now.fee} centimes and the total ${now.total}`,
        what: ["total"],
      });
    }
    yield* note({ id: input.order, reslot: input.slot.id });
    const answer = yield* conflicts(
      askApproved(
        approval,
        approvedRequest(spends.reslot(input.order), {
          ...input,
          bound: { slotId: input.slot.id },
        }),
        WireOrder,
        { id: input.order, what: "order" }
      ),
      ["slot"]
    );
    return toOrder(answer);
  });

const RESLOT_PARTS = {
  currency: "total",
  fee: "total",
  order: "slot",
  quote: "slot",
  slot: "slot",
  total: "total",
} as const;

const EDIT_PARTS = {
  changes: "cart",
  order: "cart",
  quote: "cart",
  total: "total",
} as const;

const Preview = Schema.Struct({
  lines: Schema.Array(WireLine),
  previousTotal: Price,
  total: Price,
});

const previewOf = (
  account: string | undefined,
  order: string,
  changes: readonly { readonly product: string; readonly quantity: number }[]
) =>
  ask(
    routes.previewItems(
      account,
      order,
      changes.map((change) => ({
        id: change.product,
        quantity: change.quantity,
      }))
    ),
    Preview
  ).pipe(
    Effect.map((preview) => ({
      lines: preview.lines.map(toLine),
      total: centimes(preview.total),
      was: centimes(preview.previousTotal),
    }))
  );

export const previewEditLive = implement(
  previewEdit,
  ({ account, changes, order }) =>
    Effect.gen(function* previewing() {
      yield* changeable(account, order);
      const preview = yield* previewOf(account, order, changes);
      const offered = yield* offer({
        account,
        function: editOrder.id,
        shown: { changes, order, total: preview.total },
        total: preview.total,
      });
      yield* note({ id: order, total: preview.total, was: preview.was });
      return {
        ...preview,
        ...offered,
        changes,
        currency: CHF,
        order,
      };
    })
);

/** The quote a change spends, as quotes.spend compares it. */
const editQuote = ({
  changes,
  order,
  quote,
  total,
}: typeof editOrder.input.Type) => ({ changes, order, quote, total });

/** What quotes.spend compares for a move: the quote it was given, and the part each field is. */
export const reslotSpend = { parts: RESLOT_PARTS, shown: reslotQuote };

/** What quotes.spend compares for a change: the quote it was given, and the part each field is. */
export const editSpend = { parts: EDIT_PARTS, shown: editQuote };

/**
 * Changing an order's products, once the person approved this very call and its quote is spent
 * (`approval`, from quotes.spend with editSpend). Served once the route is
 * confirmed.
 */
export const editOrderOnceConfirmed = (
  input: typeof editOrder.input.Type,
  approval: PersonApproved<typeof editOrder>
) =>
  Effect.gen(function* editing() {
    const { account, changes, order, total } = input;
    yield* changeable(account, order);
    const preview = yield* previewOf(account, order, changes);
    yield* note({ expected: total, id: order, total: preview.total });
    if (preview.total !== total) {
      return yield* new Changed({
        detail: `the new total is ${preview.total} centimes, not ${total}`,
        what: ["total"],
      });
    }
    // The shop answers with the changed order: no need to read it again.
    const items = changes.map((change) => ({
      id: change.product,
      quantity: change.quantity,
    }));
    const edited = yield* conflicts(
      askApproved(
        approval,
        approvedRequest(spends.setItems(order), { ...input, bound: { items } }),
        WireOrderDetail,
        { id: order, what: "order" }
      ),
      ["total"]
    );
    return toOrderDetail(edited);
  });
