import assert from "node:assert/strict";

import { withConnect } from "connect/testing";
import { Effect, Layer, Schema } from "effect";
import { call } from "iii-effect";
import type { CallFailed } from "iii-effect";
import { test } from "vitest";
import { check as checkAccount, signIn } from "web-sessions/contracts";
import type { CallFailure, json } from "web-sessions/contracts";
import {
  NeedsPerson as SessionNeedsPerson,
  NotAllowed,
  TooFast,
  UnknownSite,
} from "web-sessions/site";
import { withWebSessions } from "web-sessions/testing";
import type { Answer, SiteRequest } from "web-sessions/testing";

import { swissDay } from "../src/catalogue.ts";
import {
  listFavourites,
  listOffers,
  listOrders,
  listSlots,
  NeedsAnotherRoute,
  NeedsPerson,
  prepareCheckout,
  previewEdit,
  previewReslot,
  RateLimited,
  searchProducts,
  UnexpectedAnswer,
  viewCart,
  viewOrder,
  viewProduct,
  viewReceipt,
} from "../src/contracts.ts";
import type { Failure as MigrosFailure } from "../src/contracts.ts";
import { functions } from "../src/functions.ts";
import { routes, spends } from "../src/migros/routes.ts";
import { webService } from "../src/migros/service.ts";
import { site } from "../src/migros/site.ts";
import { webSessions } from "../src/migros/web-sessions.ts";
import { ACCOUNT_SITE, SITE } from "../src/route.ts";
import { settings } from "../src/settings.ts";
import { makeShop } from "../stand-in/shop.ts";
import {
  customerToken,
  defaults,
  throughShop,
  TODAY,
  withShop,
} from "./fixtures.ts";

type Asked = typeof json.input.Type;

test("the catalogue goes through web-sessions as a visitor, the cart as the account, on the site migros", async () => {
  const asked: Asked[] = [];
  const result = await withShop(
    () =>
      Effect.gen(function* both() {
        const found = yield* call(searchProducts, { query: "milk" });
        const cart = yield* call(viewCart, { account: "home" });
        return { cart, found };
      }),
    { webSessions: throughShop(makeShop({ today: TODAY }), asked) }
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.found.products[0]?.name, "Alpine · Whole milk");
  assert.ok(asked.every((input) => input.site === "migros"));
  const search = asked.find((input) => input.path.endsWith("/products/search"));
  assert.equal(search?.guest, true);
  assert.equal(search?.account, undefined);
  const lists = asked.find((input) => input.path.endsWith("/lists/overview"));
  assert.equal(lists?.account, "home");
  assert.equal(lists?.guest, undefined);
});

