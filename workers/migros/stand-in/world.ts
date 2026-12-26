// The stand-in shop's world: its goods, its one account, which slots are taken, and the shapes
// it answers in (the ones src/migros/wire.ts reads). shop.ts routes requests to it.
import { account as makeAccount, products as makeProducts } from "./data.ts";
import type { StandInList, StandInOrder, StandInProduct } from "./data.ts";

export type Rec = Readonly<Record<string, unknown>>;

export const rec = (value: unknown): Rec =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : {};
export const recs = (value: unknown): Rec[] =>
  Array.isArray(value) ? value.map(rec) : [];
export const text = (value: unknown): string =>
  typeof value === "string" ? value : "";
export const num = (value: unknown, otherwise = 0): number =>
  typeof value === "number" ? value : Number(value ?? otherwise);

/** A value the stand-in's own data guarantees; a missing one is a bug in the stand-in. */
export const must = <T>(value: T | undefined, what: string): T => {
  if (value === undefined) {
    throw new Error(`stand-in: no ${what}`);
  }
  return value;
};

export const chf = (centimes: number) => ({ value: centimes / 100 });
export const unit = (item: StandInProduct) =>
  item.promotion?.price ?? item.price;
export const sumOf = (
  lines: readonly { readonly total: { readonly value: number } }[]
) => lines.reduce((sum, line) => sum + Math.round(line.total.value * 100), 0);

const availabilityOf = ({ available, onlineOnly }: StandInProduct) => {
  if (!available) {
    return "INSTORE_ONLY";
  }
  return onlineOnly ? "ONLINE_ONLY" : "ONLINE_AND_INSTORE";
};

/** A price as the shop's product cards write it. */
const online = (centimes: number) => ({ effectiveValue: centimes / 100 });

/**
 * A product card, as the real shop answered one on 22 December 2026: only the fields read here. INSTORE_ONLY
 * and QUANTITY_PROMOTION are this stand-in's own.
 */
export const card = (item: StandInProduct) => ({
  ...(item.brand === undefined ? {} : { brand: item.brand }),
  name: item.name,
  offer: {
    ...(item.promotion === undefined
      ? {}
      : {
          badges: [
            { description: "Partner", type: "PARTNER" },
            {
              description: item.promotion.label,
              type: item.promotion.label.endsWith("%")
                ? "PERCENTAGE_PROMOTION"
                : "QUANTITY_PROMOTION",
            },
          ],
          promotionPrice: online(item.promotion.price),
        }),
    price: online(item.price),
    quantity: item.size,
    quantityPrice: item.unitPrice,
  },
  productAvailability: availabilityOf(item),
  title: item.brand === undefined ? item.name : `${item.brand}  · ${item.name}`,
  uid: Number(item.id),
});

/** The times of an order whose slot is long gone: when it was placed. */
const pastSlot = ({ createdAt }: StandInOrder) => ({
  end: createdAt,
  fee: 0,
  start: createdAt,
});

/**
 * This shop's key of a slot, its day and hour: digits alone. The real shop's holds underscores too.
 * One with letters web-sessions would take for a credential and blank.
 */
const SLOT_ID = /^(?<year>\d{4})(?<month>\d{2})(?<day>\d{2})(?<hour>\d{2})$/u;
const HOURS = [8, 14, 18];
/** How far ahead this shop plans its slots. */
const PLANNED_DAYS = 14;
const FEE = 990;

