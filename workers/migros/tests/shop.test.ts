import assert from "node:assert/strict";

import { Duration, Effect, Fiber, Layer, Predicate } from "effect";
import type { Schema } from "effect";
import { TestClock } from "effect/testing";
import type { WideEvent } from "evlog";
import { call } from "iii-effect";
import { test } from "vitest";
import type { json } from "web-sessions/contracts";

import {
  addToCart,
  listCoupons,
  listFavourites,
  listLists,
  listOffers,
  listReceipts,
  listToCart,
  listVouchers,
  NeedsPerson,
  NotFound,
  RateLimited,
  removeFromCart,
  searchProducts,
  setInCart,
  ShopRefused,
  substituteInCart,
  UnexpectedAnswer,
  viewCart,
  viewCumulus,
  viewList,
  viewProduct,
} from "../src/contracts.ts";
import {
  toProduct,
  toProductDetail,
  unknownBadges,
} from "../src/migros/wire.ts";
import { paced, Route } from "../src/route.ts";
import { makeShop } from "../stand-in/shop.ts";
import { eventOf, throughShop, TODAY, withShop } from "./fixtures.ts";

test("search finds products with price in centimes, offer and availability", async () => {
  const result = await withShop(() =>
    call(searchProducts, { query: "spaghetti" })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.products, [
    {
      available: true,
      id: "100000003",
      name: "Spaghetti",
      offer: { label: "3 for 2", price: 73 },
      onlineOnly: false,
      price: 110,
      size: "500 g",
      unitPrice: "0.22/100g",
    },
  ]);
});

test("a wide event names the route and status, never a body", async () => {
  let seen: unknown[] = [];
  await withShop((world) =>
    call(viewCart, {}).pipe(
      Effect.tap(() =>
        Effect.sync(() => {
          seen = eventOf(world, "migros::cart::view");
        })
      )
    )
  );
  const text = JSON.stringify(seen);
  for (const route of [
    "GET /shopping-list/public/v1/lists/overview",
    "GET /shopping-list/public/v2/list/details",
    "POST /product-display/public/v4/product-cards",
  ]) {
    assert.ok(text.includes(`"${route}":200`), route);
  }
  assert.equal(text.includes("Oat drink"), false);
});

test("a product reads with allergens and origin; an unknown one is NotFound", async () => {
  const found = await withShop(() =>
    call(viewProduct, { product: "100000002" })
  );
  assert.ok(found._tag === "Success");
  assert.equal(found.success.allergens, "milk");
  assert.equal(found.success.origin, "Switzerland");
  const missing = await withShop(() => call(viewProduct, { product: "999" }));
  assert.ok(missing._tag === "Failure" && missing.failure instanceof NotFound);
});

test("a search that finds nothing is an empty list, and asks for no cards", async () => {
  let routes = 0;
  const result = await withShop((world) =>
    call(searchProducts, { query: "qzxv" }).pipe(
      Effect.tap(() =>
        Effect.sync(() => {
          routes =
            JSON.stringify(world.events).split("product-cards").length - 1;
        })
      )
    )
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, {
    looked: 0,
    mayHaveMore: false,
    products: [],
    unreadable: { cards: 0, hits: 0 },
  });
  assert.equal(routes, 0);
});

// Cards as the real shop answered them on 22 December 2026, signed out: the fields read here.
const card = {
  brand: "Emmi",
  name: "Yogi Drink",
  offer: {
    price: { effectiveValue: 2.25 },
    quantity: "2 × 120 g",
    quantityPrice: "0.94/100g",
  },
  productAvailability: "ONLINE_AND_INSTORE",
  title: "Emmi  · Yogi Drink · Himbeere",
  uid: 100_139_227,
};
const product = {
  available: true,
  brand: "Emmi",
  id: "100139227",
  name: "Emmi · Yogi Drink · Himbeere",
  onlineOnly: false,
  price: 225,
  size: "2 × 120 g",
  unitPrice: "0.94/100g",
};

test("a partner's badge is no offer", () => {
  const badges = [{ description: "Partner", type: "PARTNER" }];
  assert.deepEqual(
    toProduct({
      ...card,
      offer: { ...card.offer, badges },
      productAvailability: "ONLINE_ONLY",
    }),
    { ...product, onlineOnly: true }
  );
});

