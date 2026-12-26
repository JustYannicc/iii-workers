import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import { call, CallFailed } from "iii-effect";
import { test } from "vitest";
import type { json } from "web-sessions/contracts";

import {
  addToCart,
  listOrders,
  listWatches,
  onCartUnavailable,
  onOrderChanged,
  onSlotOpened,
  prepareCheckout,
  unwatchSlots,
  watchCheck,
  watchSlots,
} from "../src/contracts.ts";
import { makeShop } from "../stand-in/shop.ts";
import {
  ACCOUNT,
  eventOf,
  placeApproved,
  lookNow,
  SLOT,
  throughShop,
  TODAY,
  withShop,
} from "./fixtures.ts";

const raised = (
  world: Parameters<Parameters<typeof withShop>[0]>[0],
  kind: string
) => eventOf(world, `migros::on-${kind}`).length;

test("an order's state changes are raised once each, past orders not at all", async () => {
  const result = await withShop((world) =>
    Effect.gen(function* orders() {
      yield* lookNow;
      const first = raised(world, "order-changed");
      const { expires: _, ...quote } = yield* call(prepareCheckout, {
        account: ACCOUNT,
        slot: SLOT,
      });
      const { order } = yield* placeApproved({ ...quote, account: ACCOUNT });
      yield* lookNow;
      const placed = raised(world, "order-changed");
      world.shop.control.setOrderStatus(order, "IN_DELIVERY");
      yield* lookNow;
      yield* lookNow;
      return { first, placed, total: raised(world, "order-changed") };
    })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.first, 0);
  assert.equal(result.success.placed, 1);
  assert.equal(result.success.total, 2);
});

test("a product newly out of stock in the cart is raised once", async () => {
  let out = 0;
  await withShop((world) =>
    Effect.gen(function* events() {
      yield* lookNow;
      world.shop.control.setAvailable("100000001", false);
      yield* lookNow;
      yield* lookNow;
      out = raised(world, "cart-unavailable");
    })
  );
  assert.equal(out, 1);
});

test("a product the shop stops selling is raised once too, though it has no name any more", async () => {
  let out = 0;
  await withShop((world) =>
    Effect.gen(function* events() {
      yield* lookNow;
      world.shop.control.putInList("cart1", "100000099", 1);
      yield* lookNow;
      yield* lookNow;
      out = raised(world, "cart-unavailable");
    })
  );
  assert.equal(out, 1);
});

for (const [what, cards] of [
  ["a card in an odd shape", [{ uid: "not a number" }]],
  ["no card at all", []],
] as const) {
  test(`${what} says nothing of what the shop still sells`, async () => {
    let odd = false;
    let during = -1;
    let after = -1;
    const shop = makeShop({ today: TODAY });
    await withShop(
      (world) =>
        Effect.gen(function* events() {
          yield* lookNow;
          odd = true;
          yield* lookNow;
          during = raised(world, "cart-unavailable");
          // Really gone at the next look, it is still told.
          odd = false;
          shop.control.putInList("cart1", "100000099", 1);
          yield* lookNow;
          after = raised(world, "cart-unavailable");
        }),
      {
        shop,
        webSessions: (input) =>
          throughShop(
            shop,
            []
          )(input).pipe(
            Effect.map((answer) =>
              odd && input.path.endsWith("/product-cards")
                ? { ...answer, body: cards }
                : answer
            )
          ),
      }
    );
    assert.deepEqual([during, after], [0, 1]);
  });
}

const cardsOf = Schema.decodeUnknownSync(Schema.Array(Schema.Json));

/** The shop with two products in the cart, whose first card can be made one nobody can read. */
const withOddCard = () => {
  const state = { odd: false };
  const shop = makeShop({ today: TODAY });
  shop.control.putInList("cart1", "100000002", 1);
  const webSessions = (input: typeof json.input.Type) =>
    throughShop(
      shop,
      []
    )(input).pipe(
      Effect.map((answer) =>
        state.odd && input.path.endsWith("/product-cards")
          ? {
              ...answer,
              body: [{ uid: "not a number" }, ...cardsOf(answer.body).slice(1)],
            }
          : answer
      )
    );
  return { options: { shop, webSessions }, shop, state };
};