test("the catalogue is asked for as the real shop answered it", async () => {
  const asked: Asked[] = [];
  const result = await withShop(
    () =>
      Effect.gen(function* read() {
        const { products } = yield* call(searchProducts, {
          limit: 1,
          query: "milk",
        });
        const [product] = products;
        assert.ok(product !== undefined);
        yield* call(viewProduct, { product: product.id });
      }),
    { webSessions: throughShop(makeShop({ today: TODAY }), asked) }
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  // A quarter past midnight in Switzerland is still the day before in UTC.
  assert.equal(swissDay(Date.parse("2099-06-30T22:15:00Z")), "2099-07-01");
  assert.deepEqual(
    asked.map(({ body, path, query }) => ({ body, path, query })),
    [
      {
        body: {
          language: "de",
          limit: 1,
          query: "milk",
          storeType: "ONLINE",
          warehouseId: 2,
        },
        path: "/product-display/public/v2/products/search",
        query: undefined,
      },
      {
        body: {
          offerFilter: {
            ongoingOfferDate: `${swissDay(Date.now())}T00:00:00`,
            storeType: "ONLINE",
            warehouseId: 2,
          },
          productFilter: { uids: [100_000_002] },
        },
        path: "/product-display/public/v4/product-cards",
        query: undefined,
      },
      {
        body: undefined,
        path: "/product-display/public/v2/product-detail",
        query: { storeType: "ONLINE", uids: "100000002", warehouseId: "2" },
      },
    ]
  );
  const [shop] = site.site.apis ?? [];
  assert.deepEqual(shop?.headers, { "accept-language": "de" });
});

test("the offers are asked for as the real shop answered them", async () => {
  const asked: Asked[] = [];
  const result = await withShop(
    () =>
      Effect.gen(function* read() {
        yield* call(listOffers, { limit: 2 });
        yield* call(listOffers, { limit: 2, query: "milk" });
      }),
    { webSessions: throughShop(makeShop({ today: TODAY }), asked) }
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const [offers, cards, search] = asked;
  assert.deepEqual(offers?.body, {
    filters: {},
    from: 0,
    period: "CURRENT",
    region: "national",
    sortFields: [],
    sortOrder: "asc",
    storeType: "ONLINE",
    until: 2,
    warehouse: "2",
  });
  assert.equal(
    offers.path,
    "/product-display/public/web/v3/products/promotion/search"
  );
  assert.equal(cards?.path, "/product-display/public/v4/product-cards");
  // A word looks through the first 100 products of a search, however few offers are wanted.
  assert.partialDeepStrictEqual(search?.body, { limit: 100, query: "milk" });
});

test("what the shop lists as an offer stays, also where its card says it in a way not seen yet", async () => {
  const asJson = Schema.fromJsonString(Schema.Json);
  const through = throughShop(makeShop({ today: TODAY }), []);
  const result = await withShop(() => call(listOffers, {}), {
    webSessions: (input) =>
      through(input).pipe(
        Effect.map((answer) => ({
          ...answer,
          body: Schema.decodeUnknownSync(asJson)(
            JSON.stringify(answer.body)
              .replaceAll(/"type":"[A-Z]+_PROMOTION"/gu, '"type":"MULTI_BUY"')
              .replaceAll(/,"promotionPrice":\{[^{}]*\}/gu, "")
          ),
        }))
      ),
  });
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(
    result.success.products.map(({ id, offer }) => ({ id, offer })),
    [
      { id: "100000003", offer: undefined },
      { id: "100000005", offer: undefined },
    ]
  );
});

for (const body of [
  {},
  { items: null },
  { items: [] },
  { products: [{ id: 100_000_003, type: "PRODUCT" }] },
  { items: [{ id: 5, type: "BUNDLE" }] },
]) {
  test(`a list of offers nothing can be read of is no empty list: ${JSON.stringify(body)}`, async () => {
    const result = await withShop(() => call(listOffers, {}), {
      webSessions: (input) =>
        throughShop(
          makeShop({ today: TODAY }),
          []
        )(input).pipe(
          Effect.map((answer) =>
            input.path.includes("/promotion/") ? { ...answer, body } : answer
          )
        ),
    });
    assert.ok(result._tag === "Failure", JSON.stringify(result));
    assert.ok(result.failure instanceof UnexpectedAnswer);
  });
}

test("a read at a guessed address never reaches the real shop, and says that signing in does not help", async () => {
  const asked: Asked[] = [];
  const result = await withShop(
    () =>
      Effect.gen(function* guessing() {
        const cart = yield* call(viewCart, {});
        const refused = yield* Effect.all([
          Effect.flip(call(listFavourites, {})),
          Effect.flip(call(prepareCheckout, { slot: "s1" })),
          Effect.flip(
            call(previewReslot, { order: "ord-past1", slot: "2099060218" })
          ),
          Effect.flip(
            call(previewEdit, {
              changes: [{ product: "100000001", quantity: 1 }],
              order: "ord-past1",
            })
          ),
          Effect.flip(call(viewReceipt, { receipt: "rcpt1" })),
        ]);
        return { cart, refused };
      }),
    {
      guesses: "refused",
      webSessions: throughShop(makeShop({ today: TODAY }), asked),
    }
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.cart.name, "Basket");
  for (const failure of result.success.refused) {
    assert.ok(failure instanceof NeedsAnotherRoute, String(failure));
    assert.match(failure.route, /Signing in again does not help/u);
  }
  assert.deepEqual(
    new Set(asked.map(({ path }) => path.split("/")[1])),
    new Set(["product-display", "shopping-list"])
  );
  assert.ok(asked.every(({ path }) => !path.includes("my-products")));
});

test("orders, addresses and slots are asked for as the shop's own pages ask, at the real shop too", async () => {
  const asked: Asked[] = [];
  const result = await withShop(
    () =>
      Effect.gen(function* read() {
        yield* call(listOrders, {});
        yield* call(viewOrder, { order: "ord-past1" });
        yield* call(listSlots, {});
        yield* call(listSlots, { zip: "8001" });
      }),
    {
      guesses: "refused",
      webSessions: throughShop(makeShop({ today: TODAY }), asked),
    }
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(
    asked.map(({ guest, method, path, query }) => ({
      guest,
      query,
      route: `${method} ${path}`,
    })),
    [
      {
        guest: undefined,
        query: { page: "0", status: "all" },
        route: "GET /ordergateway/public/web/v1/customers/customer-orders",
      },
      {
        guest: undefined,
        query: undefined,
        route: "GET /ordergateway/public/web/v1/orders/ord-past1",
      },
      {
        guest: undefined,
        query: { billingOnly: "false", deliveryOnly: "false" },
        route: "GET /retentionapi/public/web/v1/customers/addresses",
      },
      {
        guest: undefined,
        query: { zip: "8000" },
        route: "GET /delivery-timeslot/public/web/v1/delivery-timeslots",
      },
      {
        guest: true,
        query: { zip: "8001" },
        route: "GET /delivery-timeslot/public/web/guest/v1/delivery-timeslots",
      },
    ]
  );
});

/** A slot as the shop answers a visitor, under the key given. */
const slot = (deliveryRequestKey: string, hour: string) => ({
  customerSpecific: { selected: false },
  timeslot: {
    deliveryRequestKey,
    end: `2099-06-02T${hour}:59:00`,
    start: `2099-06-02T${hour}:00:00`,
  },
});

/** What a visitor is told of the slots under these keys, through web-sessions itself. */
const slotsUnder = async (
  keys: readonly string[],
  onTestFinished: (close: () => Promise<void>) => void
) => {
  const h = await withWebSessions(
    site,
    {
      "/authentication/public/v1/api/guest": {
        headers: { leshopch: "stand-in-visitor" },
        json: {},
      },
      "/delivery-timeslot/public/web/guest/v1/delivery-timeslots": {
        json: {
          promotions: [],
          timeslots: keys.map((key) => slot(key, "08")),
        },
      },
    },
    {
      functions: functions.pipe(
        Layer.provide(webSessions("refused")),
        Layer.provide(settings.of(defaults))
      ),
    }
  );
  onTestFinished(h.close);
  return await h.run(
    call(listSlots, { days: 1, from: "2099-06-02", zip: "8001" })
  );
};

test("a slot's key, as the shop writes it, comes through web-sessions as its id", async ({
  onTestFinished,
}) => {
  const result = await slotsUnder(["12345_12345_12345_1234"], onTestFinished);
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success.slots, [
    {
      end: "2099-06-02T08:59:00",
      id: "12345_12345_12345_1234",
      start: "2099-06-02T08:00:00",
    },
  ]);
});

test("a key web-sessions blanks fails naming the field, and never becomes an id", async ({
  onTestFinished,
}) => {
  const result = await slotsUnder(["a1b2c3d4e5f6a7"], onTestFinished);
  assert.ok(
    result._tag === "Failure" && result.failure instanceof UnexpectedAnswer,
    JSON.stringify(result)
  );
  assert.match(JSON.stringify(result.failure), /deliveryRequestKey/u);
});

/** The shop as web-sessions reaches it: its sign-in host, the trade, and what each call carried. */
const reached = async (signedIn: boolean) => {
  const sent: Record<string, string | undefined>[] = [];
  const shop = makeShop({ today: TODAY });
  const played = (request: SiteRequest): Answer => {
    sent.push({
      authorization: request.headers.authorization,
      leshopch: request.headers.leshopch,
      path: request.path,
    });
    const answer = shop.handle({
      account: "default",
      body: request.json,
      host: "www",
      method: request.method,
      path: request.path,
      query: new URLSearchParams(request.query),
    });
    return {
      headers: answer.headers ?? {},
      json: answer.body,
      status: answer.status,
    };
  };
  const h = await withWebSessions(
    site,
    {
      "/": "<lsp-shop></lsp-shop>",
      "/authentication/public/v1/api/guest": played,
      "/product-display/public/v4/product-cards": played,
      "/shopping-list/public/v1/lists/overview": played,
      "/shopping-list/public/v2/list/details": played,
      ...customerToken(signedIn),
    },
    {
      functions: functions.pipe(
        Layer.provide(webSessions("refused")),
        Layer.provide(settings.of(defaults))
      ),
    }
  );
  return { ...h, sent };
};

test("the cart is read with the customer's token, its products with the visitor's, never both", async ({
  onTestFinished,
}) => {
  const h = await reached(true);
  onTestFinished(h.close);
  const result = await h.run(call(viewCart, { account: "personal" }));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.name, "Basket");
  assert.equal(result.success.lines[0]?.product.name, "Oat drink");
  assert.deepEqual(
    h.sent.filter(({ path }) => path !== "/authentication/public/v1/api/guest"),
    [
      ...["v1/lists/overview", "v2/list/details"].map((path) => ({
        authorization: "Bearer customer-token-1",
        leshopch: undefined,
        path: `/shopping-list/public/${path}`,
      })),
      {
        authorization: undefined,
        leshopch: "stand-in-visitor",
        path: "/product-display/public/v4/product-cards",
      },
    ]
  );
});

test("an account the shop's sign-in host does not know needs its person, and nothing is asked of the shop", async ({
  onTestFinished,
}) => {
  const h = await reached(false);
  onTestFinished(h.close);
  const result = await h.run(call(viewCart, { account: "personal" }));
  assert.ok(result._tag === "Failure");
  assert.ok(result.failure instanceof NeedsPerson);
  assert.equal(result.failure.why, "signed_out");
  assert.deepEqual(h.sent, []);
});

test("Connect takes the service, and its row says what works", () => {
  const { service } = webService;
  // The stand-in throws for a description Connect would refuse.
  assert.doesNotThrow(() =>
    withConnect(Layer.empty, { body: {}, status: 200 }, { service })
  );
  assert.equal(service.id, site.site.id);
  assert.equal(service.name, "Migros");
  // A suite would join its row to another service's, and hide that name.
  assert.equal(service.suite, undefined);
});

// The shop's header: the account button of a customer, whatever Cumulus card they have, and the
// login link of a visitor. Neither is drawn while the page still asks who it is.
test.each([
  [
    "connected",
    "a customer",
    '<mo-header><mo-my-account-flyout class="nav my-account"><button id="nav-account">AB</button></mo-my-account-flyout></mo-header>',
  ],
  [
    "needs_person",
    "a visitor",
    '<mo-header><mo-m-login-button-login class="nav mlogin"><a class="m-login-button">Login</a></mo-m-login-button-login></mo-header>',
  ],
  ["needs_person", "a page without its header", "<lsp-shop></lsp-shop>"],
])("the account is %s when the shop shows %s", async (state, _who, html) => {
  const h = await withWebSessions(site, {
    "/de": html,
    // Says nothing of the sign-in: the shop refuses it without the token, whoever asks.
    "/retentionapi/public/web/v1/cumulus-profile": { json: {}, status: 401 },
  });
  try {
    const result = await h.run(
      call(checkAccount, { account: "personal", site: "migros" })
    );
    assert.ok(result._tag === "Success");
    assert.equal(result.success.state, state);
  } finally {
    await h.close();
  }
});

test("a check opens the login host's page that answers in place, and never its root", async () => {
  const login = "https://login.migros.ch";
  const h = await withWebSessions(site, {
    "/de":
      '<mo-header><mo-my-account-flyout><button id="nav-account">AB</button></mo-my-account-flyout></mo-header>',
    [`${login}/`]: { redirect: `${ACCOUNT_SITE}/account` },
    [`${login}/robots.txt`]: "",
    [`${ACCOUNT_SITE}/account`]: "",
  });
  try {
    const result = await h.run(
      call(checkAccount, { account: "personal", site: "migros" })
    );
    assert.ok(result._tag === "Success");
    assert.equal(result.success.state, "connected");
    assert.ok(
      h.seen.some(
        ({ origin, path }) => origin === login && path === "/robots.txt"
      )
    );
    assert.ok(
      h.seen.every(({ origin, path }) => origin !== login || path !== "/")
    );
  } finally {
    await h.close();
  }
});

const failing = (failure: typeof CallFailure.Type) => (_input: Asked) =>
  Effect.fail(failure);

test("web-sessions' failures become this worker's own", async () => {
  const cases = [
    ...(
      [
        ["second_factor", "Sign in again on Connect's page."],
        [
          "consent",
          "Review the site's consent request in the Browser app before continuing.",
        ],
        [
          "unexpected_redirect",
          "Open the site in the Browser app and check where it sent you before trying again.",
        ],
      ] as const
    ).map(([why, fix]) => ({
      failure: new SessionNeedsPerson({
        account: "default",
        fix,
        site: "migros",
        why,
      }),
      check: (failure: MigrosFailure | CallFailed) =>
        failure instanceof NeedsPerson &&
        failure.why === why &&
        failure.fix === fix,
    })),
    {
      failure: new TooFast({ retry_after_ms: 2500, site: "migros" }),
      check: (failure: MigrosFailure | CallFailed) =>
        failure instanceof RateLimited && failure.retryAfterSeconds === 3,
    },
    {
      failure: new NotAllowed({
        reason: "not in the description",
        site: "migros",
      }),
      check: (failure: MigrosFailure | CallFailed) =>
        failure instanceof UnexpectedAnswer,
    },
    {
      failure: new UnknownSite({ site: "migros" }),
      check: (failure: MigrosFailure | CallFailed) =>
        failure instanceof NeedsAnotherRoute,
    },
  ];
  for (const { check, failure } of cases) {
    // oxlint-disable-next-line no-await-in-loop -- each case gets its own worker, one after another
    const result = await withShop(() => call(viewCart, {}), {
      webSessions: failing(failure),
    });
    assert.ok(result._tag === "Failure", failure._tag);
    assert.ok(
      check(result.failure),
      `${failure._tag} became ${String(result.failure)}`
    );
  }
});

/** Whether a path matches one of the description's patterns: * is one segment. */
const matches = (pattern: string, path: string) =>
  new RegExp(
    `^${pattern.replaceAll(/[.+?^${}()|[\]\\]/gu, "\\$&").replaceAll("*", "[^/]+")}$`,
    "u"
  ).test(path);

test("every call the worker makes is one the site's description lists", () => {
  const made = [
    routes.search("milk", 1),
    routes.cards([1], TODAY),
    routes.detail("1"),
    routes.offers(1),
    routes.lists(),
    routes.list(undefined, "l1"),
    routes.setItems(undefined, "l1", []),
    routes.favourites(undefined, 1),
    routes.addresses(),
    routes.slots(undefined, "8000"),
    routes.visitorSlots("8000"),
    routes.summary(undefined, {}),
    routes.orders(undefined, 0),
    routes.order(undefined, "o1"),
    routes.orderToChange(undefined, "o1"),
    routes.previewItems(undefined, "o1", []),
    routes.cumulus(),
    routes.coupons(),
    routes.coupon(undefined, "2000000000011", "activate"),
    routes.coupon(undefined, "2000000000011", "deactivate"),
    routes.vouchers(),
    routes.receipts(undefined, {}),
    routes.receiptLines(undefined, "r1"),
  ];
  // The spends' writes, which go as the person approved them.
  const writes = [
    spends.place(),
    spends.cancel("o1"),
    spends.reslot("o1"),
    spends.setItems("o1"),
  ];
  assert.equal(made.length, Object.keys(routes).length + 1);
  assert.equal(writes.length, Object.keys(spends).length);
  const every: { method: string; path: string; origin?: string | undefined }[] =
    [...made, ...writes];
  for (const request of every) {
    const listed = site.site.endpoints.some(
      (endpoint) =>
        endpoint.method === request.method &&
        (endpoint.origin ?? SITE) === (request.origin ?? SITE) &&
        matches(endpoint.path, request.path)
    );
    assert.ok(
      listed,
      `${request.method} ${request.path} is not in the description`
    );
  }
});

test("a sign-in goes through the shop's own login button to the form", async () => {
  const login = "https://login.migros.ch";
  const asked = Promise.withResolvers<true>();
  const h = await withWebSessions(
    site,
    {
      "/de": `<mo-header><mo-m-login-button-login><a href="/de/to-login">Login</a></mo-m-login-button-login></mo-header>`,
      "/de/to-login": { redirect: `${login}/login/email` },
      [`${login}/login/email`]:
        '<input type="email" autocomplete="username webauthn">',
    },
    {
      accounts: [],
      person: async () => {
        asked.resolve(true);
        return await Promise.resolve(false);
      },
    }
  );
  try {
    const started = await h.run(
      call(signIn, { account: "personal", site: "migros" }),
      { worker: "connect" }
    );
    assert.ok(started._tag === "Success", JSON.stringify(started));
    await asked.promise;
    // The form is open when the person is first asked, with nothing clicked by them.
    assert.ok(h.seen.some(({ path }) => path === "/login/email"));
  } finally {
    await h.close();
  }
});