test("what is in a product reads as text, without the shop's markup", () => {
  assert.deepEqual(
    toProductDetail({
      ...card,
      productInformation: {
        mainInformation: {
          allergens: "Hafer und daraus gewonnene Erzeugnisse",
          ingredients:
            "Wasser, <strong>Hafer</strong>mehl * 14%, Salz <1%. \n* biologisch",
        },
      },
    }),
    {
      ...product,
      allergens: "Hafer und daraus gewonnene Erzeugnisse",
      ingredients: "Wasser, HAFERmehl * 14%, Salz <1%. * biologisch",
    }
  );
});

for (const [sent, read] of [
  ["", undefined],
  [" ", undefined],
  ["<p></p>", undefined],
  [null, undefined],
  ["Milch<br>Eier", "Milch Eier"],
  ["<ul><li>Milch</li><li>Eier</li></ul>", "Milch Eier"],
  ['<span class="a">Milch</span>', "Milch"],
  ["Enthält <Milch>", "Enthält <Milch>"],
  ["Fett <b 5% und Milch> 3%", "Fett <b 5% und Milch> 3%"],
] as const) {
  test(`allergens sent as ${JSON.stringify(sent)} lose no word, and none is no field`, () => {
    const detail = toProductDetail({
      ...card,
      productInformation: { mainInformation: { allergens: sent } },
    });
    assert.deepEqual(
      detail,
      read === undefined ? product : { ...product, allergens: read }
    );
  });
}

test("a promotion of a type not seen before still says its condition", () => {
  const badges = [
    { description: "Partner", type: "PARTNER" },
    { description: "3 für 2", type: "MULTI_BUY" },
  ];
  const wire = {
    ...card,
    offer: { ...card.offer, badges, promotionPrice: { effectiveValue: 1.5 } },
  };
  assert.deepEqual(toProduct(wire).offer, { label: "3 für 2", price: 150 });
  assert.deepEqual(unknownBadges([wire]), ["MULTI_BUY"]);
  // Without a price it may be anything: it is noted, and no offer is made up.
  assert.equal(
    toProduct({ ...card, offer: { ...card.offer, badges } }).offer,
    undefined
  );
});

test("a value that is not one the shop has been seen to give is not sold online", () => {
  const { available } = toProduct({
    ...card,
    productAvailability: "ONLINE_SOLD_OUT",
  });
  assert.equal(available, false);
});

const catalogueAnswer =
  (hits: Schema.Json, cards: Schema.Json) =>
  ({ path }: { readonly path: string }) =>
    Effect.succeed({
      account: "_guest",
      body: path.endsWith("/search") ? { items: hits } : cards,
      status: 200,
    });

const answering = async (hits: Schema.Json, cards: Schema.Json) =>
  await withShop(() => call(searchProducts, { query: "joghurt" }), {
    webSessions: catalogueAnswer(hits, cards),
  });

test("a hit with no card is counted even when the shop sent no cards", async () => {
  const result = await answering([{ id: card.uid, type: "PRODUCT" }], []);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    looked: 0,
    mayHaveMore: true,
    products: [],
    unreadable: { cards: 1, hits: 0 },
  });
});

test("one product that cannot be read hides no other", async () => {
  const nulls = {
    ...card,
    brand: null,
    offer: { ...card.offer, badges: null, promotionPrice: null },
    title: "",
  };
  const result = await answering(
    [
      { id: 1, type: "PRODUCT" },
      { id: "recipe-1", type: "RECIPE" },
      { type: "BANNER" },
    ],
    [card, { ...card, offer: null }, { uid: 3 }, nulls]
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success.unreadable, { cards: 2, hits: 2 });
  assert.equal(result.success.mayHaveMore, true);
  const { brand: _brand, ...plainProduct } = product;
  assert.deepEqual(result.success.products, [
    product,
    { ...plainProduct, name: "Yogi Drink" },
  ]);
});

