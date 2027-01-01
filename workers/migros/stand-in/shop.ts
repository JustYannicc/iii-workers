// A stand-in for Migros's online shop, for tests and for a proof on an engine: the routes the
// worker calls (src/migros/routes.ts), answered in the shapes src/migros/wire.ts reads, over
// invented goods and one invented account. Nothing here talks to Migros. `control` changes the
// world between calls: a price, stock, a slot filling up, an order moving on, a second factor or a
// payment the shop wants confirmed.
import type { StandInOrder } from "./data.ts";
import {
  card,
  chf,
  makeWorld,
  must,
  num,
  rec,
  recs,
  sumOf,
  text,
  unit,
} from "./world.ts";
import type { Rec, World } from "./world.ts";

export interface Request {
  readonly host: string;
  readonly method: string;
  readonly path: string;
  readonly query: URLSearchParams;
  readonly body: unknown;
  /** The account the session acts as; absent when signed out. */
  readonly account?: string | undefined;
}

export interface Answer {
  readonly status: number;
  readonly body: unknown;
  readonly headers?: Readonly<Record<string, string>>;
}

interface Asked {
  readonly world: World;
  readonly body: Rec;
  readonly query: URLSearchParams;
  readonly limit: number;
}

type Handler = (asked: Asked) => Answer;

const ok = (body: unknown): Answer => ({ body, status: 200 });
const refuse = (status: number, code: string, message: string): Answer => ({
  body: { code, message },
  status,
});

const CENTIMES = /^\d+$/u;

/**
 * The total a write says the person agreed to, in centimes: `expectedTotal` as the worker sends
 * it, `{ amount: "<centimes>", currency: "CHF" }`. NaN for anything else, so no total matches.
 */
const expected = (body: Rec) => {
  const total = rec(body.expectedTotal);
  const amount = text(total.amount);
  return total.currency === "CHF" && CENTIMES.test(amount)
    ? Number(amount)
    : Number.NaN;
};

const totalMoved = (now: number) =>
  refuse(409, "TOTAL_CHANGED", `the total is now ${now / 100}`);

const words = (value: unknown) =>
  text(value).toLowerCase().split(/\s+/u).filter(Boolean);

/** The fields that say something, as the shop leaves out the others. */
const named = (fields: Readonly<Record<string, string | undefined>>) =>
  Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined)
  );

const OFFER_DAY = /^\d{4}-\d{2}-\d{2}T00:00:00$/u;

/** The shop answers a visitor for its online shop's warehouse. */
const inRegion = (given: Rec) =>
  given.storeType === "ONLINE" && Number(given.warehouseId) === 2;

const CUSTOMER = "/retentionapi/public/web/v1";
const ORDERS = "/ordergateway/public/web/v1";
const SLOTS = "/delivery-timeslot/public/web";
/** How many orders one page of the list has. */
const ORDERS_A_PAGE = 10;

/** Routes anyone may call: the visitor's token, the catalogue and a postcode's slots. */
const open: Record<string, Handler> = {
  // The pages read the visitor's token from this answer's header and send it with every call.
  "GET /authentication/public/v1/api/guest": () => ({
    body: {},
    headers: { leshopch: "stand-in-visitor" },
    status: 200,
  }),
  [`GET ${SLOTS}/guest/v1/delivery-timeslots`]: ({ world, query }) =>
    ok(world.slots(query.get("zip") ?? "", false)),
  "GET /product-display/public/v2/product-detail": ({ world, query }) => {
    const item = world.product(query.get("uids") ?? "");
    if (item === undefined || !inRegion(Object.fromEntries(query))) {
      return ok([]);
    }
    const { allergens, ingredients, origin } = item;
    return ok([
      {
        ...card(item),
        productInformation: {
          mainInformation: named({ allergens, ingredients, origin }),
        },
      },
    ]);
  },
  "POST /product-display/public/v2/products/search": ({
    world,
    body,
    limit,
  }) => {
    if (text(body.language) === "" || !inRegion(body)) {
      return refuse(400, "400", "search.query.region: must not be blank");
    }
    const wanted = words(body.query);
    const hits = world.goods.filter((item) =>
      wanted.every((word) =>
        `${item.name} ${item.brand ?? ""}`.toLowerCase().includes(word)
      )
    );
    // The shop leaves `items` out when it finds nothing.
    return ok(
      hits.length === 0
        ? { numberOfProducts: 0, offset: 0 }
        : {
            items: hits
              .slice(0, limit)
              .map((item) => ({ id: Number(item.id), type: "PRODUCT" })),
            numberOfProducts: hits.length,
            offset: 0,
          }
    );
  },
  "POST /product-display/public/v4/product-cards": ({ world, body }) => {
    const filter = rec(body.offerFilter);
    const { uids } = rec(body.productFilter);
    if (!inRegion(filter) || !OFFER_DAY.test(text(filter.ongoingOfferDate))) {
      return refuse(400, "400", "Bad Request");
    }
    return ok(
      (Array.isArray(uids) ? uids : []).flatMap((uid) => {
        const item = world.product(String(num(uid)));
        return item === undefined ? [] : [card(item)];
      })
    );
  },
  "POST /product-display/public/web/v3/products/promotion/search": ({
    world,
    body,
  }) => {
    const { from, region, storeType, until, warehouse } = body;
    if (
      storeType !== "ONLINE" ||
      region !== "national" ||
      warehouse !== "2" ||
      body.period !== "CURRENT" ||
      !Number.isInteger(from) ||
      !Number.isInteger(until)
    ) {
      return refuse(400, "400", "Bad Request");
    }
    const offers = world.goods.filter((item) => item.promotion !== undefined);
    return ok({
      items: offers
        .slice(num(from), num(until))
        .map((item) => ({ id: Number(item.id), type: "PRODUCT" })),
      numberOfItems: offers.length,
    });
  },
};

