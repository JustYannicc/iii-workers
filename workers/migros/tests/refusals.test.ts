// The worker as it is served: every write to the shop refuses with NotOffered until its route is
// confirmed, sends the shop nothing, and asks nobody, even for a spend the person allowed.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect } from "effect";
import { call } from "iii-effect";
import type { CallOptions, FunctionSpec } from "iii-effect";

import {
  activateCoupon,
  addToCart,
  cancelOrder,
  CHF,
  deactivateCoupon,
  editOrder,
  listToCart,
  NotOffered,
  placeOrder,
  prepareCheckout,
  removeFromCart,
  reorder,
  reslotOrder,
  setInCart,
  substituteInCart,
} from "../src/contracts.ts";
import { ACCOUNT, allow, fromAgent, gate, SLOT, withShop } from "./fixtures.ts";

const account = ACCOUNT;
const product = "100000001";
const order = "ord-1";

/** A write called as an agent's turn calls it, with the person's allow for a spend. */
const asked = <I, O, E>(
  spec: FunctionSpec<I, O, E>,
  input: I,
  options: CallOptions = {}
) =>
  call(spec, input, options).pipe(
    Effect.result,
    Effect.map((result) => ({
      id: spec.id,
      refused:
        result._tag === "Failure" && result.failure instanceof NotOffered,
    }))
  );

const allowed = <I, O, E>(spec: FunctionSpec<I, O, E>, input: I) =>
  Effect.suspend(() => {
    allow(spec, input);
    return asked(spec, input, fromAgent);
  });

await test("every write to the shop refuses with NotOffered, sends nothing and asks nobody", async () => {
  const result = await withShop(
    ({ shop }) =>
      Effect.gen(function* writes() {
        const { expires: _, ...quote } = yield* call(prepareCheckout, {
          account,
          slot: SLOT,
        });
        const before = shop.state.requests.length;
        const answers = [
          yield* asked(addToCart, { account, product }),
          yield* asked(setInCart, { account, product, quantity: 2 }),
          yield* asked(removeFromCart, { account, product }),
          yield* asked(substituteInCart, {
            account,
            product,
            substitution: "similar",
          }),
          yield* asked(listToCart, { account, list: "usual1" }),
          yield* asked(reorder, { account, order: "ord-past1" }),
          yield* asked(activateCoupon, { account, coupon: "2000000000011" }),
          yield* asked(deactivateCoupon, { account, coupon: "2000000000028" }),
          yield* allowed(placeOrder, { ...quote, account }),
          yield* allowed(editOrder, {
            account,
            changes: [{ product, quantity: 1 }],
            currency: CHF,
            order,
            quote: "q1",
            total: 390,
          }),
          yield* allowed(reslotOrder, {
            account,
            currency: CHF,
            fee: 990,
            order,
            quote: "q2",
            slot: {
              end: "2099-06-03T19:00",
              id: SLOT,
              start: "2099-06-03T18:00",
            },
            total: 1380,
          }),
          yield* allowed(cancelOrder, {
            account,
            currency: CHF,
            order,
            total: 1380,
          }),
        ];
        return {
          answers,
          sent: shop.state.requests.slice(before),
        };
      }),
    { worker: "served" }
  );
  assert.ok(result._tag === "Success", String(result));
  const { answers, sent } = result.success;
  assert.equal(answers.length, 12);
  assert.deepEqual(
    answers.filter((answer) => !answer.refused).map((answer) => answer.id),
    []
  );
  assert.deepEqual(sent, []);
  // The person's four allows are still there: nothing asked for them.
  assert.equal(gate.size, 4);
});
