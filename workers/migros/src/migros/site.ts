// Migros's online shop as web-sessions knows it: where it lives, how to tell an account is signed
// in, and every JSON call this worker makes (src/migros/routes.ts), and nothing else. web-sessions
// refuses any call the description does not list.
//
// The bearer the pages send for a customer lives only in the page's memory. They get it in three
// steps web-sessions cannot take yet: ask the shop for an address on login.migros.ch, open it in a
// hidden frame, and trade the code it hands back. So no call is made as the account at the real
// shop (`callsAs`): it would answer as if signed out, and the account would be marked so.
//
// What is still to be confirmed against what the shop's own pages call, with
// `web-sessions::discover`, before the worker is used for real (README, "Confirming a route"):
// the guessed endpoints. There is no `sign_in` form either:
// the person signs in in iii's Browser app, and the real login page's form is among the things to
// confirm. A proof against the stand-in website on this machine (live/website.ts) sets
// MIGROS_WEB_URL: the site is then described at that one address, with the stand-in's sign-in form,
// so web-sessions signs the account in from the vault. web-sessions takes it only with its
// WEB_SESSIONS_ALLOW_LOOPBACK. It comes from the machine's environment, never a setting.
import type { Site } from "web-sessions/site";
import { defineSite } from "web-sessions/site";

import { ACCOUNT_SITE, SITE } from "../route.ts";

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

/**
 * Where a proof's stand-in website is, when MIGROS_WEB_URL sets one: an address on this machine,
 * or the worker does not start. Empty is unset.
 */
const standInAt = (given: string | undefined): string | undefined => {
  if (given === undefined || given.trim() === "") {
    return undefined;
  }
  const url = URL.canParse(given) ? new URL(given) : undefined;
  if (url === undefined || !LOOPBACK.has(url.hostname)) {
    throw new Error(
      `MIGROS_WEB_URL must be a stand-in website on this machine (127.0.0.1, localhost or [::1]), not ${given}`
    );
  }
  return url.origin;
};

const standIn = standInAt(process.env.MIGROS_WEB_URL);

/** Whose calls can be made: the account's only at the stand-in, which takes the session alone. */
export const callsAs = standIn === undefined ? "visitor" : "account";

/** The stand-in website's sign-in form (live/website.ts). The real shop has none here. */
const STAND_IN_SIGN_IN = {
  password: "#password",
  path: "/login",
  submit: "#sign-in",
  username: "#email",
} as const;

/**
 * The origin a call names: the one given (the shop's first when none), and with a stand-in always
 * the stand-in, so that web-sessions, still holding the real shop's description from an earlier
 * run, refuses the call instead of sending it to the real shop.
 */
export const originOf = (origin: string | undefined) => standIn ?? origin;

const LOGIN_SITE = "https://login.migros.ch";
const LIST = "/shopping-list/public";
const CUMULUS = "/retentionapi/public/web/v1";
const ORDERS = "/order/public/v1/orders";

export const VISITOR_TOKEN = "/authentication/public/v1/api/guest";

/** The login button the shop's header has for a visitor. */
const VISITOR_LOGIN = "mo-m-login-button-login";

const described: Site = {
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
      // Names, ingredients and allergens in German, as the search asks for them.
      headers: { "accept-language": "de" },
      origin: SITE,
    },
    // The shop asks this host on every load whether the person is signed in. It sets a cookie for
    // itself alone, and its root redirects to the account site, where such a cookie cannot be read.
    // Its robots.txt answers in place and is sent every cookie whose path is /. Which cookie carries
    // a sign-in has not been seen.
    { cookie_path: "/robots.txt", origin: LOGIN_SITE },
  ],
  endpoints: [
    { method: "GET", path: VISITOR_TOKEN },
    // The catalogue, signed out.
    { method: "POST", path: "/product-display/public/v2/products/search" },
    { method: "POST", path: "/product-display/public/v4/product-cards" },
    { method: "GET", path: "/product-display/public/v2/product-detail" },
    {
      method: "POST",
      path: "/product-display/public/web/v3/products/promotion/search",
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
  origins: [SITE, LOGIN_SITE, ACCOUNT_SITE],
  pages: ["/**"],
  // The header draws the account button once the page has a customer's profile, and a login link in
  // its place for a visitor. An account without a Cumulus card has it too.
  signed_in: {
    css: "mo-my-account-flyout #nav-account",
    path: "/de",
    signed_out: VISITOR_LOGIN,
  },
  // The site turns away clients that are not a browser: its JSON is called from inside a tab.
  transport: "page",
};

/** The real shop, or the stand-in website at MIGROS_WEB_URL with its sign-in form. */
export const site = defineSite(
  standIn === undefined
    ? {
        ...described,
        // The login page has no address of its own: the shop makes one for each sign-in.
        sign_in_start: { click: `${VISITOR_LOGIN} a`, path: "/de" },
      }
    : {
        ...described,
        // One address serves the whole stand-in, so it has no cookie page of its own.
        apis: (described.apis ?? [])
          .filter((api) => api.origin === SITE)
          .map((api) => ({ ...api, origin: standIn })),
        endpoints: described.endpoints.map((endpoint) =>
          endpoint.origin === undefined
            ? endpoint
            : { ...endpoint, origin: standIn }
        ),
        name: "Migros (stand-in)",
        origins: [standIn],
        // The stand-in's own test: a call only its signed-in session gets an answer to.
        signed_in: { endpoint: `${CUMULUS}/cumulus-profile` },
        sign_in: STAND_IN_SIGN_IN,
      }
);
