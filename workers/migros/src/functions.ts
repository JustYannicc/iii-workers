// Every function the worker serves. What runs: the reads, prepare and the previews, the watches,
// and the describe lines. What refuses: payment methods and signing in, which are the person's
// alone (contracts/impossible.ts says why), and every write to the shop, whose request nobody has
// yet seen the real shop answer (UNCONFIRMED, README "Confirming a route"). Each of those keeps
// its code beside its read (`<name>OnceConfirmed`), built and tested against the stand-in; serving
// it once its route is confirmed is one change here and in its contract.
import { Layer } from "effect";
import { implement, serve } from "iii-effect";
import { refusing } from "person-approval";

import {
  listFavouritesLive,
  listListsLive,
  viewCartLive,
  viewListLive,
} from "./cart.ts";
import {
  listOffersLive,
  searchProductsLive,
  viewProductLive,
} from "./catalogue.ts";
import { prepareCheckoutLive } from "./checkout.ts";
import {
  activateCoupon,
  addToCart,
  cancelOrder,
  deactivateCoupon,
  editOrder,
  listToCart,
  NotOffered,
  NotPossible,
  PAYMENT,
  paymentMethods,
  placeOrder,
  redeemVoucher,
  removeFromCart,
  reorder,
  reslotOrder,
  setInCart,
  SIGN_IN,
  signIn,
  substituteInCart,
  UNCONFIRMED,
  VOUCHER,
} from "./contracts.ts";
import {
  listCouponsLive,
  listReceiptsLive,
  listVouchersLive,
  viewCumulusLive,
  viewReceiptLive,
} from "./cumulus.ts";
import {
  describeCancelOrderLive,
  describeEditOrderLive,
  describePlaceOrderLive,
  describeRedeemVoucherLive,
  describeReslotOrderLive,
} from "./describe.ts";
import {
  listOrdersLive,
  previewEditLive,
  previewReslotLive,
  viewOrderLive,
} from "./orders.ts";
import { listAddressesLive, listSlotsLive } from "./slots.ts";
import {
  listWatchesLive,
  onCartUnavailableLive,
  onOrderChangedLive,
  onSlotOpenedLive,
  unwatchSlotsLive,
  watchSlotsLive,
} from "./watch.ts";

export const paymentMethodsLive = implement(
  paymentMethods,
  refusing(paymentMethods, () => new NotPossible(PAYMENT))
);
export const redeemVoucherLive = implement(
  redeemVoucher,
  refusing(redeemVoucher, () => new NotPossible(VOUCHER))
);
export const signInLive = implement(
  signIn,
  refusing(signIn, () => new NotPossible(SIGN_IN))
);

/** The refusal of a write whose request is not confirmed: what it would do, and why not yet. */
const notYet = (capability: string) => () =>
  new NotOffered({ capability, reason: UNCONFIRMED });

/** The writes to the shop, each refusing until its route is confirmed. */
export const unconfirmedWrites = serve(
  implement(addToCart, refusing(addToCart, notYet("Adding to the cart"))),
  implement(setInCart, refusing(setInCart, notYet("Setting a quantity"))),
  implement(
    removeFromCart,
    refusing(removeFromCart, notYet("Removing from the cart"))
  ),
  implement(
    substituteInCart,
    refusing(substituteInCart, notYet("Choosing a substitute"))
  ),
  implement(
    listToCart,
    refusing(listToCart, notYet("Putting a list in the cart"))
  ),
  implement(
    reorder,
    refusing(reorder, notYet("Putting a past order in the cart"))
  ),
  implement(
    activateCoupon,
    refusing(activateCoupon, notYet("Loading a coupon"))
  ),
  implement(
    deactivateCoupon,
    refusing(deactivateCoupon, notYet("Taking a coupon off"))
  ),
  implement(placeOrder, refusing(placeOrder, notYet("Placing an order"))),
  implement(editOrder, refusing(editOrder, notYet("Changing an order"))),
  implement(
    reslotOrder,
    refusing(reslotOrder, notYet("Moving an order to another slot"))
  ),
  implement(cancelOrder, refusing(cancelOrder, notYet("Cancelling an order")))
);

/** Everything that runs: reads, prepare and the previews, the watches, describe lines, refusals of the person's own. */
export const running = serve(
  searchProductsLive,
  viewProductLive,
  listOffersLive,
  listFavouritesLive,
  listListsLive,
  viewListLive,
  viewCartLive,
  listAddressesLive,
  listSlotsLive,
  prepareCheckoutLive,
  describePlaceOrderLive,
  describeReslotOrderLive,
  describeEditOrderLive,
  describeCancelOrderLive,
  describeRedeemVoucherLive,
  listOrdersLive,
  viewOrderLive,
  previewReslotLive,
  previewEditLive,
  viewCumulusLive,
  listCouponsLive,
  listVouchersLive,
  listReceiptsLive,
  viewReceiptLive,
  watchSlotsLive,
  unwatchSlotsLive,
  listWatchesLive,
  onOrderChangedLive,
  onSlotOpenedLive,
  onCartUnavailableLive,
  paymentMethodsLive,
  redeemVoucherLive,
  signInLive
);

export const functions = Layer.mergeAll(running, unconfirmedWrites);
