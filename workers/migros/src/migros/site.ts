// Migros's online shop as web-sessions knows it: where it lives, how to tell an account is signed
// in, and every JSON call this worker makes (src/migros/routes.ts), and nothing else. web-sessions
// refuses any call the description does not list.
//
// What is still to be confirmed against what the shop's own pages call, with
// `web-sessions::discover`, before the worker is used for real (README, "Routes to confirm"):
// the guessed endpoints, and where the pages keep the bearer they send to the shop's API. Until
// that bearer is declared under `apis[].auth`, the shop answers calls made as the account as
// signed out, and they fail with NeedsPerson `signed_out`. There is no `sign_in` form either:
// the person signs in in iii's Browser app.
import { defineSite } from "web-sessions/site";

import { ACCOUNT_SITE, SITE } from "../route.ts";

const LIST = "/shopping-list/public";
const CUMULUS = "/retentionapi/public/web/v1";
const ORDERS = "/order/public/v1/orders";

export const VISITOR_TOKEN = "/authentication/public/v1/api/guest";

export const site = defineSite({
  apis: [
    {
      // The visitor's token: the pages fetch it from the guest endpoint's response header and send
      // it as `leshopch` with every call. web-sessions does the same and keeps it in memory.
      auth: [
        {
          header: "leshopch",
          token: {
            from_header: "leshopch",
            method: "GET",
            path: VISITOR_TOKEN,
          },
        },
      ],
      origin: SITE,
    },
  ],
  endpoints: [
    { method: "GET", path: VISITOR_TOKEN },
    // The catalogue, signed out.
    { method: "POST", path: "/product-display/public/v2/products/search" },
    { method: "POST", path: "/product-display/public/v4/product-cards" },
    { method: "GET", path: "/product-display/public/v2/product-detail" },
    {
      method: "POST",
      path: "/product-display/public/web/v2/products/promotion/search",
    },
    // Lists and the cart.
    { method: "GET", path: `${LIST}/v1/lists/overview` },
    { method: "GET", path: `${LIST}/v2/list/details` },
    { method: "PUT", path: `${LIST}/v3/items` },
    // Favourites, addresses, slots, checkout.
    { method: "GET", path: "/product-display/public/v1/my-products" },
    { method: "GET", path: "/customer/public/v1/addresses" },
    { method: "GET", path: "/delivery/public/v1/timeslots" },
    { method: "POST", path: "/checkout/public/v1/summary" },
    { method: "POST", path: "/checkout/public/v1/orders" },
    // Orders.
    { method: "GET", path: ORDERS },
    { method: "GET", path: `${ORDERS}/*` },
    { method: "POST", path: `${ORDERS}/*/cancel` },
    { method: "PUT", path: `${ORDERS}/*/timeslot` },
    { method: "POST", path: `${ORDERS}/*/items/preview` },
    { method: "PUT", path: `${ORDERS}/*/items` },
    // Cumulus.
    { method: "GET", path: `${CUMULUS}/cumulus-profile` },
    { method: "GET", path: `${CUMULUS}/cumulus-coupons` },
    { method: "POST", path: `${CUMULUS}/cumulus-coupons/*/activate` },
    { method: "POST", path: `${CUMULUS}/cumulus-coupons/*/deactivate` },
    { method: "GET", path: `${CUMULUS}/cumulus-bons` },
    { method: "GET", path: `${CUMULUS}/receipts` },
    {
      method: "GET",
      origin: ACCOUNT_SITE,
      path: "/ma/api/user/receipt/*/product",
    },
  ],
  id: "migros",
  name: "Migros",
  origins: [SITE, "https://login.migros.ch", ACCOUNT_SITE],
  pages: ["/**"],
  // Signed in when the Cumulus profile, which only an account has, answers.
  signed_in: { endpoint: `${CUMULUS}/cumulus-profile` },
  // The site turns away clients that are not a browser: its JSON is called from inside a tab.
  transport: "page",
});
