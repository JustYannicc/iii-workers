import assert from "node:assert/strict";

import { Effect } from "effect";
import { call, CallFailed } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";
import {
  json,
  NeedsPerson as SessionNeedsPerson,
  SiteUnavailable,
  TooFast,
} from "web-sessions/contracts";

import {
  activateCoupon,
  addToCart,
  cancelOrder,
  CHF,
  listCoupons,
  listOrders,
  NeedsAnotherRoute,
  NeedsPerson,
  NeedsPersonApproval,
  placeOrder,
  prepareCheckout,
  QuoteGone,
  searchProducts,
  ShopRefused,
  viewCart,
  viewOrder,
  WriteUnknown,
} from "../src/contracts.ts";
import { makeShop } from "../stand-in/shop.ts";
import {
  ACCOUNT,
  callApproved,
  fromAgent,
  placeApproved,
  SLOT,
  throughShop,
  TODAY,
  withShop,
} from "./fixtures.ts";

const prepared = call(prepareCheckout, { account: ACCOUNT, slot: SLOT }).pipe(
  Effect.map(({ expires: _, ...quote }) => ({ ...quote, account: ACCOUNT }))
);

const lost = new SiteUnavailable({ reason: "private detail", site: "migros" });

test("a lost placing answer leaves one order and consumes the approval and quote", async () => {
  const shop = makeShop({ today: TODAY });
  const through = throughShop(shop, []);
  const result = await withShop(
    () =>
      Effect.gen(function* placing() {
        const quote = yield* prepared;
        const failure = yield* Effect.flip(placeApproved(quote));
        assert.ok(failure instanceof WriteUnknown);
        assert.equal(failure.check, listOrders.id);
        assert.equal(
          failure.message,
          "It is not known whether the change reached Migros. Check migros::order::list first. Do not send it again."
        );
        const { orders } = yield* call(listOrders, {
          account: ACCOUNT,
          open: true,
        });
        assert.equal(orders.length, 1);
        const noReceipt = yield* Effect.flip(
          call(placeOrder, quote, fromAgent)
        );
        assert.ok(noReceipt instanceof NeedsPersonApproval);
        const used = yield* Effect.flip(placeApproved(quote));
        assert.ok(used instanceof QuoteGone);
        assert.equal(used.why, "used");
      }),
    {
      shop,
      webSessions: (input) =>
        input.path.endsWith("/checkout/public/v1/orders")
          ? through(input).pipe(Effect.andThen(Effect.fail(lost)))
          : through(input),
    }
  );
  assert.ok(result._tag === "Success", String(result));
  assert.equal(shop.state.orders, 1);
});

test("a timeout after cancelling an order leaves the cancellation in the shop", async () => {
  let cancelling = false;
  const result = await withShop(
    () =>
      Effect.gen(function* cancel() {
        const { order, total } = yield* placeApproved(yield* prepared);
        cancelling = true;
        const failure = yield* Effect.flip(
          callApproved(cancelOrder, {
            account: ACCOUNT,
            currency: CHF,
            order,
            total,
          })
        );
        assert.ok(failure instanceof WriteUnknown);
        assert.equal(failure.check, listOrders.id);
        const found = yield* call(viewOrder, { account: ACCOUNT, order });
        assert.equal(found.state, "cancelled");
      }),
    {
      // Only the approved writes use web-sessions on the HTTP fixture.
      intercept: (sent, proceed) =>
        cancelling && sent.functionId === json.id
          ? proceed.pipe(
              Effect.andThen(
                Effect.fail(
                  new CallFailed({
                    code: "TIMEOUT",
                    functionId: json.id,
                    message: "private detail",
                  })
                )
              )
            )
          : proceed,
    }
  );
  assert.ok(result._tag === "Success", String(result));
});

const add = call(addToCart, { product: "100000001", quantity: 1 });

