// Every call this worker makes, as the shop's own web app makes it. The lists, basket and Cumulus
// routes were read from the site's JavaScript by open-source clients; the others are this worker's
// best guess, served the same way by the stand-in, and are to be confirmed against what the shop's
// own pages call before the worker is used for real. Nothing here is a route the site's pages
// never call.
import type { ApprovedJson } from "web-sessions/site";

import { ACCOUNT_SITE } from "../route.ts";
import type { ShopRequest } from "../route.ts";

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

const LIST = "/shopping-list/public";
const CUMULUS = "/retentionapi/public/web/v1";
const ORDERS = "/order/public/v1/orders";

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
  // Catalogue, signed out. Known.
  search: (query: string, limit: number) =>
    visitor("POST", "/product-display/public/v2/products/search", {
      body: { limit, query, storeType: "ONLINE" },
    }),
  cards: (ids: readonly string[]) =>
    visitor("POST", "/product-display/public/v4/product-cards", {
      body: {
        offerFilter: { storeType: "ONLINE" },
        productFilter: { uids: ids },
      },
    }),
  detail: (id: string) =>
    visitor("GET", "/product-display/public/v2/product-detail", {
      query: { migrosIds: id },
    }),
  offers: (query: string | undefined, limit: number) =>
    visitor(
      "POST",
      "/product-display/public/web/v2/products/promotion/search",
      {
        body: { limit, query, storeType: "ONLINE" },
      }
    ),

  // Shopping lists, and the cart, which is the list the shop has active. Known, except isActive.
  lists: (account?: string) => as(account, "GET", `${LIST}/v1/lists/overview`),
  list: (account: string | undefined, id: string) =>
    as(account, "GET", `${LIST}/v2/list/details`, {
      query: { shoppingListId: id },
    }),
  setItems: (
    account: string | undefined,
    id: string,
    items: readonly unknown[]
  ) =>
    as(account, "PUT", `${LIST}/v3/items`, {
      body: { items, shoppingListId: id },
    }),

  // Assumed: My products, addresses, slots, checkout, orders.
  favourites: (account: string | undefined, limit: number) =>
    as(account, "GET", "/product-display/public/v1/my-products", {
      query: { limit },
    }),
  addresses: (account?: string) =>
    as(account, "GET", "/customer/public/v1/addresses"),
  slots: (account: string | undefined, query: Query) =>
    as(account, "GET", "/delivery/public/v1/timeslots", { query }),
  summary: (account: string | undefined, body: unknown) =>
    as(account, "POST", "/checkout/public/v1/summary", { body }),
  orders: (account: string | undefined, query: Query) =>
    as(account, "GET", ORDERS, { query }),
  order: (account: string | undefined, id: string) =>
    as(account, "GET", `${ORDERS}/${id}`),
  previewItems: (account: string | undefined, id: string, items: unknown) =>
    as(account, "POST", `${ORDERS}/${id}/items/preview`, { body: { items } }),

  // Cumulus. Known, except the receipt's lines (account.migros.ch, known path, assumed shape).
  cumulus: (account?: string) =>
    as(account, "GET", `${CUMULUS}/cumulus-profile`),
  coupons: (account?: string) =>
    as(account, "GET", `${CUMULUS}/cumulus-coupons`),
  coupon: (
    account: string | undefined,
    ean: string,
    verb: "activate" | "deactivate"
  ) =>
    as(account, "POST", `${CUMULUS}/cumulus-coupons/${ean}/${verb}`, {
      body: {},
    }),
  vouchers: (account?: string) => as(account, "GET", `${CUMULUS}/cumulus-bons`),
  receipts: (account: string | undefined, query: Query) =>
    as(account, "GET", `${CUMULUS}/receipts`, { query }),
  receiptLines: (account: string | undefined, id: string) =>
    as(account, "GET", `/ma/api/user/receipt/${id}/product`, {
      origin: ACCOUNT_SITE,
    }),
};

/** Where a spend writes: a method and a path; its body holds what the person approved. */
export type SpendWrite = Pick<ApprovedJson, "method" | "path">;

const write = (method: SpendWrite["method"], path: string): SpendWrite => ({
  method,
  path,
});

/** The four spends' writes, sent as the person approved them (src/migros/approved.ts). */
export const spends = {
  place: () => write("POST", "/checkout/public/v1/orders"),
  cancel: (id: string) => write("POST", `${ORDERS}/${id}/cancel`),
  reslot: (id: string) => write("PUT", `${ORDERS}/${id}/timeslot`),
  setItems: (id: string) => write("PUT", `${ORDERS}/${id}/items`),
};