test("an answer of which nothing can be read is no empty result", async () => {
  for (const [hits, cards] of [
    [[{ id: "a" }], []],
    [[{ id: 1, type: "PRODUCT" }], [{ uid: 1 }]],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one worker after the other
    const result = await answering(hits, cards);
    assert.ok(
      result._tag === "Failure" && result.failure instanceof UnexpectedAnswer,
      JSON.stringify(result)
    );
  }
});

test("a promotion gives its label and its price beside the usual one", () => {
  const badges = [
    { description: "Partner", type: "PARTNER" },
    { description: "30%", type: "PERCENTAGE_PROMOTION" },
  ];
  assert.deepEqual(
    toProduct({
      ...card,
      offer: {
        ...card.offer,
        badges,
        price: { effectiveValue: 11.85 },
        promotionPrice: { effectiveValue: 8.31 },
      },
    }),
    { ...product, offer: { label: "30%", price: 831 }, price: 1185 }
  );
});

test("a product whose allergens the shop does not name says nothing of them", async () => {
  const found = await withShop(() =>
    call(viewProduct, { product: "100000001" })
  );
  assert.ok(found._tag === "Success", JSON.stringify(found));
  assert.equal("allergens" in found.success, false);
  assert.equal(
    found.success.ingredients,
    "Water, oats 10%, sunflower oil, salt"
  );
});

test("a search says whether its limit left products out", async () => {
  const result = await withShop(() =>
    Effect.all([
      call(searchProducts, { limit: 1, query: "alpine" }),
      call(searchProducts, { limit: 2, query: "alpine" }),
    ])
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.map(({ looked, mayHaveMore }) => ({ looked, mayHaveMore })),
    [
      { looked: 1, mayHaveMore: true },
      { looked: 2, mayHaveMore: false },
    ]
  );
});

test("favourites may go on when they fill the setting or the caller's limit", async () => {
  const result = await withShop(
    () =>
      Effect.all([
        call(listFavourites, {}),
        call(listFavourites, { limit: 1 }),
        call(listFavourites, { limit: 4 }),
      ]),
    { settings: { searchLimit: 2 } }
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.map(({ products, mayHaveMore }) => [
      products.length,
      mayHaveMore,
    ]),
    [
      [2, true],
      [1, true],
      [3, false],
    ]
  );
});

test("offers lists only what is on offer", async () => {
  const result = await withShop(() => call(listOffers, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.products.map((each) => each.id),
    ["100000003", "100000005"]
  );
  assert.equal(result.success.mayHaveMore, false);
  assert.equal(result.success.looked, 2);
  assert.deepEqual(result.success.unreadable, { cards: 0, hits: 0 });
  assert.ok(result.success.products.every((each) => each.offer !== undefined));
  const one = await withShop(() => call(listOffers, { limit: 1 }));
  assert.ok(one._tag === "Success");
  assert.equal(one.success.mayHaveMore, true);
  assert.deepEqual(
    one.success.products.map((each) => each.id),
    ["100000003"]
  );
});

test("offers report a full search even when no card shows an offer", async () => {
  const items = Array.from({ length: 100 }, (_, id) => ({
    id,
    type: "PRODUCT",
  }));
  const result = await withShop(() => call(listOffers, { query: "drink" }), {
    webSessions: catalogueAnswer(
      items,
      items.map(({ id }) => ({ ...card, uid: id }))
    ),
  });
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    looked: 100,
    mayHaveMore: true,
    products: [],
    unreadable: { cards: 0, hits: 0 },
  });
});

test("an unreadable card cannot rule out an offer", async () => {
  const result = await withShop(() => call(listOffers, { query: "drink" }), {
    webSessions: catalogueAnswer(
      [
        { id: card.uid, type: "PRODUCT" },
        { id: 2, type: "PRODUCT" },
      ],
      [card, { uid: 2 }]
    ),
  });
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    looked: 1,
    mayHaveMore: true,
    products: [],
    unreadable: { cards: 1, hits: 0 },
  });
});

/** The ids of what is on offer among what the search finds for a word. */
const offered = async (
  input: { limit?: number; query: string },
  mayHaveMore = false
) => {
  const result = await withShop(() => call(listOffers, input));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.mayHaveMore, mayHaveMore);
  return result.success.products.map((each) => each.id);
};

