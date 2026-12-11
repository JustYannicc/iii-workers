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
  removePlusTitleLive,
  createCollectionLive,
  getStatsLive,
  removeFromCollectionLive,
} from "./library.ts";
import { buyBookLive, returnBookLive } from "./purchase.ts";
import {
  addToWishlistLive,
  getAccountLive,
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
  downloadBookLive,
  onPurchaseLive,
  onPreorderArrivedLive,
  onWishlistSaleLive
);

/**
 * What spends the person's money or gives a book back, served under the guard: each call asks
 * the rules first, and runs only on continue. A call the rules would hold is refused, so a hold
 * alone never buys anything.
 */
export const spending = serve(
  buyBookLive,
  returnBookLive,
  setPositionLive,
  markFinishedLive,
  rateBookLive,
  addPlusTitleLive,
  removePlusTitleLive
).pipe(Layer.provide(guard()));
