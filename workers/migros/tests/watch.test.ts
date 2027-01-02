import assert from "node:assert/strict";

import { withConnect } from "connect/testing";
import { Effect, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import type { WideEvent } from "evlog";
import { call, CallFailed, implement, serve } from "iii-effect";
import { test } from "vitest";
import { json } from "web-sessions/contracts";

import {
  addToCart,
  listOrders,
  lookAtSlots,
  onAccountRemoved,
  onCartUnavailable,
  onOrderChanged,
  slotEvent,
  slotWatchStatus,
  prepareCheckout,
  unwatchSlots,
  watchCheck,
  watchSlots,
} from "../src/contracts.ts";
import { webSessions as webSessionsRoute } from "../src/migros/web-sessions.ts";
import { settings } from "../src/settings.ts";
import { slotWatching } from "../src/slot-watch.ts";
import { makeShop } from "../stand-in/shop.ts";
import {
  ACCOUNT,
  defaults,
  eventOf,
  placeApproved,
  lookNow,
  SLOT,
  throughShop,
  TODAY,
  withShop,
} from "./fixtures.ts";
import type { World } from "./fixtures.ts";

const raised = (world: World, kind: string) =>
  eventOf(world, `migros::on-${kind}`).length;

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
      world.shop.control.setOrderStatus(order, "SENT");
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
  const webSessions = (input: World["asked"][number]) =>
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

/** What each look logged, by its level. */
const loggedBy = (looks: readonly WideEvent[]) =>
  looks.map(({ requestLogs }) =>
    Array.isArray(requestLogs)
      ? requestLogs.map(({ level, message }) => `${level}: ${message}`)
      : []
  );

test("a part of the look that keeps failing is logged once, and once more when it is over", async () => {
  const shop = makeShop({ today: TODAY });
  let fits = false;
  const looks: WideEvent[] = [];
  const result = await withShop(
    (world) =>
      Effect.gen(function* looking() {
        yield* lookNow;
        yield* lookNow;
        fits = true;
        yield* lookNow;
        yield* lookNow;
        looks.push(...eventOf(world, watchCheck.id));
      }),
    {
      shop,
      webSessions: (input) =>
        throughShop(
          shop,
          []
        )(input).pipe(
          Effect.map((answer) =>
            fits || !input.path.endsWith("/lists/overview")
              ? answer
              : { ...answer, body: [{ itemsCount: 0, shoppingListName: "x" }] }
          )
        ),
    }
  );
  assert.ok(result._tag === "Success", String(result));
  assert.deepEqual(loggedBy(looks), [
    ["warn: looking at cart of the default account failed: UnexpectedAnswer"],
    [],
    ["info: looking at cart of the default account works again"],
    [],
  ]);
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

const EVENTS = new Set([onCartUnavailable.id, onOrderChanged.id]);

for (const code of ["TIMEOUT", "FORBIDDEN"] as const) {
  for (const failing of EVENTS) {
    test(`${failing} is raised at the next look when its raise failed (${code}), not a third time`, async () => {
      let fails = false;
      let tried: string[] = [];
      const result = await withShop(
        (world) =>
          Effect.gen(function* failingOnce() {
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
            world.shop.control.setOrderStatus(order, "SENT");
            world.shop.control.setAvailable("100000001", false);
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

test("the schedule reads only observed parts and catches up when orders are observed again", async () => {
  const shop = makeShop({ today: TODAY });
  const asked: World["asked"] = [];
  const listening = new Set<string>();
  const result = await withShop(
    (world) =>
      Effect.gen(function* pause() {
        yield* call(watchCheck, {});
        assert.equal(asked.length, 0);
        listening.add(onOrderChanged.id);
        shop.control.setOrderStatus("ord-past1", "PLACED");
        yield* call(watchCheck, {});
        assert.ok(asked.length > 0);
        assert.ok(asked.every(({ path }) => path.endsWith("/customer-orders")));
        assert.equal(raised(world, "order-changed"), 1);
        asked.length = 0;
        listening.delete(onOrderChanged.id);
        listening.add(onCartUnavailable.id);
        shop.control.setOrderStatus("ord-past1", "SENT");
        yield* lookNow;
        assert.ok(asked.length > 0);
        assert.ok(
          asked.every(({ path }) => !path.endsWith("/customer-orders"))
        );
        assert.equal(raised(world, "order-changed"), 1);
        listening.add(onOrderChanged.id);
        yield* lookNow;
        yield* lookNow;
        assert.equal(raised(world, "order-changed"), 2);
      }),
    {
      guesses: "refused",
      observed: (id) => listening.has(id),
      shop,
      webSessions: throughShop(shop, asked),
    }
  );
  assert.ok(result._tag === "Success", String(result));
});

const at = Date.parse(`${TODAY}T21:50:00Z`);
const byId = { watch_id: "delivery" };
const visitor = {
  ...byId,
  expires_at: "2099-06-06T12:00:00Z",
  thing: { zip: "8001" },
};
const pass = call(lookAtSlots, {});
const status = call(slotWatchStatus, byId);
const listeningForSlots = (id: string) =>
  id === slotEvent.id ? [{ "input.watch_id": { $eq: byId.watch_id } }] : [];

test("a visitor hears only newly listed slots, once, after returning across Swiss midnight", async () => {
  const shop = makeShop({ today: TODAY });
  const asked: World["asked"] = [];
  const through = throughShop(shop, asked);
  const told: string[][] = [];
  let here = true;
  const result = await withShop(
    () =>
      Effect.gen(function* visit() {
        shop.control.fillSlot(SLOT);
        const first = yield* call(watchSlots, visitor);
        assert.deepEqual(first.thing, { days: 3, from: TODAY, zip: "8001" });
        assert.equal(first.snapshot.slots.length, 8);
        assert.deepEqual(first.untold, []);
        yield* TestClock.adjust("15 minutes");
        yield* pass;
        assert.deepEqual(told, []);
        assert.equal(asked.length, 2);
        here = false;
        shop.control.freeSlot(SLOT);
        yield* TestClock.adjust("15 minutes");
        yield* pass;
        yield* lookNow;
        assert.equal(asked.length, 2);
        assert.deepEqual(told, []);
        here = true;
        yield* pass;
        yield* TestClock.adjust("15 minutes");
        yield* pass;
        const after = yield* status;
        assert.deepEqual(after.thing, first.thing);
        assert.equal(after.snapshot.slots.length, 9);
        assert.ok(
          after.snapshot.slots.every(({ start }) => start < "2099-06-04")
        );
        assert.equal(
          (yield* call(unwatchSlots, byId)).stopped_because,
          "unwatched"
        );
      }),
    {
      at,
      shop,
      observed: () => false,
      observers: (id) => (here ? listeningForSlots(id) : []),
      intercept: (sent, proceed) => {
        if (sent.functionId === slotEvent.id) {
          const event = Schema.decodeUnknownSync(slotEvent.input)(sent.payload);
          told.push(event.items.map(({ kind }) => kind));
        }
        return proceed;
      },
      webSessions: (input) =>
        through(input).pipe(
          Effect.map((answer) => ({
            ...answer,
            // The shop can reuse the same key at different times.
            body: Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json))(
              JSON.stringify(answer.body).replaceAll(
                /"deliveryRequestKey":"[^"]+"/gu,
                '"deliveryRequestKey":"12345_1234"'
              )
            ),
          }))
        ),
    }
  );
  assert.ok(result._tag === "Success", String(result));
  assert.deepEqual(told, [["slot_opened"]]);
  assert.equal(asked.length, 4);
  assert.ok(
    asked.every(
      ({ account, guest, query }) =>
        guest === true && account === undefined && query?.zip === "8001"
    )
  );
});

test("the first look past the last Swiss day ends the watch without asking the shop", async () => {
  const result = await withShop(
    (world) =>
      Effect.gen(function* ending() {
        const first = yield* call(watchSlots, {
          ...visitor,
          thing: { ...visitor.thing, days: 1 },
        });
        assert.equal(first.status, "active");
        yield* TestClock.adjust("15 minutes");
        yield* pass;
        const after = yield* status;
        assert.equal(after.status, "completed");
        assert.equal(after.stopped_because, "done");
        assert.equal(world.shop.state.requests.length, 1);
        assert.equal(eventOf(world, slotEvent.id).length, 1);
      }),
    { at, observers: listeningForSlots }
  );
  assert.ok(result._tag === "Success", String(result));
});

test("a shop outage leaves the watch active and a bad answer says only its kind", async () => {
  const shop = makeShop({ today: TODAY });
  const through = throughShop(shop, []);
  let code = 200;
  const result = await withShop(
    () =>
      Effect.gen(function* failing() {
        yield* call(watchSlots, visitor);
        code = 503;
        yield* TestClock.adjust("15 minutes");
        yield* pass;
        const down = yield* status;
        assert.equal(down.status, "active");
        assert.equal(down.health.failures, 0);
        assert.equal(down.health.last_error, "ShopRefused (503)");
        code = 201;
        yield* TestClock.adjust("30 minutes");
        yield* pass;
        const odd = yield* status;
        assert.equal(odd.health.failures, 1);
        assert.equal(odd.health.last_error, "UnexpectedAnswer");
      }),
    {
      at,
      shop,
      observers: listeningForSlots,
      webSessions: (input) =>
        through(input).pipe(
          Effect.map((answer) =>
            code === 200
              ? answer
              : { ...answer, status: code, body: { message: "private" } }
          )
        ),
    }
  );
  assert.ok(result._tag === "Success", String(result));
});

test("a watch cannot name both an address and a postcode", () => {
  assert.throws(
    () =>
      Schema.decodeUnknownSync(watchSlots.input)({
        ...visitor,
        thing: { ...visitor.thing, address: "addr2" },
      }),
    /give an address or a zip/u
  );
});

test("a signed-in watch pins the default account and can be forgotten by its owner", async () => {
  const shop = makeShop({ today: TODAY });
  const asked: World["asked"] = [];
  const accounts = withConnect(
    Layer.mergeAll(
      slotWatching.layer,
      serve(implement(json, throughShop(shop, asked)))
    ).pipe(
      Layer.provide(webSessionsRoute("refused")),
      Layer.provide(settings.of(defaults))
    ),
    { body: {}, status: 200 },
    { account: { account: ACCOUNT } }
  );
  const result = await accounts.run(
    Effect.gen(function* owned() {
      const first = yield* call(watchSlots, {
        ...visitor,
        expires_at: new Date(Date.now() + 86_400_000).toISOString(),
        thing: { from: TODAY },
      });
      assert.equal(first.thing.account, ACCOUNT);
      assert.deepEqual(Object.keys(first.snapshot.slots[0] ?? {}).toSorted(), [
        "end",
        "id",
        "start",
      ]);
      const [owner] = yield* slotWatching.kept.owners;
      assert.ok(owner);
      assert.equal(owner.account, ACCOUNT);
      yield* slotWatching.kept.forget(owner);
      assert.equal((yield* Effect.flip(status))._tag, "WatchUnknown");
    })
  );
  assert.ok(result._tag === "Success", String(result));
  assert.equal(asked.length, 2);
  assert.ok(asked.every(({ account }) => account === ACCOUNT));
});

test("the account sweep removes only the retired watch keys", async () => {
  const result = await withShop((world) =>
    Effect.gen(function* sweeping() {
      const scope = "migros";
      for (const key of [
        "watch:old",
        "seen-by-visitor",
        "seen:",
        "quote:keep",
      ]) {
        world.state("state::set", { key, scope, value: {} });
      }
      yield* call(onAccountRemoved, {});
      assert.deepEqual(world.state("state::list_keys", { scope })?.value, {
        keys: ["seen:", "quote:keep"],
      });
    })
  );
  assert.ok(result._tag === "Success", String(result));
});

test("an observer leaving during the slot request finds the same news waiting on return", async () => {
  const shop = makeShop({ today: TODAY });
  const through = throughShop(shop, []);
  let here = true;
  let leave = false;
  const told: string[] = [];
  const result = await withShop(
    () =>
      Effect.gen(function* interrupted() {
        shop.control.fillSlot(SLOT);
        yield* call(watchSlots, visitor);
        shop.control.freeSlot(SLOT);
        leave = true;
        yield* TestClock.adjust("15 minutes");
        yield* pass;
        const pending = yield* status;
        assert.equal(pending.health.observed, false);
        assert.deepEqual(
          pending.untold.map(({ kind }) => kind),
          ["slot_opened"]
        );
        assert.equal(told.length, 0);
        leave = false;
        here = true;
        yield* pass;
        yield* pass;
        assert.deepEqual(told, [pending.untold[0]?.event_id]);
        assert.deepEqual((yield* status).untold, []);
      }),
    {
      // The worker's watch outlives a test, and its clock must not go back behind the failures above.
      at: at + 2 * 60 * 60 * 1000,
      shop,
      observers: (id) => (here ? listeningForSlots(id) : []),
      intercept: (sent, proceed) => {
        if (sent.functionId === slotEvent.id) {
          const event = Schema.decodeUnknownSync(slotEvent.input)(sent.payload);
          told.push(...event.items.map(({ event_id }) => event_id));
        }
        return proceed;
      },
      webSessions: (input) =>
        through(input).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              if (leave) {
                here = false;
              }
            })
          )
        ),
    }
  );
  assert.ok(result._tag === "Success", String(result));
});
