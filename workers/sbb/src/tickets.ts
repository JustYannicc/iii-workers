// The person's tickets, passes and subscriptions, and a ticket's PDF.
import { Clock, DateTime, Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { ask, Id, language } from "./ask.ts";
import { listTickets, NoDocument, ticketDocument } from "./contracts.ts";
import type { Ticket } from "./contracts.ts";
import { classOf, nameOf, Named, Period } from "./wire.ts";

const Tag = Schema.NullOr(
  Schema.Literals(["CANCELLED", "CURRENT", "EXPIRED", "FUTURE", "UNDEFINED"])
);
const Count = Schema.NullOr(Schema.Int);

const WireOrder = Schema.Struct({
  __typename: Schema.Literal("OrderSummary"),
  activationDetails: Schema.NullOr(
    Schema.Struct({ remainingCount: Count, totalCount: Count })
  ),
  description: Schema.String,
  externalId: Id,
  fullyRefundedItemCount: Count,
  partiallyRefundedItemCount: Count,
  passengers: Schema.Array(Named),
  price: Schema.NullOr(
    Schema.Struct({ amount: Schema.Finite, currency: Schema.String })
  ),
  purchaseDate: Period.fields.from,
  route: Schema.NullOr(
    Schema.Struct({
      departure: Schema.NullOr(Schema.String),
      destination: Schema.NullOr(Schema.String),
      via: Schema.Array(Schema.String),
    })
  ),
  totalItemCount: Count,
  validity: Schema.NullOr(Period),
  validityTag: Tag,
});

const WireSubscription = Schema.Struct({
  __typename: Schema.Literal("ContractSubscriptionOrder"),
  description: Schema.String,
  id: Id,
  status: Schema.NullOr(Schema.String),
  ticketClass: Schema.NullOr(Schema.String),
  validity: Schema.NullOr(Period),
  validityTag: Tag,
});

const Orders = Schema.Struct({
  ordersAndSubscriptionsSummary: Schema.Array(
    Schema.Union([WireOrder, WireSubscription])
  ),
});

const STATES = {
  CANCELLED: "cancelled",
  CURRENT: "valid",
  EXPIRED: "expired",
  FUTURE: "upcoming",
  UNDEFINED: null,
} as const;

const stateOf = (tag: typeof Tag.Type) => (tag === null ? null : STATES[tag]);

/**
 * A contract SBB blocked is blocked, whatever its dates say. Only one that is active is valid by them,
 * or will be; of any other standing SBB does not say whether it can be travelled with.
 */
const contractState = ({
  status,
  validityTag,
}: typeof WireSubscription.Type) => {
  if (status === "LOCKED") {
    return "blocked" as const;
  }
  const state = stateOf(validityTag);
  return (state === "valid" || state === "upcoming") && status !== "ACTIVE"
    ? null
    : state;
};

/** The days of a ticket whose travel days are activated one by one; null for any other ticket. */
const travelDaysOf = ({ activationDetails: days }: typeof WireOrder.Type) =>
  days === null ? null : { left: days.remainingCount, total: days.totalCount };

/** How much of an order SBB paid back, by its own counts; null where it gives none. */
const refundedOf = ({
  fullyRefundedItemCount: whole,
  partiallyRefundedItemCount: part,
  totalItemCount: all,
}: typeof WireOrder.Type) => {
  if (whole === null || part === null || all === null || all === 0) {
    return null;
  }
  if (whole >= all) {
    return "all" as const;
  }
  return whole + part > 0 ? ("part" as const) : ("none" as const);
};

/**
 * A refund makes a ticket invalid, whatever its dates say, and one whose days have to be activated
 * first is not valid by them alone.
 */
const orderState = (wire: typeof WireOrder.Type) => {
  if (refundedOf(wire) === "all") {
    return "cancelled" as const;
  }
  const state = stateOf(wire.validityTag);
  return state === "valid" && travelDaysOf(wire) !== null ? null : state;
};

const toTicket = (
  wire: typeof WireOrder.Type | typeof WireSubscription.Type
): typeof Ticket.Type => {
  const shared = {
    product: wire.description,
    valid_from: wire.validity?.from ?? null,
    valid_until: wire.validity?.to ?? null,
  };
  const travellers =
    wire.__typename === "OrderSummary"
      ? wire.passengers.map(nameOf).filter((name) => name !== "")
      : [];
  return wire.__typename === "OrderSummary"
    ? {
        ...shared,
        bought: wire.purchaseDate,
        class: null,
        contract_status: null,
        from: wire.route?.departure ?? null,
        id: wire.externalId,
        kind: "order",
        price: wire.price,
        refunded: refundedOf(wire),
        state: orderState(wire),
        to: wire.route?.destination ?? null,
        travel_days: travelDaysOf(wire),
        travellers,
        unnamed_passengers: wire.passengers.length - travellers.length,
        via: wire.route?.via ?? [],
      }
    : {
        ...shared,
        bought: null,
        class: classOf(wire.ticketClass),
        contract_status: wire.status,
        from: null,
        id: wire.id,
        kind: "subscription",
        price: null,
        refunded: null,
        state: contractState(wire),
        to: null,
        travel_days: null,
        travellers: [],
        via: [],
      };
};

const SWISS = "Europe/Zurich";

/** The first moment of a day in Switzerland, `days` after it. */
const startOf = (day: DateTime.Zoned, days = 0) =>
  DateTime.startOf(DateTime.add(day, { days }), "day");

const swissDay = (day: string) =>
  DateTime.makeZonedUnsafe(`${day}T00:00:00`, {
    adjustForTimeZone: true,
    timeZone: SWISS,
  });

/**
 * The days asked for, as the site's page asks: a year back and 90 days ahead when none is given. One
 * given alone moves the other along, so that the period never ends before it begins.
 */
const periodOf = (from: string | undefined, to: string | undefined) =>
  Effect.gen(function* period() {
    const today = DateTime.makeZonedUnsafe(yield* Clock.currentTimeMillis, {
      timeZone: SWISS,
    });
    const last = to === undefined ? undefined : swissDay(to);
    const first =
      from === undefined
        ? startOf(
            DateTime.subtract(DateTime.min(today, last ?? today), { years: 1 })
          )
        : swissDay(from);
    // Through the last millisecond of the last day.
    const end =
      last === undefined
        ? startOf(DateTime.max(today, first), 91)
        : startOf(last, 1);
    return {
      from: DateTime.formatIso(first),
      to: DateTime.formatIso(DateTime.subtract(end, { milliseconds: 1 })),
    };
  });

export const listTicketsLive = implement(listTickets, ({ account, from, to }) =>
  Effect.gen(function* list() {
    const log = yield* EvlogLogger;
    const period = yield* periodOf(from, to);
    const { ordersAndSubscriptionsSummary: found } = yield* ask(
      "Orders",
      Orders,
      account,
      {
        filter: { ...period, sortBy: "TRAVEL_TIME" },
        language: yield* language,
      }
    );
    log.set({ sbb: { tickets: found.length } });
    return { searched_period: period, tickets: found.map(toTicket) };
  })
);

const Pdf = Schema.NullOr(
  Schema.Struct({
    pdfTicket: Schema.NullOr(Schema.Struct({ id: Schema.NullOr(Id) })),
  })
);
const WithPdf = Schema.NullOr(
  Schema.Array(
    Schema.Struct({
      documents: Pdf,
      refundStatus: Schema.NullOr(Schema.String),
    })
  )
);

const OrderDocuments = Schema.Struct({
  orderDetail: Schema.NullOr(
    Schema.Struct({
      abos: Schema.NullOr(
        Schema.Array(
          Schema.Struct({
            documents: Schema.NullOr(
              Schema.Struct({
                receipts: Schema.NullOr(
                  Schema.Array(Schema.Struct({ id: Id, type: Schema.String }))
                ),
              })
            ),
          })
        )
      ),
      activationDetails: Schema.NullOr(Schema.Struct({ totalCount: Count })),
      groupReservations: WithPdf,
      reservations: WithPdf,
      tickets: WithPdf,
    })
  ),
});
type Order = NonNullable<typeof OrderDocuments.Type.orderDetail>;

/** The receipt for what was paid; SBB's other kind stands in for a card that is still to come. */
const PURCHASE = "KAUF_BELEG";

/** The PDFs of an order's items, and whether SBB marks the item as refunded or the like. */
const printedOf = (order: Order) =>
  [order.tickets, order.reservations, order.groupReservations].flatMap(
    (items) =>
      (items ?? []).flatMap(({ documents, refundStatus }) => {
        const id = documents?.pdfTicket?.id ?? null;
        return id === null ? [] : [{ id, refunded: refundStatus !== null }];
      })
  );

const purchasesOf = (order: Order) =>
  (order.abos ?? []).flatMap(({ documents }) =>
    (documents?.receipts ?? []).filter(({ type }) => type === PURCHASE)
  );

/**
 * The ids of what the site's page offers to download for an order, or why there are none. Its page for
 * one item offers no PDF once any of it was refunded, and calls the one of an order with a number of
 * travel days to activate a sales receipt. One file can be for several items: it is given while one of
 * them is left.
 */
const documentsOf = (order: Order, kind: "receipt" | "ticket") => {
  const printed = printedOf(order);
  const usable = printed.filter(({ refunded }) => !refunded);
  const receiptOnly = (order.activationDetails?.totalCount ?? 0) > 0;
  const found =
    kind === "ticket"
      ? usable.filter(() => !receiptOnly)
      : [...purchasesOf(order), ...usable.filter(() => receiptOnly)];
  const ids = [...new Set(found.map(({ id }) => id))];
  if (ids.length > 0 || kind === "receipt" || printed.length === 0) {
    return { ids, why: "none_offered" as const };
  }
  return {
    ids,
    why:
      usable.length === 0 ? ("refunded" as const) : ("activate_first" as const),
  };
};

const Printed = Schema.Struct({
  orderReceiptDocuments: Schema.NonEmptyArray(
    Schema.Struct({
      __typename: Schema.Literal("PrintableReceipt"),
      mimeType: Schema.String,
      printData: Schema.String.check(
        Schema.isPattern(/^[A-Za-z0-9+/]+={0,2}$/u)
      ),
    })
  ),
});

/** SBB says PDF; for any other word the site's page takes it for a file of no known type. */
const typeOf = (mimeType: string) =>
  mimeType === "PDF" ? "application/pdf" : "application/octet-stream";

export const ticketDocumentLive = implement(
  ticketDocument,
  ({ account, id, kind = "ticket" }) =>
    Effect.gen(function* document() {
      const spoken = yield* language;
      const { orderDetail } = yield* ask(
        "OrderDocuments",
        OrderDocuments,
        account,
        { externalId: id, language: spoken }
      );
      if (orderDetail === null) {
        return yield* new NoDocument({ id, kind, why: "unknown_order" });
      }
      const { ids: referencedIds, why } = documentsOf(orderDetail, kind);
      if (referencedIds.length === 0) {
        return yield* new NoDocument({ id, kind, why });
      }
      const { orderReceiptDocuments } = yield* ask(
        "Documents",
        Printed,
        account,
        { language: spoken, referencedIds }
      );
      return {
        documents: orderReceiptDocuments.map(({ mimeType, printData }) => ({
          base64: printData,
          content_type: typeOf(mimeType),
        })),
      };
    })
);
