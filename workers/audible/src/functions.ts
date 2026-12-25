// Every function the worker serves, in one layer the worker and the tests share.
import { Layer } from "effect";
import { guard, serve } from "iii-effect";

import { downloadBookLive } from "./copies.ts";
import {
  getLibraryItemLive,
  getPositionsLive,
  listBookmarksLive,
  listLibraryLive,
  listOrdersLive,
  addToCollectionLive,
  listCollectionsLive,
  setPositionLive,
  addPlusTitleLive,
  markFinishedLive,
  rateBookLive,
  describeRatingLive,
  removePlusTitleLive,
  createCollectionLive,
  getStatsLive,
  removeFromCollectionLive,
} from "./library.ts";
import { getAccountLive } from "./membership.ts";
import { buyBookLive, describeBuyLive } from "./purchase.ts";
import {
  describeReturnLive,
  getCreditsLive,
  previewReturnLive,
  returnBookLive,
} from "./returns.ts";
import {
  addToWishlistLive,
  getBookLive,
  listWishlistLive,
  removeFromWishlistLive,
  searchCatalogLive,
} from "./store.ts";
import {
  onPreorderArrivedLive,
  onPurchaseLive,
  onWishlistSaleLive,
} from "./watch.ts";
import { watchingLive } from "./watching.ts";

export const functions = serve(
  listLibraryLive,
  getLibraryItemLive,
  getPositionsLive,
  listBookmarksLive,
  listOrdersLive,
  listCollectionsLive,
  addToCollectionLive,
  createCollectionLive,
  removeFromCollectionLive,
  getStatsLive,
  searchCatalogLive,
  getBookLive,
  listWishlistLive,
  addToWishlistLive,
  removeFromWishlistLive,
  getAccountLive,
  getCreditsLive,
  downloadBookLive,
  // Buying and returning spend only on the person's approval of exactly the call
  // (person-approval), which approval-gate holds for them; what they read is the describe line.
  buyBookLive,
  describeBuyLive,
  previewReturnLive,
  returnBookLive,
  describeReturnLive,
  describeRatingLive,
  onPurchaseLive,
  onPreorderArrivedLive,
  onWishlistSaleLive,
  // Its place behind the watching layer.
  ...watchingLive
);

/**
 * What changes the account in a way a person must decide, served under the guard: each call asks
 * the rules first, and runs only on continue. Each of these refuses today (NotOffered).
 */
export const spending = serve(
  setPositionLive,
  markFinishedLive,
  rateBookLive,
  addPlusTitleLive,
  removePlusTitleLive
).pipe(Layer.provide(guard()));
