import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect } from "effect";
import { call, CallFailed } from "iii-effect";

import {
  listWatches,
  onCartUnavailable,
  onOrderChanged,
  onSlotOpened,
  prepareCheckout,
  unwatchSlots,
  watchCheck,
  watchSlots,
} from "../src/contracts.ts";
import {
  ACCOUNT,
  eventOf,
  placeApproved,
  lookNow,
  SLOT,
  withShop,
} from "./fixtures.ts";

const raised = (
  world: Parameters<Parameters<typeof withShop>[0]>[0],
  kind: string
) => eventOf(world, `migros::on-${kind}`).length;

await test("an order's state changes are raised once each, past orders not at all", async () => {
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

await test("a product newly out of stock in the cart is raised once", async () => {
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

await test("a watched slot that opens is raised; the watch can be listed and ended", async () => {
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

await test("the scheduled look skips while the last one is recent, and when the watch is off", async () => {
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

/** A look whose every event fails on the way to the engine still succeeds. */
const lookWithRaisesFailing = async (code: "TIMEOUT" | "FORBIDDEN") => {
  const tried: string[] = [];
  const result = await withShop(
    (world) =>
      Effect.gen(function* failing() {
        yield* lookNow;
        world.shop.control.setAvailable("100000001", false);
        yield* lookNow;
        return {
          look: eventOf(world, watchCheck.id).at(-1),
          raised: raised(world, "cart-unavailable"),
        };
      }),
    {
      intercept: (made, proceed) => {
        if (!EVENTS.has(made.functionId)) {
          return proceed;
        }
        // A raise always goes through the engine, even to a function this worker hosts.
        assert.equal(made.dispatch, "remote");
        tried.push(made.functionId);
        return Effect.fail(
          new CallFailed({
            code,
            functionId: made.functionId,
            message: `the engine answered ${code}`,
          })
        );
      },
    }
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(tried, [onCartUnavailable.id]);
  assert.equal(result.success.raised, 0);
  // The look's wide event says which event was not raised, with the engine's code.
  assert.partialDeepStrictEqual(result.success.look, {
    not_raised: { [onCartUnavailable.id]: code },
  });
};

await test("a look whose event times out on the way to the engine still succeeds", async () => {
  await lookWithRaisesFailing("TIMEOUT");
});

await test("a look whose event the engine refuses still succeeds", async () => {
  await lookWithRaisesFailing("FORBIDDEN");
});
