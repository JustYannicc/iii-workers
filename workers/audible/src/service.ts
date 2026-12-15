// Where Audible's API lives and how a request is signed in: everything connect needs to send
// requests as an account. Audible has no public API; this is the one its own apps use, which the
// community clients (mkb79/Audible, Libation's AudibleApi, audible-rs) have followed for years.
//
// How the apps sign in is not one of connect's kinds yet. An app registers itself as a device of
// the person's Amazon account once (a code entered at amazon.<tld>/code, or Amazon's sign-in
// page), and gets a refresh token that lasts until the device is removed, plus a device key. A
// request carries an access token of the hour in `x-amz-access-token`, renewed at
// `api.amazon.<tld>/auth/token` with a form that is not OAuth's. Until connect has that kind
// (Needs from Connect, in README.md), the description says `api_key` with the header the API
// reads, so the worker registers and its requests have the right shape; no account connects for
// real before then.
import { defineService, given } from "connect/service";
import { Effect } from "effect";
import { EvlogLogger } from "iii-effect";

/** Put what a call is about on its wide event, beside the account and status the kit adds. */
export const note = (
  fields: Readonly<Record<string, string | number | boolean | undefined>>
) =>
  Effect.gen(function* noteOnEvent() {
    const log = yield* EvlogLogger;
    log.set({ audible: given(fields) });
  });

/**
 * Each Audible store is its own address, and an account belongs to one: `api.audible.com`,
 * `api.audible.co.uk`, `api.audible.de` and the rest. One registration serves every store, so a
 * person with books in two stores connects two accounts named for them (`us`, `de`).
 */
export const STORES: Readonly<Record<string, string>> = {
  "api.audible.ca": "ca",
  "api.audible.co.jp": "jp",
  "api.audible.co.uk": "uk",
  "api.audible.com": "us",
  "api.audible.com.au": "au",
  "api.audible.com.br": "br",
  "api.audible.de": "de",
  "api.audible.es": "es",
  "api.audible.fr": "fr",
  "api.audible.in": "in",
  "api.audible.it": "it",
};

/**
 * A proof against a stand-in of Audible on this machine sets AUDIBLE_API_URL (such as
 * http://localhost:4710): the host's choice, never a caller's. Connect takes a site only on a
 * public HTTPS name, so the stand-in is the one store and accounts are linked without a site.
 */
const standIn = process.env.AUDIBLE_API_URL;

const STORE_SITE = {
  example: "api.audible.com",
  kind: "host",
  name: "Audible store address (api.audible.com, api.audible.co.uk, api.audible.de, ...)",
} as const;

export const service = defineService({
  api: {
    base_url: standIn ?? "https://{site}",
    // What the apps send with every call; none of it is a credential. audible-cli sends these
    // with a licence request, and `device_idiom: phone` too, which connect does not take (a
    // header name with an underscore): whether a licence needs it is not known.
    headers: {
      "X-ADP-LTO": "120",
      "X-ADP-SW": "46000856",
      "X-ADP-Transport": "WIFI",
      "X-Device-Type-Id": "A2CZJZGLK2JJVM",
    },
  },
  auth: {
    in: "header",
    name: "x-amz-access-token",
    type: "api_key",
  },
  // Shown on the Connections page with no form until the worker signs in as an Amazon device.
  connecting: {
    not_yet:
      "Audible signs in with Amazon, which this worker does not do yet. Nothing can be connected until it does.",
  },
  // Not `audible`: Connect keeps the web accounts of the site `audible` (src/web.ts) under a
  // service of that id, and a suite is all web sessions or none.
  id: "audible-app",
  name: "Audible",
  ...(standIn === undefined ? { site: STORE_SITE } : {}),
});

/** The account a call acts for, as a person reads it. */
export const accountWords = (account: string | undefined) =>
  account === undefined ? "the default account" : `account ${account}`;

/** The store an account shops in, from its site: us, de, uk. */
export const storeOf = (site: string | undefined) =>
  (site === undefined ? undefined : STORES[site]) ?? site ?? "us";