test("one unreadable card among others says nothing of its product, and hides no other", async () => {
  const { options, shop, state } = withOddCard();
  const told: number[] = [];
  await withShop(
    (world) =>
      Effect.gen(function* events() {
        yield* lookNow;
        state.odd = true;
        yield* lookNow;
        told.push(raised(world, "cart-unavailable"));
        // Gone while the look is unsure: told at the next sure one, once.
        shop.control.putInList("cart1", "100000099", 1);
        yield* lookNow;
        told.push(raised(world, "cart-unavailable"));
        // Another whose card can be read and says so: told at once.
        shop.control.setAvailable("100000002", false);
        yield* lookNow;
        told.push(raised(world, "cart-unavailable"));
        state.odd = false;
        yield* lookNow;
        yield* lookNow;
        told.push(raised(world, "cart-unavailable"));
      }),
    options
  );
  assert.deepEqual(told, [0, 0, 1, 2]);
});

test("a cart so long that its cards come in parts is sure only when each part says something", async () => {
  let told = -1;
  await withShop((world) =>
    Effect.gen(function* events() {
      // The first 200 hold one product the shop sells; the rest are answered with nothing.
      for (let more = 0; more < 205; more += 1) {
        world.shop.control.putInList("cart1", String(300_000_000 + more), 1);
      }
      yield* lookNow;
      told = raised(world, "cart-unavailable");
    })
  );
  assert.equal(told, 0);
});

test("a product told as gone is not told again after an unsure look", async () => {
  const { options, shop, state } = withOddCard();
  const told: number[] = [];
  await withShop(
    (world) =>
      Effect.gen(function* events() {
        shop.control.putInList("cart1", "100000099", 1);
        yield* lookNow;
        told.push(raised(world, "cart-unavailable"));
        state.odd = true;
        yield* lookNow;
        state.odd = false;
        yield* lookNow;
        told.push(raised(world, "cart-unavailable"));
      }),
    options
  );
  assert.deepEqual(told, [1, 1]);
});

test("without the guessed addresses the watch still looks at the cart, and asks for nothing else", async () => {
  let out = 0;
  const asked: (typeof json.input.Type)[] = [];
  const shop = makeShop({ today: TODAY });
  await withShop(
    (world) =>
      Effect.gen(function* events() {
        yield* lookNow;
        shop.control.setAvailable("100000001", false);
        yield* lookNow;
        out = raised(world, "cart-unavailable");
      }),
    { guesses: "refused", shop, webSessions: throughShop(shop, asked) }
  );
  assert.equal(out, 1);
  assert.ok(asked.length > 0);
  assert.ok(asked.every(({ path }) => !path.startsWith("/order/")));
});

test("a watched slot that opens is raised; the watch can be listed and ended", async () => {
  const result = await withShop((world) =>
    Effect.gen(function* slots() {
      for (const hour of ["08", "14", "18"]) {
        world.shop.control.fillSlot(`d-20990602-${hour}`);
      }
      const watch = yield* call(watchSlots, {
        days: 1,
        from: "2099-06-02",
        kind: "delivery",
      });
      yield* lookNow;
      const full = raised(world, "slot-opened");
      world.shop.control.freeSlot("d-20990602-18");
      yield* lookNow;
      const opened = raised(world, "slot-opened");
      const listed = yield* call(listWatches, {});
      const ended = yield* call(unwatchSlots, { watch: watch.id });
      return { ended, full, listed, opened };
    })
  );
  assert.ok(result._tag === "Success");
  const { ended, full, listed, opened } = result.success;
  assert.equal(full, 0);
  assert.equal(opened, 1);
  assert.equal(listed.watches.length, 1);
  assert.equal(ended.ended, true);
});

test("the scheduled look skips while the last one is recent, and when the watch is off", async () => {
  const result = await withShop((world) =>
    Effect.gen(function* throttled() {
      yield* call(watchCheck, {});
      const after = world.shop.state.requests.length;
      yield* call(watchCheck, {});
      return { after, now: world.shop.state.requests.length };
    })
  );
  assert.ok(result._tag === "Success");
  assert.ok(result.success.after > 0);
  assert.equal(result.success.now, result.success.after);
  const off = await withShop(
    (world) =>
      call(watchCheck, {}).pipe(
        Effect.map(() => world.shop.state.requests.length)
      ),
    { settings: { watch: false } }
  );
  assert.ok(off._tag === "Success");
  assert.equal(off.success, 0);
});