const setItems: Handler = ({ world, body }) => {
  const list = world.person.lists.find(
    (each) => each.id === body.shoppingListId
  );
  if (list === undefined) {
    return refuse(404, "list.not_found", "no such list");
  }
  const items = recs(body.items);
  if (items.some((item) => world.product(String(num(item.id))) === undefined)) {
    return refuse(400, "items.invalid_id", "unknown product");
  }
  for (const item of items) {
    const id = String(num(item.id));
    const quantity = num(item.quantity);
    const kept = list.items.get(id);
    if (quantity === 0) {
      list.items.delete(id);
      continue;
    }
    const note = typeof item.note === "string" ? item.note : kept?.note;
    const given = rec(item.replacement);
    const replacement =
      typeof given.mode === "string"
        ? {
            mode: given.mode,
            ...(typeof given.productId === "string"
              ? { productId: given.productId }
              : {}),
          }
        : kept?.replacement;
    list.items.set(id, {
      quantity,
      ...(note === undefined ? {} : { note }),
      ...(replacement === undefined ? {} : { replacement }),
    });
  }
  return ok(world.listDetails(list));
};

const place: Handler = ({ world, body }) => {
  const found = world.summary(body);
  if (found === null) {
    return refuse(404, "checkout.not_found", "no such list or slot");
  }
  if (!found.slotFree) {
    return refuse(409, "SLOT_UNAVAILABLE", "the slot is no longer free");
  }
  const total = Math.round(found.total.value * 100);
  if (total !== expected(body)) {
    return totalMoved(total);
  }
  if (world.state.paymentConfirmation) {
    return refuse(
      402,
      "PAYMENT_CONFIRMATION_REQUIRED",
      "confirm the payment in your app"
    );
  }
  const cart = must(
    world.person.lists.find((each) => each.id === body.shoppingListId),
    "cart"
  );
  world.state.orders += 1;
  const order: StandInOrder = {
    addressId: found.address.uid,
    createdAt: new Date().toISOString().slice(0, 19),
    id: `ord-${world.state.orders}`,
    lines: new Map([...cart.items].map(([id, item]) => [id, item.quantity])),
    number: 4_000_000 + world.state.orders,
    prices: new Map([...cart.items].map(([id]) => [id, unit(world.good(id))])),
    slotId: text(body.slotId),
    status: "PLACED",
  };
  world.person.orders.unshift(order);
  world.taken.add(order.slotId);
  cart.items.clear();
  return ok({ orderId: order.id, status: order.status, total: found.total });
};

