// Where Audible's API lives and how a request is signed in: everything connect needs to send
// requests as an account. Audible has no public API; this is the one its own apps use, which the
// community clients (mkb79/Audible, Libation's AudibleApi, audible-rs) have followed for years.
// Connect signs in as a device of the person's Amazon account, as Audible's iPhone app registers,
// and keeps every token: the worker names a marketplace, and connect sends to its store.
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
 * Audible's marketplaces. One Amazon sign-in reaches every one, each at its own API host; the list
 * is fixed, and a host is only ever taken from it, never built from a caller's words.
 */
export const MARKETPLACES = [
  "us",
  "uk",
  "de",
  "fr",
  "ca",
  "au",
  "in",
  "it",
  "es",
  "jp",
  "br",
] as const;
export type Marketplace = (typeof MARKETPLACES)[number];

const HOSTS: Readonly<Record<Marketplace, string>> = {
  au: "api.audible.com.au",
  br: "api.audible.com.br",
  ca: "api.audible.ca",
  de: "api.audible.de",
  es: "api.audible.es",
  fr: "api.audible.fr",
  in: "api.audible.in",
  it: "api.audible.it",
  jp: "api.audible.co.jp",
  uk: "api.audible.co.uk",
  us: "api.audible.com",
};

/** Each store's API host, with its marketplace: `api.audible.de` is `de`. */
export const STORES: Readonly<Record<string, Marketplace>> = Object.fromEntries(
  MARKETPLACES.map((marketplace) => [HOSTS[marketplace], marketplace])
);

const LOOPBACK = /^(?:127\.0\.0\.1|localhost)$/u;

/**
 * A proof against a stand-in of Audible on this machine sets AUDIBLE_API_URL (such as
 * http://localhost:4710): the host's choice, never a caller's, taken only as plain HTTP to this
 * machine with a port. Connect takes a store on this machine only in its own stand-in mode
 * (CONNECT_AMAZON_API_URL), so the stand-in is then the one store every marketplace goes to.
 */
const standInOf = (url: string | undefined): string | undefined => {
  if (url === undefined) {
    return undefined;
  }
  const parsed = URL.canParse(url) ? new URL(url) : undefined;
  if (
    parsed === undefined ||
    parsed.protocol !== "http:" ||
    parsed.port === "" ||
    !LOOPBACK.test(parsed.hostname)
  ) {
    throw new Error(
      "AUDIBLE_API_URL names a stand-in on this machine, http://127.0.0.1:<port> or http://localhost:<port>"
    );
  }
  return parsed.host;
};
const standIn = standInOf(process.env.AUDIBLE_API_URL);

/** The marketplaces whose libraries an account may be found in: every one, or the stand-in. */
export const PROBED: readonly Marketplace[] =
  standIn === undefined ? MARKETPLACES : ["us"];

/**
 * Where a request for a marketplace goes, as the kit's `site`: its store's host. No marketplace
 * goes to `api.base_url`, the US store; with a stand-in, every one goes to the stand-in.
 */
export const at = (marketplace: Marketplace | undefined) =>
  marketplace === undefined || standIn !== undefined
    ? {}
    : { site: HOSTS[marketplace] };

export const service = defineService({
  api: {
    base_url:
      standIn === undefined ? `https://${HOSTS.us}` : `http://${standIn}`,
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
  // The app as mkb79/Audible registers it: Audible for iPhone, whose device type is the one
  // download licences are given to.
  auth: {
    app_name: "Audible",
    app_version: "4.60",
    device_model: "iPhone",
    device_type: "A2CZJZGLK2JJVM",
    header: "x-amz-access-token",
    os_version: "26.2",
    sites:
      standIn === undefined
        ? MARKETPLACES.map((marketplace) => HOSTS[marketplace])
        : [standIn],
    software_version: "46000856",
    type: "amazon_device",
  },
  // Not `audible`: Connect keeps the web accounts of the site `audible` (src/web.ts) under a
  // service of that id, which is drawn on this one's row.
  id: "audible-app",
  name: "Audible",
});

/** The account a call acts for, as a person reads it. */
export const accountWords = (account: string | undefined) =>
  account === undefined ? "the default account" : `account ${account}`;