const EVENTS = new Set([
  onCartUnavailable.id,
  onOrderChanged.id,
  onSlotOpened.id,
]);

for (const code of ["TIMEOUT", "FORBIDDEN"] as const) {
  for (const failing of EVENTS) {
    test(`${failing} is raised at the next look when its raise failed (${code}), not a third time`, async () => {
      let fails = false;
      let tried: string[] = [];
      const result = await withShop(
        (world) =>
          Effect.gen(function* failingOnce() {
            world.shop.control.fillSlot("d-20990602-18");
            yield* call(watchSlots, {
              days: 1,
              from: "2099-06-02",
              kind: "delivery",
            });
            const { expires: _, ...quote } = yield* call(prepareCheckout, {
              account: ACCOUNT,
              slot: SLOT,
            });
            const { order } = yield* placeApproved({
              ...quote,
              account: ACCOUNT,
            });
            yield* call(addToCart, { product: "100000001", quantity: 1 });
            yield* lookNow;

            // One change of each kind in one look; one of them does not land.
            world.shop.control.setOrderStatus(order, "IN_DELIVERY");
            world.shop.control.setAvailable("100000001", false);
            world.shop.control.freeSlot("d-20990602-18");
            tried = [];
            fails = true;
            yield* lookNow;
            const first = tried;
            const said = eventOf(world, watchCheck.id).at(-1);
            tried = [];
            fails = false;
            yield* lookNow;
            const second = tried;
            tried = [];
            yield* lookNow;
            return { first, said, second, third: tried };
          }),
        {
          intercept: (made, proceed) => {
            if (!EVENTS.has(made.functionId)) {
              return proceed;
            }
            // A raise always goes through the engine, even to a function this worker hosts.
            assert.equal(made.dispatch, "remote");
            tried.push(made.functionId);
            return fails && made.functionId === failing
              ? Effect.fail(
                  new CallFailed({
                    code,
                    functionId: made.functionId,
                    message: `the engine answered ${code}`,
                  })
                )
              : proceed;
          },
        }
      );
      assert.ok(result._tag === "Success", JSON.stringify(result));
      const { first, said, second, third } = result.success;
      assert.deepEqual(new Set(first), EVENTS);
      // The look's wide event counts what landed and says what did not, with the engine's code.
      const landed = (id: string) => (id === failing ? 0 : 1);
      assert.partialDeepStrictEqual(said, {
        not_raised: { [failing]: code },
        watch: {
          default: {
            cartUnavailable: landed(onCartUnavailable.id),
            ordersChanged: landed(onOrderChanged.id),
            slotsOpened: landed(onSlotOpened.id),
          },
        },
      });
      assert.deepEqual(second, [failing]);
      assert.deepEqual(third, []);
    });
  }
}

test("a new order whose raise failed is told once, though it is finished by the next look", async () => {
  let fails = true;
  const tried: unknown[] = [];
  const result = await withShop(
    (world) =>
      Effect.gen(function* failingOnce() {
        const { expires: _, ...quote } = yield* call(prepareCheckout, {
          account: ACCOUNT,
          slot: SLOT,
        });
        // The record as it was kept before an order could be untold: read as it is.
        world.state("state::set", {
          key: "seen:",
          scope: "migros",
          value: {
            orders: Object.fromEntries(
              (yield* call(listOrders, {})).orders.map(({ id, state }) => [
                id,
                state,
              ])
            ),
            slots: {},
            unavailable: [],
          },
        });
        const { order } = yield* placeApproved({ ...quote, account: ACCOUNT });
        yield* lookNow;
        world.shop.control.setOrderStatus(order, "DELIVERED");
        fails = false;
        yield* lookNow;
        yield* lookNow;
        return order;
      }),
    {
      intercept: (made, proceed) => {
        if (made.functionId !== onOrderChanged.id) {
          return proceed;
        }
        tried.push(made.payload);
        return fails
          ? Effect.fail(
              new CallFailed({
                code: "TIMEOUT",
                functionId: made.functionId,
                message: "the engine answered TIMEOUT",
              })
            )
          : proceed;
      },
    }
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const order = result.success;
  assert.deepEqual(tried, [
    { order, to: "placed" },
    { order, to: "delivered" },
  ]);
});