test("offers with a word are what is on offer among what the search finds", async () => {
  // Alpine's milk comes before its cheese and is on no offer: one offer asked for is the cheese.
  assert.deepEqual(await offered({ limit: 1, query: "alpine" }), ["100000005"]);
  // Both offers are found by a "g": no more come back than asked for.
  assert.deepEqual(await offered({ query: "g" }), ["100000003", "100000005"]);
  assert.deepEqual(await offered({ limit: 1, query: "g" }, true), [
    "100000003",
  ]);
  assert.deepEqual(await offered({ query: "milk" }), []);
  assert.deepEqual(await offered({ query: "nothing sold here" }), []);
});

test("a second factor the shop wants is NeedsPerson; a 429 is RateLimited, not retried", async () => {
  const person = await withShop(({ shop }) =>
    Effect.sync(() => {
      shop.control.needPerson("second_factor");
    }).pipe(Effect.andThen(call(viewCart, {})))
  );
  assert.ok(person._tag === "Failure" && person.failure instanceof NeedsPerson);
  assert.equal(person.failure.why, "second_factor");
  let requests = 0;
  const limited = await withShop(({ shop }) =>
    Effect.sync(() => {
      shop.control.limit(5);
    }).pipe(
      Effect.andThen(call(viewCart, {})),
      Effect.ensuring(
        Effect.sync(() => (requests = shop.state.requests.length))
      )
    )
  );
  assert.ok(
    limited._tag === "Failure" && limited.failure instanceof RateLimited
  );
  assert.equal(limited.failure.retryAfterSeconds, 30);
  assert.equal(requests, 1);
});

/** A request as one account. */
const asAccount = (account: string) =>
  ({
    account,
    guest: false,
    method: "GET",
    path: "/customer/public/v1/addresses",
  }) as const;

test("requests for one account go at a person's pace; another account's do not wait", async () => {
  const sent: string[] = [];
  const counting = Layer.succeed(Route, {
    send: (request) =>
      Effect.sync(() => {
        sent.push(request.account ?? "default");
        return { body: null, status: 200 };
      }),
  });
  const route = paced(Effect.succeed(Duration.millis(300))).pipe(
    Layer.provide(counting)
  );
  const sends = Effect.gen(function* pacing() {
    const shop = yield* Route;
    yield* shop.send(asAccount("a"));
    const second = yield* Effect.forkChild(shop.send(asAccount("a")));
    yield* shop.send(asAccount("b"));
    yield* Effect.yieldNow;
    const beforeGap = [...sent];
    yield* TestClock.adjust("299 millis");
    yield* Effect.yieldNow;
    const justBefore = [...sent];
    yield* TestClock.adjust("1 millis");
    yield* Fiber.join(second);
    return { beforeGap, justBefore, after: [...sent] };
  });
  const result = await Effect.runPromise(
    sends.pipe(
      Effect.provide(route.pipe(Layer.provideMerge(TestClock.layer())))
    )
  );
  // b's request did not wait behind a's; a's second waited exactly the gap.
  assert.deepEqual(result.beforeGap, ["a", "b"]);
  assert.deepEqual(result.justBefore, ["a", "b"]);
  assert.deepEqual(result.after, ["a", "b", "a"]);
});

test("the cart adds to what is there, sets, removes and keeps a substitution rule", async () => {
  const result = await withShop(() =>
    Effect.gen(function* cart() {
      const added = yield* call(addToCart, {
        product: "100000001",
        quantity: 3,
      });
      const set = yield* call(setInCart, { product: "100000004", quantity: 2 });
      const substituted = yield* call(substituteInCart, {
        product: "100000004",
        substitution: { product: "100000009" },
      });
      const removed = yield* call(removeFromCart, { product: "100000001" });
      return { added, removed, set, substituted };
    })
  );
  assert.ok(result._tag === "Success");
  const { added, removed, set, substituted } = result.success;
  assert.equal(added.lines[0]?.quantity, 5);
  assert.equal(added.total, 975);
  assert.equal(set.lines.length, 2);
  assert.deepEqual(
    substituted.lines.find((line) => line.product.id === "100000004")
      ?.substitution,
    { product: "100000009" }
  );
  assert.deepEqual(
    removed.lines.map((line) => [
      line.product.id,
      line.quantity,
      line.substitution,
    ]),
    [["100000004", 2, { product: "100000009" }]]
  );
});