export const makeWorld = (options: { readonly today?: string } = {}) => {
  const goods = makeProducts();
  const person = makeAccount();
  const taken = new Set<string>();
  const state = {
    /** The shop names no slot's fee, to a customer either. */
    feesHidden: false,
    limitNext: 0,
    needs: undefined as string | undefined,
    orders: 0,
    paymentConfirmation: false,
    requests: [] as string[],
    /** What the shop's own estimate of a list is below its lines. */
    saves: 0,
  };
  const today = options.today ?? new Date().toISOString().slice(0, 10);

  const product = (id: string) => goods.find((each) => each.id === id);
  const good = (id: string) => must(product(id), `product ${id}`);

  const slotOf = (id: string) => {
    const parts = SLOT_ID.exec(id)?.groups;
    if (parts === undefined) {
      return null;
    }
    const day = `${parts.year}-${parts.month}-${parts.day}`;
    return {
      end: `${day}T${String(Number(parts.hour) + 2).padStart(2, "0")}:00:00`,
      fee: FEE,
      free: !taken.has(id) && day >= today,
      id,
      start: `${day}T${parts.hour}:00:00`,
    };
  };
  type StandInSlot = NonNullable<ReturnType<typeof slotOf>>;

  /** A slot as the shop answers one; a visitor is told no fee. The code is this stand-in's own. */
  const wireSlot = (
    { end, fee, id, start }: StandInSlot,
    zip: string,
    customer: boolean
  ) => ({
    customerSpecific: {
      ...(customer && !state.feesHidden
        ? { fee: { amount: fee / 100, cheap: false } }
        : {}),
      selected: false,
    },
    dayPeriod: "STAND_IN",
    ecoFriendly: false,
    longDuration: false,
    pickingDate: start.slice(0, 10),
    timeslot: {
      availabilityCodes: ["STAND_IN"],
      deliveryRequestKey: id,
      end,
      start,
      warehouseId: 2,
      zip,
    },
  });

  /**
   * The slots of every day it plans, for the postcodes of its account's addresses. This shop leaves
   * a full one out; what the real one does with it has not been seen.
   */
  const slots = (zip: string, customer: boolean) => {
    const served = person.addresses.some(
      ({ postalAddress }) => postalAddress.zipCode === zip
    );
    const days = Array.from({ length: PLANNED_DAYS }, (_, offset) => {
      const date = new Date(`${today}T00:00:00Z`);
      date.setUTCDate(date.getUTCDate() + offset);
      return date.toISOString().slice(0, 10).replaceAll("-", "");
    });
    const planned = days.flatMap((day) =>
      HOURS.map((hour) => slotOf(`${day}${String(hour).padStart(2, "0")}`))
    );
    return {
      promotions: [],
      timeslots: served
        ? planned.flatMap((slot) =>
            slot?.free === true ? [wireSlot(slot, zip, customer)] : []
          )
        : [],
    };
  };

  const linesOf = (
    entries: Iterable<readonly [string, number]>,
    prices?: ReadonlyMap<string, number>
  ) =>
    [...entries].map(([id, quantity]) => {
      const item = good(id);
      return {
        name: item.name,
        productId: id,
        quantity,
        total: chf((prices?.get(id) ?? unit(item)) * quantity),
      };
    });

  const listDetails = (list: StandInList) => {
    const items = [...list.items].map(([id, item]) => ({
      id: Number(id),
      ...(item.note === undefined ? {} : { note: item.note }),
      quantity: item.quantity,
      ...(item.replacement === undefined
        ? {}
        : { replacement: item.replacement }),
      type: "PRODUCT",
    }));
    const lines = linesOf(
      [...list.items].flatMap(([id, item]) =>
        product(id) === undefined ? [] : [[id, item.quantity] as const]
      )
    );
    return {
      categories: [
        { id: 1, items },
        {
          id: 0,
          items: list.words.map((word) => ({
            id: word,
            quantity: 1,
            type: "UNCATEGORISED_TERM",
          })),
        },
      ],
      name: list.name,
      shoppingListId: list.id,
      totals: {
        onlineTotal: { estimatedTotal: (sumOf(lines) - state.saves) / 100 },
      },
    };
  };

  const summary = (body: Rec) => {
    const list = person.lists.find((each) => each.id === body.shoppingListId);
    const slot = slotOf(text(body.slotId));
    if (list === undefined || slot === null) {
      return null;
    }
    const lines = linesOf(
      [...list.items].map(([id, item]) => [id, item.quantity])
    );
    const subtotal = sumOf(lines);
    const address =
      person.addresses.find((each) => each.uid === body.addressId) ??
      must(
        person.addresses.find((each) => each.delivery),
        "address"
      );
    return {
      address,
      fees: chf(slot.fee),
      lines,
      // A card number the worker must never read, beside what it may.
      paymentMethod: {
        cardNumber: "never-read",
        id: person.paymentId,
        type: person.payment,
      },
      slot: wireSlot(slot, address.postalAddress.zipCode, true),
      slotFree: slot.free,
      subtotal: chf(subtotal),
      total: chf(subtotal + slot.fee),
    };
  };

  /** What an order costs, in centimes: its products and its slot. */
  const totalOf = (order: StandInOrder) =>
    sumOf(linesOf(order.lines, order.prices)) +
    (slotOf(order.slotId) ?? pastSlot(order)).fee;

  /** An order as the list has it. */
  const wireOrder = (order: StandInOrder) => {
    const { end, start } = slotOf(order.slotId) ?? pastSlot(order);
    return {
      deliveryEndDate: end,
      deliveryStartDate: start,
      deliveryState: order.status,
      grandTotal: totalOf(order) / 100,
      id: order.id,
      newPaymentState: "PAID",
      orderNumber: order.number,
    };
  };

  /** An order as its own page reads it. */
  const wireOrderDetail = (order: StandInOrder) => {
    const address = person.addresses.find(
      (each) => each.uid === order.addressId
    );
    const picked = order.status === "SENT" || order.status === "DELIVERED";
    return {
      ...wireOrder(order),
      cancellable: order.status === "PLACED",
      creationDate: order.createdAt,
      deliveryCharges: (slotOf(order.slotId) ?? pastSlot(order)).fee / 100,
      ...(address === undefined
        ? {}
        : { destination: { ...address.identity, ...address.postalAddress } }),
      details: {
        credits: [],
        positions: linesOf(order.lines, order.prices).map((line) => ({
          adjustedPrice: line.total.value,
          brand: good(line.productId).brand ?? null,
          deliveredQuantity: picked ? line.quantity : 0,
          estimatedSellingOfferPrice: line.total.value / line.quantity,
          productId: Number(line.productId),
          productName: line.name,
          requestedQuantity: line.quantity,
        })),
        promotions: [],
      },
      fulfilled: order.status === "DELIVERED",
      picked,
    };
  };

  const control = {
    /** The account has no list, as one that never used the shop. */
    dropLists: () => {
      person.lists.length = 0;
    },
    /** When the person made a list: the shop opens the newest as the cart. */
    dateList: (id: string, createdAt: string) => {
      const list = person.lists.find((each) => each.id === id);
      if (list !== undefined) {
        list.createdAt = createdAt;
      }
    },
    /** Puts a product in a list, also one the shop does not sell. */
    putInList: (id: string, productId: string, quantity: number) => {
      person.lists
        .find((each) => each.id === id)
        ?.items.set(productId, { quantity });
    },
    fillSlot: (id: string) => {
      taken.add(id);
    },
    freeSlot: (id: string) => {
      taken.delete(id);
    },
    hideFees: () => {
      state.feesHidden = true;
    },
    /** The next `count` requests are answered 429. */
    limit: (count: number) => {
      state.limitNext = count;
    },
    /** The account ordered this many times before what it has now. */
    pastOrders: (count: number) => {
      const past = must(person.orders.at(-1), "past order");
      for (let at = 1; at <= count; at += 1) {
        person.orders.push({
          ...past,
          id: `ord-older${at}`,
          number: past.number - at,
        });
      }
    },
    /** The session needs the person (second factor, captcha, …) until cleared with undefined. */
    needPerson: (why: string | undefined) => {
      state.needs = why;
    },
    paymentConfirmation: (needed: boolean) => {
      state.paymentConfirmation = needed;
    },
    /** The shop estimates every list this much below its lines, as with a promotion over several. */
    saves: (centimes: number) => {
      state.saves = centimes;
    },
    setAvailable: (id: string, available: boolean) => {
      good(id).available = available;
    },
    setOrderStatus: (id: string, status: string) => {
      const order = person.orders.find((each) => each.id === id);
      if (order !== undefined) {
        order.status = status;
      }
    },
    setPayment: (type: string, id = "pm-1") => {
      person.payment = type;
      person.paymentId = id;
    },
    setPrice: (id: string, centimes: number) => {
      good(id).price = centimes;
    },
  };

  return {
    control,
    good,
    goods,
    linesOf,
    listDetails,
    person,
    product,
    slotOf,
    slots,
    state,
    summary,
    taken,
    today,
    totalOf,
    wireOrder,
    wireOrderDetail,
  };
};

export type World = ReturnType<typeof makeWorld>;
