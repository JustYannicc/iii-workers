import assert from "node:assert/strict";

import { Duration, Effect, Fiber, Layer } from "effect";
import type { Schema } from "effect";
import { TestClock } from "effect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  addToCart,
  listFavourites,
  listLists,
  listOffers,
  listToCart,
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
  viewList,
  viewProduct,
} from "../src/contracts.ts";
import {
  toProduct,
  toProductDetail,
  unknownBadges,
} from "../src/migros/wire.ts";
import { paced, Route } from "../src/route.ts";
import { eventOf, withShop } from "./fixtures.ts";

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
  assert.ok(text.includes("GET /shopping-list/public/v2/list/details"));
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
  assert.deepEqual(result.success.products, []);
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

const answering = async (hits: Schema.Json, cards: Schema.Json) =>
  await withShop(() => call(searchProducts, { query: "joghurt" }), {
    webSessions: ({ path }) =>
      Effect.succeed({
        account: "_guest",
        body: path.endsWith("/search") ? { items: hits } : cards,
        status: 200,
      }),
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

test("offers lists only what is on offer", async () => {
  const result = await withShop(() => call(listOffers, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.products.map((each) => each.id),
    ["100000003", "100000005"]
  );
  assert.ok(result.success.products.every((each) => each.offer !== undefined));
  const one = await withShop(() => call(listOffers, { limit: 1 }));
  assert.ok(one._tag === "Success");
  assert.deepEqual(
    one.success.products.map((each) => each.id),
    ["100000003"]
  );
});

/** The ids of what is on offer among what the search finds for a word. */
const offered = async (input: { limit?: number; query: string }) => {
  const result = await withShop(() => call(listOffers, input));
  assert.ok(result._tag === "Success");
  return result.success.products.map((each) => each.id);
};

test("offers with a word are what is on offer among what the search finds", async () => {
  // Alpine's milk comes before its cheese and is on no offer: one offer asked for is the cheese.
  assert.deepEqual(await offered({ limit: 1, query: "alpine" }), ["100000005"]);
  // Both offers are found by a "g": no more come back than asked for.
  assert.deepEqual(await offered({ query: "g" }), ["100000003", "100000005"]);
  assert.deepEqual(await offered({ limit: 1, query: "g" }), ["100000003"]);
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