for (const status of [200, 502]) {
  test(`a cart write with an unusable answer (${status}) directs the caller to the cart`, async () => {
    const shop = makeShop({ today: TODAY });
    const through = throughShop(shop, []);
    const result = await withShop(
      () =>
        Effect.gen(function* change() {
          const failure = yield* Effect.flip(add);
          assert.ok(failure instanceof WriteUnknown);
          assert.equal(failure.check, viewCart.id);
          const cart = yield* call(viewCart, {});
          assert.equal(cart.lines[0]?.quantity, 3);
        }),
      {
        shop,
        webSessions: (input) =>
          through(input).pipe(
            Effect.map((answer) =>
              input.method === "PUT"
                ? { ...answer, body: { message: "private detail" }, status }
                : answer
            )
          ),
      }
    );
    assert.ok(result._tag === "Success", String(result));
    assert.equal(
      shop.state.requests.filter((path) => path.startsWith("PUT ")).length,
      1
    );
  });
}

const activate = call(activateCoupon, { coupon: "2000000000011" });

/** What a change is told as when it worked and the read right after it fails. */
const withoutTheReadAfter = async <A, E>(
  change: Effect.Effect<A, E, IIIWorker>,
  read: string
) => {
  const through = throughShop(makeShop({ today: TODAY }), []);
  let written = false;
  const result = await withShop(() => Effect.flip(change), {
    webSessions: (input) => {
      if (written && input.path.endsWith(read)) {
        return Effect.fail(lost);
      }
      written ||= input.method === "PUT" || input.path.endsWith("/activate");
      return through(input);
    },
  });
  assert.ok(result._tag === "Success", String(result));
  assert.ok(written);
  assert.ok(result.success instanceof WriteUnknown);
  return result.success.check;
};

test("a change that worked is no failure of the shop when the read after it fails", async () => {
  assert.equal(await withoutTheReadAfter(add, "/product-cards"), viewCart.id);
  assert.equal(
    await withoutTheReadAfter(activate, "/cumulus-coupons"),
    listCoupons.id
  );
});

test("a coupon write refused before dispatch keeps the route failure", async () => {
  const result = await withShop(() => activate, {
    intercept: (sent, proceed) =>
      sent.functionId === json.id
        ? Effect.fail(
            new CallFailed({
              code: "FORBIDDEN",
              functionId: json.id,
              message: "the engine refused the call",
            })
          )
        : proceed,
    webSessions: throughShop(makeShop({ today: TODAY }), []),
  });
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NeedsAnotherRoute
  );
});

test("a definite shop refusal stays a refusal", async () => {
  const result = await withShop(() => activate, {
    webSessions: () =>
      Effect.succeed({
        account: ACCOUNT,
        body: { message: "refused" },
        status: 403,
      }),
  });
  assert.ok(result._tag === "Failure" && result.failure instanceof ShopRefused);
  assert.equal(result.failure.status, 403);
});

/** A coupon write that failed after it may have been sent. */
const acted = async (failure: SessionNeedsPerson | TooFast) => {
  const after = await withShop(() => activate, {
    webSessions: () => Effect.fail(failure),
  });
  assert.ok(after._tag === "Failure" && after.failure instanceof WriteUnknown);
  assert.equal(after.failure.check, listCoupons.id);
  assert.doesNotMatch(after.failure.message, /private detail/u);
};

test("a sign-in failure before sending differs from one marked as having acted", async () => {
  const signedOut = {
    account: ACCOUNT,
    fix: "private detail",
    site: "migros",
    why: "signed_out",
  } as const;
  const before = await withShop(() => activate, {
    webSessions: () => Effect.fail(new SessionNeedsPerson(signedOut)),
  });
  assert.ok(before._tag === "Failure" && before.failure instanceof NeedsPerson);
  await acted(new SessionNeedsPerson({ ...signedOut, acted: [1] }));
  await acted(new TooFast({ retry_after_ms: 1000, site: "migros" }));
});

test("a read keeps its old failure even when it uses POST", async () => {
  const result = await withShop(() => call(searchProducts, { query: "milk" }), {
    webSessions: () => Effect.fail(lost),
  });
  assert.ok(result._tag === "Failure" && result.failure instanceof ShopRefused);
  assert.equal(result.failure.status, 503);
});
