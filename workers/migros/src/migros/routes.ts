// Every call this worker makes, as the shop's own web app makes it. The search, product cards,
// details and offers are written from what the real shop answered a visitor; the lists, the cart,
// addresses, slots, orders and Cumulus from the shop's own scripts, read on 26 December 2026. A
// customer's answer has confirmed the addresses and the list of orders so far (README). The rest is `guessed`: this worker's best guess,
// answered by the stand-in alone and never sent to the real shop, and to be replaced by what the
// shop's own pages call.
import type { ApprovedJson } from "web-sessions/site";

import { ACCOUNT_SITE } from "../route.ts";
import type { ShopRequest } from "../route.ts";
import type { ListId } from "./wire.ts";

type Query = Readonly<Record<string, string | number | boolean | undefined>>;

/** A query as web-sessions takes it: strings only, nothing undefined. */
const strings = (query: Query | undefined) =>
  query === undefined
    ? undefined
    : Object.fromEntries(
        Object.entries(query).flatMap(([key, value]) =>
          value === undefined ? [] : [[key, String(value)]]
        )
      );

/** The online shop's own warehouse for a visitor who has given no address: its prices and offers. */
const ONLINE = { storeType: "ONLINE", warehouseId: 2 } as const;

const LIST = "/shopping-list/public";
const CUSTOMER = "/retentionapi/public/web/v1";
const ORDERS = "/ordergateway/public/web/v1";
const SLOTS = "/delivery-timeslot/public/web";
/** Where this worker guessed that an order is priced anew and changed. */
const GUESSED_ORDERS = "/order/public/v1/orders";

const as = (
  account: string | undefined,
  method: ShopRequest["method"],
  path: string,
  extra: { query?: Query; body?: unknown; origin?: string } = {}
): ShopRequest => ({
  account,
  guest: false,
  method,
  path,
  ...extra,
  query: strings(extra.query),
});

/**
 * A read at an address nobody has seen the shop's pages call. The real shop is never asked: one
 * that answered it with a 401 would have the account taken for signed out, and every read that
 * works would stop with it.
 */
const guessed = (...asked: Parameters<typeof as>): ShopRequest => ({
  ...as(...asked),
  guess: true,
});

const visitor = (
  method: ShopRequest["method"],
  path: string,
  extra: { query?: Query; body?: unknown } = {}
): ShopRequest => ({
  guest: true,
  method,
  path,
  ...extra,
  query: strings(extra.query),
});

