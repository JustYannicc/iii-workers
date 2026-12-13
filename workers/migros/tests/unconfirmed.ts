// The writes as they will be served once their routes are confirmed against the shop: each
// contract's kept code (`<name>OnceConfirmed`), behind the person's approval for a spend. The
// worker serves their refusals instead (src/functions.ts); the tests and the proof on an engine
// run these against the stand-in, so confirming a route is moving its line into src/functions.ts.
import { Effect, Layer } from "effect";
import { EvlogLogger, implement, serve } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import {
  addToCartOnceConfirmed,
  listToCartOnceConfirmed,
  removeFromCartOnceConfirmed,
  setInCartOnceConfirmed,
  substituteInCartOnceConfirmed,
} from "../src/cart.ts";
import { placeOrderOnceConfirmed, placeSpend } from "../src/checkout.ts";
import {
  activateCoupon,
  addToCart,
  cancelOrder,
  deactivateCoupon,
  editOrder,
  listToCart,
  placeOrder,
  removeFromCart,
  reorder,
  reslotOrder,
  setInCart,
  substituteInCart,
} from "../src/contracts.ts";
import {
  activateCouponOnceConfirmed,
  deactivateCouponOnceConfirmed,
} from "../src/cumulus.ts";
import { running } from "../src/functions.ts";
import {
  cancelOrderOnceConfirmed,
  editOrderOnceConfirmed,
  editSpend,
  reorderOnceConfirmed,
  reslotOrderOnceConfirmed,
  reslotSpend,
} from "../src/orders.ts";
import { spend } from "../src/quotes.ts";

export const confirmedWrites = serve(
  implement(addToCart, addToCartOnceConfirmed),
  implement(setInCart, setInCartOnceConfirmed),
  implement(removeFromCart, removeFromCartOnceConfirmed),
  implement(substituteInCart, substituteInCartOnceConfirmed),
  implement(listToCart, listToCartOnceConfirmed),
  implement(reorder, reorderOnceConfirmed),
  implement(activateCoupon, activateCouponOnceConfirmed),
  implement(deactivateCoupon, deactivateCouponOnceConfirmed),
  implement(placeOrder, (input) =>
    Effect.gen(function* place() {
      // What is about to be spent goes on the wide event first, so a refused spend says what.
      const log = yield* EvlogLogger;
      log.set({ checkout: { quote: input.quote, total: input.total } });
      const found = yield* spend(
        placeOrder,
        input,
        placeSpend.shown(input),
        placeSpend.parts
      );
      return yield* placeOrderOnceConfirmed(input, found);
    })
  ),
  implement(editOrder, (input) =>
    Effect.gen(function* edit() {
      const { approval } = yield* spend(
        editOrder,
        input,
        editSpend.shown(input),
        editSpend.parts
      );
      return yield* editOrderOnceConfirmed(input, approval);
    })
  ),
  implement(reslotOrder, (input) =>
    Effect.gen(function* reslot() {
      const { approval } = yield* spend(
        reslotOrder,
        input,
        reslotSpend.shown(input),
        reslotSpend.parts
      );
      return yield* reslotOrderOnceConfirmed(input, approval);
    })
  ),
  implement(cancelOrder, (input) =>
    Effect.gen(function* cancel() {
      const proof = yield* requirePersonApproval(cancelOrder);
      return yield* cancelOrderOnceConfirmed(input, proof);
    })
  )
);

/** The worker as it will be once every route is confirmed. */
export const onceConfirmed = Layer.mergeAll(running, confirmedWrites);