test("the cart says which products cannot be delivered now", async () => {
  const result = await withShop(({ shop }) =>
    Effect.sync(() => {
      shop.control.setAvailable("100000001", false);
    }).pipe(Effect.andThen(call(viewCart, {})))
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.unavailable, ["100000001"]);
});

test("an unknown product is the shop's refusal", async () => {
  const result = await withShop(() =>
    call(addToCart, { product: "999999999" })
  );
  assert.ok(result._tag === "Failure" && result.failure instanceof ShopRefused);
  assert.equal(result.failure.status, 400);
});

test("the usual: a shopping list goes into the cart in one call", async () => {
  const result = await withShop(() =>
    Effect.gen(function* theUsual() {
      const lists = yield* call(listLists, {});
      const usual = lists.lists.find((list) => list.name === "The usual");
      assert.equal(usual?.shared, true);
      const list = yield* call(viewList, { list: usual?.id ?? "" });
      assert.equal(list.items.length, 3);
      const favourites = yield* call(listFavourites, {});
      assert.equal(favourites.products.length, 3);
      return yield* call(listToCart, { list: usual?.id ?? "" });
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.lines.map((line) => [line.product.id, line.quantity]),
    [
      ["100000001", 2],
      ["100000004", 1],
      ["100000006", 1],
      ["100000010", 4],
    ]
  );
});

test("the cart is the newest list, named, with what is no product and what is no longer sold", async () => {
  const result = await withShop(({ shop }) =>
    Effect.sync(() => {
      // Not the first the shop gives: the one made last.
      shop.control.dateList("usual1", "2026-12-24T10:00:00Z");
      shop.control.putInList("usual1", "100000099", 1);
      shop.control.saves(15);
    }).pipe(Effect.andThen(call(viewCart, {})))
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const { lines, name, others, total, unavailable } = result.success;
  assert.equal(name, "The usual");
  assert.deepEqual(
    lines.map((line) => [line.product.id, line.quantity]),
    [
      ["100000004", 1],
      ["100000006", 1],
      ["100000010", 4],
    ]
  );
  assert.equal(others, 1);
  assert.deepEqual(unavailable, ["100000099"]);
  // The shop's own estimate, not the lines' sum.
  assert.equal(
    lines.reduce((sum, line) => sum + line.total, 0),
    1015
  );
  assert.equal(total, 1000);
});

test("an account without a list has no cart, and says so", async () => {
  const result = await withShop(({ shop }) =>
    Effect.sync(() => {
      shop.control.dropLists();
    }).pipe(Effect.andThen(call(viewCart, {})))
  );
  assert.ok(result._tag === "Failure");
  assert.ok(result.failure instanceof UnexpectedAnswer);
  assert.match(result.failure.message, /no shopping list/u);
});

test("an answer in another shape names the fields that do not fit, never what they hold", async () => {
  const result = await withShop(() => call(viewCart, {}), {
    webSessions: () =>
      Effect.succeed({
        account: "default",
        body: [{ itemsCount: "a private word", shoppingListName: 7 }],
        status: 200,
      }),
  });
  assert.ok(result._tag === "Failure");
  assert.ok(result.failure instanceof UnexpectedAnswer);
  assert.match(
    result.failure.message,
    /at \*\.itemsCount: text, \*\.shoppingListId: missing, \*\.shoppingListName: a number\)/u
  );
  assert.ok(!result.failure.message.includes("private"));
});

/** The shop, with its answer to one address replaced. */
const shopSaying = (
  path: string,
  answer: { body: Schema.Json; status: number }
) => {
  const shop = makeShop({ today: TODAY });
  return {
    shop,
    webSessions: (input: typeof json.input.Type) =>
      throughShop(
        shop,
        []
      )(input).pipe(
        Effect.map((given) =>
          input.path.endsWith(path) ? { ...given, ...answer } : given
        )
      ),
  };
};

test("a list whose id web-sessions withheld is said to be that, not another shape", async () => {
  const list = { itemsCount: 0, shoppingListName: "Some list" };
  const result = await withShop(
    () => call(listLists, {}).pipe(Effect.flip),
    shopSaying("/lists/overview", {
      body: [{ ...list, shoppingListId: "[withheld]" }],
      status: 200,
    })
  );
  assert.ok(result._tag === "Success", String(result));
  assert.match(
    result.success.message,
    /\(at \*\.shoppingListId: withheld by web-sessions\)/u
  );
});

/** The stand-in's own names for its lists, and the numbers a shop could give them instead. */
const NUMBERED = [
  ["cart1", 71],
  ["usual1", 72],
] as const;

const NUMBER_OF = new Map<Schema.Json | undefined, number>(NUMBERED);
const NAME_OF = new Map<Schema.Json | undefined, string>(
  NUMBERED.flatMap(([name, number]) => [
    [number, name],
    // In a query a number is text.
    [String(number), name],
  ])
);

const isRecord = (value: Schema.Json): value is Schema.JsonObject =>
  Predicate.isObject(value);

/** A value with every `shoppingListId` in it said the other way. */
const withListIds = (
  value: Schema.Json,
  said: ReadonlyMap<Schema.Json | undefined, Schema.Json>
): Schema.Json => {
  if (Array.isArray(value)) {
    return value.map((each: Schema.Json) => withListIds(each, said));
  }
  if (!isRecord(value)) {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, each]) => [
      key,
      key === "shoppingListId"
        ? (said.get(each) ?? each)
        : withListIds(each, said),
    ])
  );
};