export const routes = {
  // Catalogue, signed out. Confirmed: search, cards, detail, offers.
  search: (query: string, limit: number) =>
    visitor("POST", "/product-display/public/v2/products/search", {
      body: { ...ONLINE, language: "de", limit, query },
    }),
  /** `day` (YYYY-MM-DD) is the one whose offers count. */
  cards: (uids: readonly number[], day: string) =>
    visitor("POST", "/product-display/public/v4/product-cards", {
      body: {
        offerFilter: { ...ONLINE, ongoingOfferDate: `${day}T00:00:00` },
        productFilter: { uids },
      },
    }),
  detail: (uid: string) =>
    visitor("GET", "/product-display/public/v2/product-detail", {
      query: { ...ONLINE, uids: uid },
    }),
  offers: (limit: number) =>
    visitor(
      "POST",
      "/product-display/public/web/v3/products/promotion/search",
      {
        body: {
          filters: {},
          from: 0,
          period: "CURRENT",
          region: "national",
          sortFields: [],
          sortOrder: "asc",
          storeType: ONLINE.storeType,
          until: limit,
          warehouse: String(ONLINE.warehouseId),
        },
      }
    ),

  // Shopping lists, and the cart, which is one of them (src/cart.ts). From the shop's own scripts.
  lists: (account?: string) => as(account, "GET", `${LIST}/v1/lists/overview`),
  list: (account: string | undefined, id: ListId) =>
    as(account, "GET", `${LIST}/v2/list/details`, {
      query: { shoppingListId: id },
    }),
  // The items' `id` is the `uid` a search gives.
  setItems: (
    account: string | undefined,
    id: ListId,
    items: readonly unknown[]
  ) =>
    as(account, "PUT", `${LIST}/v3/items`, {
      body: { items, shoppingListId: id },
    }),

  // Addresses, slots and orders. From the shop's own scripts.
  /** Every address of the account, as the pages ask for them all. */
  addresses: (account?: string) =>
    as(account, "GET", `${CUSTOMER}/customers/addresses`, {
      query: { billingOnly: false, deliveryOnly: false },
    }),
  /** The slots for a postcode; the shop takes no days. */
  slots: (account: string | undefined, zip: string) =>
    as(account, "GET", `${SLOTS}/v1/delivery-timeslots`, { query: { zip } }),
  /** The same for a visitor, whom the shop names no fees. */
  visitorSlots: (zip: string) =>
    visitor("GET", `${SLOTS}/guest/v1/delivery-timeslots`, { query: { zip } }),
  orders: (account: string | undefined, page: number) =>
    as(account, "GET", `${ORDERS}/customers/customer-orders`, {
      query: { page, status: "all" },
    }),
  order: (account: string | undefined, id: string) =>
    as(account, "GET", `${ORDERS}/orders/${id}`),
  /**
   * The same order, read to price or make a change to it. How the shop prices a change is a guess,
   * so nothing is read for one at the real shop: a price worked out here would be offered as a quote.
   */
  orderToChange: (account: string | undefined, id: string) =>
    guessed(account, "GET", `${ORDERS}/orders/${id}`),

  // Guessed: My products, checkout, an order priced with other products. The shop's scripts name an
  // address for favourites, but none of those read says what it answers.
  favourites: (account: string | undefined, limit: number) =>
    guessed(account, "GET", "/product-display/public/v1/my-products", {
      query: { limit },
    }),
  summary: (account: string | undefined, body: unknown) =>
    guessed(account, "POST", "/checkout/public/v1/summary", { body }),
  previewItems: (account: string | undefined, id: string, items: unknown) =>
    guessed(account, "POST", `${GUESSED_ORDERS}/${id}/items/preview`, {
      body: { items },
    }),

  // Cumulus. From the shop's own scripts, except a receipt's lines: account.migros.ch is another
  // site, whose token nobody has seen.
  cumulus: (account?: string) =>
    as(account, "GET", `${CUSTOMER}/cumulus-profile`),
  coupons: (account?: string) =>
    as(account, "GET", `${CUSTOMER}/cumulus-coupons`),
  coupon: (
    account: string | undefined,
    ean: string,
    verb: "activate" | "deactivate"
  ) =>
    as(account, "POST", `${CUSTOMER}/cumulus-coupons/${ean}/${verb}`, {
      body: {},
    }),
  vouchers: (account?: string) =>
    as(account, "GET", `${CUSTOMER}/cumulus-bons`),
  receipts: (account: string | undefined, query: Query) =>
    as(account, "GET", `${CUSTOMER}/receipts`, { query }),
  receiptLines: (account: string | undefined, id: string) =>
    guessed(account, "GET", `/ma/api/user/receipt/${id}/product`, {
      origin: ACCOUNT_SITE,
    }),
};

/** Where a spend writes: a method and a path; its body holds what the person approved. */
export type SpendWrite = Pick<ApprovedJson, "method" | "path">;

const write = (method: SpendWrite["method"], path: string): SpendWrite => ({
  method,
  path,
});

/** The four spends' writes, guessed too, sent as the person approved them (src/migros/approved.ts). */
export const spends = {
  place: () => write("POST", "/checkout/public/v1/orders"),
  cancel: (id: string) => write("POST", `${GUESSED_ORDERS}/${id}/cancel`),
  reslot: (id: string) => write("PUT", `${GUESSED_ORDERS}/${id}/timeslot`),
  setItems: (id: string) => write("PUT", `${GUESSED_ORDERS}/${id}/items`),
};
