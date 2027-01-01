// Orders once placed. An order can be changed while the shop still allows
// it; each change reads the order first and refuses with OrderLocked once it is past that. A
// change that moves money (cancelling, moving to another slot, changing the products) goes to the
// shop as the request the person approved, its total and what it changes bound to the arguments
// they approved (src/migros/approved.ts). Until their routes are confirmed against the shop those
// and reorder refuse (src/functions.ts), their code waiting here as `<name>OnceConfirmed`.
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import type { PersonApproved } from "person-approval";

import { addAll } from "./cart.ts";
import {
  CHF,
  OPEN_STATES,
  Changed,
  editOrder,
  listOrders,
  OrderLocked,
  previewEdit,
  previewReslot,
  reslotOrder,
  ShopRefused,
  viewOrder,
} from "./contracts.ts";
import type { cancelOrder, Order, reorder } from "./contracts.ts";
import { approvedRequest, askApproved } from "./migros/approved.ts";
import { ask, noteOn } from "./migros/client.ts";
import {
  booked,
  toLine,
  toOrder,
  toOrderDetail,
  WireLine,
  WireOrder,
  WireOrderDetail,
  WireOrders,
} from "./migros/delivery.ts";
import { routes, spends } from "./migros/routes.ts";
import { centimes, Price } from "./migros/wire.ts";
import { offer } from "./quotes.ts";
import type { ShopRequest } from "./route.ts";
import { slotsAt } from "./slots.ts";

const note = noteOn("order");

/** Every page takes its turn at the shop, so a search for open orders ends after these. */
const MOST_PAGES_FOR_OPEN = 3;

/**
 * The account's first `limit` orders, or the first `limit` open ones, page by page as the shop's own
 * page asks for them. A page that brings no order not read yet ends it, however many the shop says
 * there are. Says how many orders were looked at, and whether the shop has any not told here.
 */
const readOrders = (
  account: string | undefined,
  { limit, open }: { readonly limit: number; readonly open: boolean }
) =>
  Effect.gen(function* readingOrders() {
    const found = new Map<string, Order>();
    const wanted = () =>
      [...found.values()].filter(
        ({ state }) => !open || OPEN_STATES.has(state)
      );
    let unread = true;
    let goesOn = true;
    for (let page = 0; goesOn && wanted().length < limit; page += 1) {
      const { orders, size } = yield* ask(
        routes.orders(account, page),
        WireOrders
      );
      const before = found.size;
      for (const order of orders.map(toOrder)) {
        found.set(order.id, order);
      }
      unread = found.size < size;
      goesOn =
        unread &&
        found.size > before &&
        (!open || page + 1 < MOST_PAGES_FOR_OPEN);
    }
    const orders = wanted();
    return {
      looked: found.size,
      mayHaveMore: unread || orders.length > limit,
      orders: orders.slice(0, limit),
    };
  });

/** The account's first `limit` orders, for the watch. */
export const ordersOf = (account: string | undefined, limit: number) =>
  readOrders(account, { limit, open: false }).pipe(
    Effect.map(({ orders }) => orders)
  );

export const listOrdersLive = implement(
  listOrders,
  ({ account, limit = 10, open = false }) =>
    readOrders(account, { limit, open }).pipe(
      Effect.tap(({ looked, orders }) =>
        note({ listed: orders.length, looked })
      )
    )
);

const readOrder = (request: ShopRequest, id: string) =>
  ask(request, WireOrderDetail, { id, what: "order" });

export const viewOrderLive = implement(viewOrder, ({ account, order }) =>
  note({ id: order }).pipe(
    Effect.andThen(readOrder(routes.order(account, order), order)),
    Effect.map(toOrderDetail)
  )
);

export const reorderOnceConfirmed = ({
  account,
  order,
}: typeof reorder.input.Type) =>
  Effect.gen(function* reordering() {
    const { lines } = toOrderDetail(
      yield* readOrder(routes.order(account, order), order)
    );
    yield* note({ id: order, reordered: lines.length });
    return yield* addAll(
      account,
      lines.flatMap(({ product, quantity }) =>
        product === undefined || quantity === undefined
          ? []
          : [{ product, quantity }]
      )
    );
  });

/**
 * The order, if it can still be changed; OrderLocked if not. The shop says of an order only whether
 * it can be cancelled, which stands here for every change.
 */
const changeable = (account: string | undefined, id: string) =>
  Effect.gen(function* checkChangeable() {
    const wire = yield* readOrder(routes.orderToChange(account, id), id);
    const order = toOrderDetail(wire);
    if (!order.cancellable) {
      return yield* new OrderLocked({ order: id, state: order.state });
    }
    return { ...order, zip: wire.destination?.zipCode };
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

/** Moving an order: the slot, its fee, and what the order then costs. */
const reslotPrice = (
  account: string | undefined,
  order: string,
  slot: string
) =>
  Effect.gen(function* pricingReslot() {
    const { fee, total, zip } = yield* changeable(account, order);
    const slots = zip === undefined ? [] : yield* slotsAt(account, String(zip));
    const target = slots.find((each) => each.id === slot);
    if (target === undefined) {
      return yield* new Changed({
        detail: `slot ${slot} is not free`,
        what: ["slot"],
      });
    }
    // A fee the shop does not name is not known to be none.
    if (fee === undefined || target.fee === undefined) {
      return yield* new Changed({
        detail: "the shop does not name both slots' fees",
        what: ["total"],
      });
    }
    return {
      currency: CHF,
      fee: target.fee,
      order,
      slot: booked(slot, target),
      total: total - fee + target.fee,
      was: total,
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