/** Routes that act as the account. */
const signedIn: Record<string, Handler> = {
  [`GET ${CUSTOMER}/cumulus-bons`]: ({ world }) => ok(world.person.vouchers),
  [`GET ${CUSTOMER}/cumulus-coupons`]: ({ world }) =>
    ok(
      world.person.coupons.map((coupon) => ({
        ...coupon,
        activationDisabled: false,
        uniqueId: coupon.ean,
      }))
    ),
  [`GET ${CUSTOMER}/cumulus-profile`]: () =>
    ok({
      // The real shop's is no text; what it is has not been seen, and nothing here reads it.
      cumulusCardOwner: true,
      cumulusNumber: "0000000000000",
      memberships: [],
      periodToDatePointsBalance: 1234,
    }),
  [`GET ${CUSTOMER}/receipts`]: ({ world }) =>
    ok(world.person.receipts.map(({ lines: _, ...receipt }) => receipt)),
  [`GET ${CUSTOMER}/customers/addresses`]: ({ world, query }) =>
    ok(
      world.person.addresses.filter(
        ({ billing, delivery }) =>
          (query.get("billingOnly") !== "true" || billing) &&
          (query.get("deliveryOnly") !== "true" || delivery)
      )
    ),
  [`GET ${ORDERS}/customers/customer-orders`]: ({ world, query }) => {
    if (query.get("status") !== "all") {
      return refuse(400, "400", "Bad Request");
    }
    const from = num(query.get("page")) * ORDERS_A_PAGE;
    const { orders } = world.person;
    return ok({
      orders: orders.slice(from, from + ORDERS_A_PAGE).map(world.wireOrder),
      size: orders.length,
    });
  },
  [`GET ${SLOTS}/v1/delivery-timeslots`]: ({ world, query }) =>
    ok(world.slots(query.get("zip") ?? "", true)),
  "GET /product-display/public/v1/my-products": ({ world, limit }) =>
    ok({
      products: world.person.favourites
        .slice(0, limit)
        .map((id) => card(world.good(id))),
    }),
  "GET /shopping-list/public/v1/lists/overview": ({ world }) =>
    ok(
      world.person.lists.map((each) => ({
        collaborators: each.collaborators,
        createdAt: each.createdAt,
        isOwner: true,
        itemsCount: each.items.size,
        shoppingListId: each.id,
        shoppingListName: each.name,
      }))
    ),
  "GET /shopping-list/public/v2/list/details": ({ world, query }) => {
    const list = world.person.lists.find(
      (each) => each.id === query.get("shoppingListId")
    );
    return list === undefined
      ? refuse(404, "list.not_found", "no such list")
      : ok(world.listDetails(list));
  },
  "POST /checkout/public/v1/orders": place,
  "POST /checkout/public/v1/summary": ({ world, body }) => {
    const found = world.summary(body);
    return found === null
      ? refuse(404, "checkout.not_found", "no such list or slot")
      : ok(found);
  },
  "PUT /shopping-list/public/v3/items": setItems,
};

type OrderChange = (world: World, order: StandInOrder, body: Rec) => Answer;

const changedLines = (order: StandInOrder, body: Rec) => {
  const lines = new Map(order.lines);
  for (const change of recs(body.items)) {
    const quantity = num(change.quantity);
    if (quantity === 0) {
      lines.delete(text(change.id));
    } else {
      lines.set(text(change.id), quantity);
    }
  }
  return lines;
};

const priced = (
  world: World,
  order: StandInOrder,
  lines: ReadonlyMap<string, number>
) =>
  world.linesOf(
    lines,
    new Map(
      [...lines.keys()].map((id) => [
        id,
        order.prices.get(id) ?? unit(world.good(id)),
      ])
    )
  );

const orderChanges: Record<string, OrderChange> = {
  "POST /cancel": (world, order, body) => {
    const total = world.totalOf(order);
    if (total !== expected(body)) {
      return totalMoved(total);
    }
    order.status = "CANCELLED";
    world.taken.delete(order.slotId);
    return ok(world.wireOrder(order));
  },
  "POST /items/preview": (world, order, body) => {
    const lines = priced(world, order, changedLines(order, body));
    return ok({
      lines,
      previousTotal: chf(sumOf(world.linesOf(order.lines, order.prices))),
      total: chf(sumOf(lines)),
    });
  },
  "PUT /items": (world, order, body) => {
    const next = changedLines(order, body);
    // The products' total, as the preview gave it.
    const total = sumOf(priced(world, order, next));
    if (total !== expected(body)) {
      return totalMoved(total);
    }
    order.lines.clear();
    for (const [id, quantity] of next) {
      order.lines.set(id, quantity);
      order.prices.set(id, order.prices.get(id) ?? unit(world.good(id)));
    }
    return ok(world.wireOrderDetail(order));
  },
  "PUT /timeslot": (world, order, body) => {
    const slot = world.slotOf(text(body.slotId));
    if (slot === null || !slot.free) {
      return refuse(409, "SLOT_UNAVAILABLE", "the slot is not free");
    }
    const products = sumOf(world.linesOf(order.lines, order.prices));
    const total = products + slot.fee;
    if (total !== expected(body)) {
      return totalMoved(total);
    }
    world.taken.delete(order.slotId);
    order.slotId = slot.id;
    world.taken.add(slot.id);
    return ok(world.wireOrder(order));
  },
};