test("a shop that numbers its lists is read all the same, and is asked by the number it gave", async () => {
  const shop = makeShop({ today: TODAY });
  const asked: (typeof json.input.Type)[] = [];
  const result = await withShop(
    () =>
      Effect.gen(function* reading() {
        const { lists } = yield* call(listLists, {});
        const usual = yield* call(viewList, { list: "72" });
        const cart = yield* call(setInCart, {
          product: "100000004",
          quantity: 2,
        });
        return { cart, lists, usual };
      }),
    {
      shop,
      webSessions: (input) => {
        asked.push(input);
        const { shoppingListId, ...query } = input.query ?? {};
        const name = NAME_OF.get(shoppingListId);
        return throughShop(
          shop,
          []
        )({
          ...input,
          body: withListIds(input.body ?? null, NAME_OF),
          query:
            name === undefined ? query : { ...query, shoppingListId: name },
        }).pipe(
          Effect.map((answer) => ({
            ...answer,
            body: withListIds(answer.body, NUMBER_OF),
          }))
        );
      },
    }
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const { cart, lists, usual } = result.success;
  assert.deepEqual(lists.map(({ id }) => id).toSorted(), ["71", "72"]);
  assert.equal(usual.id, "72");
  assert.equal(
    cart.lines.find((line) => line.product.id === "100000004")?.quantity,
    2
  );
  const change = asked.find(({ method }) => method === "PUT");
  assert.partialDeepStrictEqual(change?.body, { shoppingListId: 71 });
});

test("several lists without a date are no guess at which one is the cart", async () => {
  const list = { itemsCount: 0, shoppingListName: "Some list" };
  const result = await withShop(
    () => call(viewCart, {}),
    shopSaying("/lists/overview", {
      body: [
        { ...list, shoppingListId: "a" },
        { ...list, createdAt: null, shoppingListId: "b" },
      ],
      status: 200,
    })
  );
  assert.ok(result._tag === "Failure");
  assert.ok(result.failure instanceof UnexpectedAnswer);
  assert.match(result.failure.message, /cannot be told from the others/u);
});

/** An entry of a list of another type than a product. */
const item = (type: string) => ({ id: type, quantity: 1, type });

test("a promotion in no category is left out as in the shop; other entries are counted", async () => {
  const result = await withShop(
    () => call(viewCart, {}),
    shopSaying("/list/details", {
      body: {
        categories: [
          { id: 0, items: [item("GROUPED_PROMOTION"), item("INGREDIENT")] },
          { id: 3, items: [item("GROUPED_PROMOTION")] },
        ],
        name: "Basket",
        shoppingListId: "cart1",
      },
      status: 200,
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, {
    lines: [],
    name: "Basket",
    others: 2,
    total: 0,
    unavailable: [],
  });
});

test("a cart without an estimate, and with more of a product than one may add, is still read", async () => {
  const result = await withShop(
    () => call(viewCart, {}),
    shopSaying("/list/details", {
      body: {
        categories: [
          {
            id: 1,
            items: [{ id: 100_000_001, quantity: 120, type: "PRODUCT" }],
          },
        ],
        name: "Basket",
        shoppingListId: "cart1",
        totals: { onlineTotal: { limitedCategories: [] } },
      },
      status: 200,
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.lines[0]?.quantity, 120);
  assert.equal(result.success.total, 120 * 195);
});

/** An entry of a list that names a product, so many of it. */
const amountOf = (id: number, quantity: number) => ({
  id,
  quantity,
  type: "PRODUCT",
});

test("without the shop's estimate the total leaves out what cannot be delivered, and an entry of none is no line", async () => {
  const saying = shopSaying("/list/details", {
    body: {
      categories: [
        {
          id: 1,
          items: [
            amountOf(100_000_001, 1),
            amountOf(100_000_002, 1),
            amountOf(100_000_004, 0),
          ],
        },
      ],
      name: "Basket",
      shoppingListId: "cart1",
    },
    status: 200,
  });
  saying.shop.control.setAvailable("100000002", false);
  const result = await withShop(() => call(viewCart, {}), saying);
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.total, 195);
  assert.deepEqual(result.success.unavailable, ["100000002"]);
  assert.equal(result.success.lines.length, 2);
});

test("a list names what cannot be bought online, with a card that says so or without one", async () => {
  const result = await withShop(({ shop }) =>
    Effect.sync(() => {
      shop.control.setAvailable("100000004", false);
      shop.control.putInList("usual1", "100000099", 1);
    }).pipe(Effect.andThen(call(viewList, { list: "usual1" })))
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success.unavailable, ["100000004", "100000099"]);
  assert.equal(result.success.items.length, 3);
});

test("a substitute named in an odd way is an answer in another shape", async () => {
  const result = await withShop(
    () => call(viewCart, {}),
    shopSaying("/list/details", {
      body: {
        categories: [
          {
            id: 1,
            items: [
              {
                ...amountOf(100_000_001, 1),
                replacement: { mode: "PRODUCT", productId: "1/2" },
              },
            ],
          },
        ],
        name: "Basket",
        shoppingListId: "cart1",
      },
      status: 200,
    })
  );
  assert.ok(result._tag === "Failure");
  assert.ok(result.failure instanceof UnexpectedAnswer);
  assert.match(result.failure.message, /replacement\.productId/u);
});

test("a substitute's id as a number, or none where none is wanted, hides no list", async () => {
  const result = await withShop(
    () => call(viewCart, {}),
    shopSaying("/list/details", {
      body: {
        categories: [
          {
            id: 1,
            items: [
              {
                ...amountOf(100_000_001, 1),
                replacement: { mode: "PRODUCT", productId: 100_000_002 },
              },
              {
                ...amountOf(100_000_002, 1),
                replacement: { mode: "SIMILAR", productId: null },
              },
            ],
          },
        ],
        name: "Basket",
        shoppingListId: "cart1",
      },
      status: 200,
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(
    result.success.lines.map(({ substitution }) => substitution),
    [{ product: "100000002" }, "similar"]
  );
});

test("a coupon or voucher id that could change an address is an answer in another shape", async () => {
  const coupon = await withShop(
    () => call(listCoupons, {}),
    shopSaying("/cumulus-coupons", {
      body: [
        {
          discountType: "FREE_ITEM",
          ean: "1/2",
          name: "A treat",
          status: "AVAILABLE",
        },
      ],
      status: 200,
    })
  );
  assert.ok(coupon._tag === "Failure");
  assert.ok(coupon.failure instanceof UnexpectedAnswer);
  assert.match(coupon.failure.message, /\*\.ean/u);
  const voucher = await withShop(
    () => call(listVouchers, {}),
    shopSaying("/cumulus-bons", {
      body: [{ balance: 5, id: "1/2" }],
      status: 200,
    })
  );
  assert.ok(voucher._tag === "Failure");
  assert.ok(voucher.failure instanceof UnexpectedAnswer);
});

test("a receipt's date and id that cannot be read are left out, and the log names the fields, never what they hold", async () => {
  const receipt = {
    amount: 1,
    cumulusPoints: 0,
    storeName: "Sampletown",
  };
  let seen: readonly WideEvent[] = [];
  const result = await withShop(
    (world) =>
      call(listReceipts, {}).pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            seen = eventOf(world, listReceipts.id);
          })
        )
      ),
    shopSaying("/receipts", {
      body: [
        // An id that could change the address it goes into is none.
        {
          ...receipt,
          janeSample: "a private word",
          purchaseDate: "a private day",
          transactionId: "../2026/12",
        },
        { ...receipt, date: "2026-12-01", transactionId: 12 },
        { ...receipt, date: "2026-12-01T10:00:00", transactionId: "r-1" },
        // No such day, and a number that lost digits on its way.
        { ...receipt, date: "2026-02-30", transactionId: 2 ** 60 },
      ],
      status: 200,
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.mayHaveMore, false);
  const told = { points: 0, store: "Sampletown", total: 100 };
  assert.deepEqual(result.success.receipts, [
    told,
    { ...told, date: "2026-12-01", id: "12" },
    { ...told, date: "2026-12-01T10:00:00", id: "r-1" },
    told,
  ]);
  assert.partialDeepStrictEqual(seen[0]?.cumulus, {
    receipt_dates: ["missing", "text"],
    receipt_fields: ["purchaseDate", "transactionId"],
    receipt_ids: ["text", "a number"],
    receipt_other_fields: 4,
  });
  assert.doesNotMatch(
    JSON.stringify(seen),
    /private|janeSample|Sampletown|2026\/12/u
  );
});

test("a list is shared when somebody besides its owner is on it", async () => {
  const result = await withShop(() => call(listLists, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.lists.map(({ name, shared }) => [name, shared]),
    [
      ["Basket", false],
      ["The usual", true],
    ]
  );
});

test("the cart's own list put in the cart leaves it as it is", async () => {
  const result = await withShop(() => call(listToCart, { list: "cart1" }));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.lines[0]?.quantity, 2);
});

test("a customer without a Cumulus card or receipts is told so, not that the shop refused", async () => {
  const none = await withShop(
    () => call(viewCumulus, {}),
    shopSaying("/cumulus-profile", { body: null, status: 404 })
  );
  assert.ok(none._tag === "Failure" && none.failure instanceof NotFound);
  assert.equal(none.failure.message, "No Cumulus card on this account.");
  const receipts = await withShop(
    () => call(listReceipts, {}),
    shopSaying("/receipts", { body: null, status: 404 })
  );
  assert.ok(receipts._tag === "Success", JSON.stringify(receipts));
  assert.deepEqual(receipts.success.receipts, []);
});

test("receipts that fill the limit say that there may be more", async () => {
  const receipt = { amount: 1, cumulusPoints: 0, storeName: "Sampletown" };
  const result = await withShop(
    () =>
      Effect.all([
        call(listReceipts, { limit: 2 }),
        call(listReceipts, { limit: 3 }),
      ]),
    shopSaying("/receipts", { body: [receipt, receipt], status: 200 })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(
    result.success.map(({ mayHaveMore }) => mayHaveMore),
    [true, false]
  );
});

test("a coupon whose minimum cannot be read says that there may be one, and hides no other", async () => {
  const coupon = {
    discountType: "FREE_ITEM",
    ean: "1",
    name: "A treat",
    status: "AVAILABLE",
  };
  const result = await withShop(
    () => call(listCoupons, {}),
    shopSaying("/cumulus-coupons", {
      body: [
        { ...coupon, minimumPurchase: { some: "shape" } },
        { ...coupon, minimumPurchase: 50 },
        { ...coupon, minimumPurchase: null },
      ],
      status: 200,
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(
    result.success.coupons.map((each) => [
      each.minimumPurchase,
      each.minimumPurchaseUnknown,
    ]),
    [
      [undefined, true],
      [5000, undefined],
      [undefined, undefined],
    ]
  );
});

test("a coupon that names no amount is described by its name", async () => {
  const coupon = { ean: "1", name: "A treat", status: "AVAILABLE" };
  const result = await withShop(
    () => call(listCoupons, {}),
    shopSaying("/cumulus-coupons", {
      body: [
        { ...coupon, discountType: "FIXED_AMOUNT" },
        { ...coupon, discountType: "FREE_ITEM" },
      ],
      status: 200,
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(
    result.success.coupons.map(({ discount }) => discount),
    ["A treat", "free item"]
  );
});
