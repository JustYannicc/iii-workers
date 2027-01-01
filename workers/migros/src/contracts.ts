/* oxlint-disable no-barrel-file -- callers import every contract from <package>/contracts, and check:worker reads them from this module. */
// What the worker offers: ids, typed input and output, typed failures, for callers to import as
// `migros/contracts`. Every function on the account takes `account`, the name of a connected
// Migros account; without it the default account is used, except by the four that spend, which
// need it named. The catalogue needs no account.
export * from "./contracts/cumulus.ts";
export * from "./contracts/impossible.ts";
export * from "./contracts/orders.ts";
export * from "./contracts/shapes.ts";
export * from "./contracts/shop.ts";
export * from "./contracts/watch.ts";
export {
  lookAtSlots,
  slotEvent,
  slotWatchStatus,
  unwatchSlots,
  watchSlots,
} from "./contracts/slot-watch.ts";