/** An order's own page, or a change to it at the address the worker guessed. */
const orderRoute = (
  method: string,
  { id, rest }: { readonly id: string; readonly rest?: string | undefined },
  { world, body }: Asked
): Answer => {
  const order = world.person.orders.find((each) => each.id === id);
  if (order === undefined) {
    return refuse(404, "order.not_found", "no such order");
  }
  if (rest === undefined) {
    return ok(world.wireOrderDetail(order));
  }
  if (order.status !== "PLACED") {
    return refuse(409, "ORDER_LOCKED", "the order can no longer be changed");
  }
  const change = orderChanges[`${method} ${rest}`];
  return change === undefined
    ? refuse(404, "not_found", "no such order route")
    : change(world, order, body);
};

const COUPON =
  /^\/retentionapi\/public\/web\/v1\/cumulus-coupons\/(?<ean>[^/]+)\/(?<verb>activate|deactivate)$/u;
const RECEIPT = /^\/ma\/api\/user\/receipt\/(?<id>[^/]+)\/product$/u;
const ORDER = /^\/ordergateway\/public\/web\/v1\/orders\/(?<id>[^/]+)$/u;
const ORDER_CHANGE =
  /^\/order\/public\/v1\/orders\/(?<id>[^/]+)(?<rest>\/.+)$/u;

/** Routes with an id in the path. */
const patterned = (request: Request, asked: Asked): Answer => {
  const { world } = asked;
  const coupon = COUPON.exec(request.path)?.groups;
  if (request.method === "POST" && coupon !== undefined) {
    const found = world.person.coupons.find((each) => each.ean === coupon.ean);
    if (found === undefined) {
      return refuse(404, "coupon.not_found", "no such coupon");
    }
    found.status = coupon.verb === "activate" ? "ACTIVE" : "AVAILABLE";
    return ok(null);
  }
  const receipt = RECEIPT.exec(request.path)?.groups;
  if (request.host === "account" && receipt !== undefined) {
    const found = world.person.receipts.find(
      (each) => each.transactionId === receipt.id
    );
    return found === undefined
      ? refuse(404, "receipt.not_found", "no such receipt")
      : ok(found.lines);
  }
  const order =
    request.method === "GET" ? ORDER.exec(request.path)?.groups : undefined;
  const change = order ?? ORDER_CHANGE.exec(request.path)?.groups;
  if (change !== undefined) {
    const { rest } = change;
    return orderRoute(request.method, { id: text(change.id), rest }, asked);
  }
  return refuse(404, "not_found", `no route ${request.method} ${request.path}`);
};

/** Who the session acts as, or the 401 the shop answers instead. */
const refusedSession = (world: World, account: string | undefined) => {
  if (account === undefined) {
    return { body: { why: "signed_out" }, status: 401 };
  }
  if (world.state.needs !== undefined) {
    return { body: { why: world.state.needs }, status: 401 };
  }
  return account === "default"
    ? undefined
    : { body: { why: "never_signed_in" }, status: 401 };
};

export const makeShop = (options: { readonly today?: string } = {}) => {
  const world = makeWorld(options);

  const handle = (request: Request): Answer => {
    world.state.requests.push(`${request.method} ${request.path}`);
    if (world.state.limitNext > 0) {
      world.state.limitNext -= 1;
      return { body: null, headers: { "retry-after": "30" }, status: 429 };
    }
    const body = rec(request.body);
    const asked = {
      body,
      limit: num(body.limit ?? request.query.get("limit"), 20),
      query: request.query,
      world,
    };
    const key = `${request.method} ${request.path}`;
    const free = open[key];
    if (free !== undefined) {
      return free(asked);
    }
    const refused = refusedSession(world, request.account);
    if (refused !== undefined) {
      return refused;
    }
    const handler = signedIn[key];
    return handler === undefined ? patterned(request, asked) : handler(asked);
  };

  return { control: world.control, handle, state: world.state };
};

export type Shop = ReturnType<typeof makeShop>;
