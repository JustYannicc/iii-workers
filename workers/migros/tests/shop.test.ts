import assert from "node:assert/strict";
import { test } from "node:test";

import { Duration, Effect, Fiber, Layer } from "effect";
import { TestClock } from "effect/testing";
import { call } from "iii-effect";

import {
  addToCart,
  listFavourites,
  listLists,
  listOffers,
  listToCart,
  NeedsAnotherRoute,
  NeedsPerson,
  NotFound,
  RateLimited,
  removeFromCart,
  searchProducts,
  setInCart,
  ShopRefused,
  substituteInCart,
  viewCart,
  viewList,
  viewProduct,
} from "../src/contracts.ts";
import { paced, Route } from "../src/route.ts";
import { eventOf, withShop } from "./fixtures.ts";

await test("search finds products with price in centimes, offer and availability", async () => {
  const result = await withShop(() =>
    call(searchProducts, { query: "spaghetti" })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.products, [
    {
      available: true,
      id: "100000003",
      name: "Spaghetti",
      offer: { label: "3 for 2", price: 73, until: "2099-12-31" },
      onlineOnly: false,
      price: 110,
      size: "500 g",
      unitPrice: "0.22/100g",
    },
  ]);
});

await test("a wide event names the route and status, never a body", async () => {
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

await test("a product reads with allergens and origin; an unknown one is NotFound", async () => {
  const found = await withShop(() =>
    call(viewProduct, { product: "100000002" })
  );
  assert.ok(found._tag === "Success");
  assert.deepEqual(found.success.allergens, ["milk"]);
  assert.equal(found.success.origin, "Switzerland");
  const missing = await withShop(() => call(viewProduct, { product: "999" }));
  assert.ok(missing._tag === "Failure" && missing.failure instanceof NotFound);
});

await test("offers lists only what is on offer", async () => {
  const result = await withShop(() => call(listOffers, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.products.map((each) => each.id),
    ["100000003", "100000005"]
  );
});

await test("until the web sessions route runs, every call refuses naming it", async () => {
  for (const effect of [
    call(searchProducts, { query: "milk" }).pipe(Effect.asVoid),
    call(viewCart, {}).pipe(Effect.asVoid),
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- each call gets its own stand-in, one after another
    const result = await withShop(() => effect, { route: "waiting" });
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NeedsAnotherRoute
    );
    assert.match(result.failure.route, /web-sessions/u);
  }
});

await test("a second factor the shop wants is NeedsPerson; a 429 is RateLimited, not retried", async () => {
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

await test("requests for one account go at a person's pace; another account's do not wait", async () => {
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

await test("the cart adds to what is there, sets, removes and keeps a substitution rule", async () => {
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

await test("the cart says which products cannot be delivered now", async () => {
  const result = await withShop(({ shop }) =>
    Effect.sync(() => {
      shop.control.setAvailable("100000001", false);
    }).pipe(Effect.andThen(call(viewCart, {})))
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.unavailable, ["100000001"]);
});

await test("an unknown product is the shop's refusal", async () => {
  const result = await withShop(() =>
    call(addToCart, { product: "999999999" })
  );
  assert.ok(result._tag === "Failure" && result.failure instanceof ShopRefused);
  assert.equal(result.failure.status, 400);
});

await test("the usual: a shopping list goes into the cart in one call", async () => {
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
