// Every function the worker serves, and the two that always refuse: payment methods and signing
// in are the person's alone (contracts/impossible.ts says why).
import { Effect } from "effect";
import { implement, serve } from "iii-effect";
import { refusing } from "person-approval";

import {
  addToCartLive,
  listFavouritesLive,
  listListsLive,
  listToCartLive,
  removeFromCartLive,
  setInCartLive,
  substituteInCartLive,
  viewCartLive,
  viewListLive,
} from "./cart.ts";
import {
  listOffersLive,
  searchProductsLive,
  viewProductLive,
} from "./catalogue.ts";
import { placeOrderLive, prepareCheckoutLive } from "./checkout.ts";
import {
  NotPossible,
  PAYMENT,
  paymentMethods,
  redeemVoucher,
  VOUCHER,
  SIGN_IN,
  signIn,
} from "./contracts.ts";
import {
  activateCouponLive,
  deactivateCouponLive,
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
  cancelOrderLive,
  editOrderLive,
  listAddressesLive,
  listOrdersLive,
  listSlotsLive,
  previewEditLive,
  previewReslotLive,
  reorderLive,
  reslotOrderLive,
  viewOrderLive,
} from "./orders.ts";
import {
  listWatchesLive,
  onCartUnavailableLive,
  onOrderChangedLive,
  onSlotOpenedLive,
  unwatchSlotsLive,
  watchSlotsLive,
} from "./watch.ts";

export const paymentMethodsLive = implement(paymentMethods, () =>
  Effect.fail(new NotPossible(PAYMENT))
);
export const redeemVoucherLive = implement(
  redeemVoucher,
  refusing(redeemVoucher, () => new NotPossible(VOUCHER))
);
export const signInLive = implement(signIn, () =>
  Effect.fail(new NotPossible(SIGN_IN))
);

export const functions = serve(
  searchProductsLive,
  viewProductLive,
  listOffersLive,
  listFavouritesLive,
  listListsLive,
  viewListLive,
  listToCartLive,
  viewCartLive,
  addToCartLive,
  setInCartLive,
  removeFromCartLive,
  substituteInCartLive,
  listAddressesLive,
  listSlotsLive,
  prepareCheckoutLive,
  placeOrderLive,
  describePlaceOrderLive,
  describeReslotOrderLive,
  describeEditOrderLive,
  describeCancelOrderLive,
  describeRedeemVoucherLive,
  listOrdersLive,
  viewOrderLive,
  reorderLive,
  cancelOrderLive,
  reslotOrderLive,
  previewReslotLive,
  previewEditLive,
  editOrderLive,
  viewCumulusLive,
  listCouponsLive,
  activateCouponLive,
  deactivateCouponLive,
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
