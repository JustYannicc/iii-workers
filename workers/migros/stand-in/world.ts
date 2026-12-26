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

/** Where an order whose slot is long gone was delivered: in the past. */
const pastSlot = (order: StandInOrder) => ({
  available: false,
  fee: chf(0),
  from: order.createdAt,
  serviceType: "DELIVERY",
  slotId: "past-slot",
  to: order.createdAt,
});

const SLOT_ID =
  /^(?<kind>[dp])-(?<year>\d{4})(?<month>\d{2})(?<day>\d{2})-(?<hour>\d{2})$/u;
const HOURS = { d: [8, 14, 18], p: [10, 17] } as const;

export const makeWorld = (options: { readonly today?: string } = {}) => {
  const goods = makeProducts();
  const person = makeAccount();
  const taken = new Set<string>();
  const state = {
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
    const start = `${day}T${parts.hour}:00:00Z`;
    const end = `${day}T${String(Number(parts.hour) + 2).padStart(2, "0")}:00:00Z`;
    const pickup = parts.kind === "p";
    return {
      available: !taken.has(id) && day >= today,
      fee: chf(pickup ? 0 : 990),
      from: start,
      ...(pickup ? { pickupLocation: "Sampletown pickup point" } : {}),
      serviceType: pickup ? "PICKUP" : "DELIVERY",
      slotId: id,
      to: end,
    };
  };

  const slots = (type: string, from: string, days: number) => {
    const kind = type === "PICKUP" ? "p" : "d";
    return Array.from({ length: days }, (_, offset) => {
      const date = new Date(`${from}T00:00:00Z`);
      date.setUTCDate(date.getUTCDate() + offset);
      const stamp = date.toISOString().slice(0, 10).replaceAll("-", "");
      return HOURS[kind].map((hour) =>
        slotOf(`${kind}-${stamp}-${String(hour).padStart(2, "0")}`)
      );
    }).flat();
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
    const fee = Math.round(slot.fee.value * 100);
    const address =
      slot.serviceType === "DELIVERY"
        ? (person.addresses.find((each) => each.addressId === body.addressId) ??
          person.addresses.find((each) => each.isDefault))
        : undefined;
    return {
      ...(address === undefined ? {} : { address }),
      fees: chf(fee),
      lines,
      // A card number the worker must never read, beside what it may.
      paymentMethod: {
        cardNumber: "never-read",
        id: person.paymentId,
        type: person.payment,
      },
      slot,
      subtotal: chf(subtotal),
      total: chf(subtotal + fee),
    };
  };

  const wireOrder = (order: StandInOrder) => {
    const slot = slotOf(order.slotId) ?? pastSlot(order);
    const editableUntil = new Date(
      Date.parse(slot.from) - 12 * 3_600_000
    ).toISOString();
    return {
      createdAt: order.createdAt,
      ...(order.status === "CREATED" ? { editableUntil } : {}),
      orderId: order.id,
      slot,
      status: order.status,
      total: chf(
        sumOf(linesOf(order.lines, order.prices)) +
          Math.round(slot.fee.value * 100)
      ),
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
    /** The next `count` requests are answered 429. */
    limit: (count: number) => {
      state.limitNext = count;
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
    wireOrder,
  };
};

export type World = ReturnType<typeof makeWorld>;
