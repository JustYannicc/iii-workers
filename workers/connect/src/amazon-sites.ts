import { isIP } from "node:net";

// The stores an Amazon device sign-in's requests go to: a fixed list of hosts in the description
// (api.audible.com, api.audible.de, ...), never an origin built from a caller's input. A request
// names one as `site`; anything not on the list, the description's now and the account's when it
// was connected, is refused before the token is added.
import type { AccountRecord } from "./accounts.ts";
import { isLoopbackHttp, isNearName } from "./addresses.ts";
import { isAmazonDomain, MOST_AMAZON_SITES } from "./contracts.ts";
import type { AmazonService, Service } from "./contracts.ts";
import { nameOf, say } from "./said.ts";
import type { Said } from "./said.ts";
import { isOwn } from "./sites.ts";
import type { Place } from "./sites.ts";

// One part of a host name, as DNS allows it.
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
// This machine with a port: a stand-in in a test or a proof, sent plain HTTP as everywhere in connect.
const LOOPBACK = /^(?:127\.0\.0\.1|localhost):[1-9][0-9]{0,4}$/u;
const LONGEST_HOST = 253;

/**
 * The stand-in of Amazon's device API a proof on this machine runs against: CONNECT_AMAZON_API_URL,
 * the host's choice and never a caller's, taken only as plain HTTP to this machine. While it is
 * set, a description may list stores on this machine too; unset, only HTTPS host names.
 */
export const amazonStandIn = (): string | undefined => {
  const given = process.env.CONNECT_AMAZON_API_URL;
  return given !== undefined && URL.canParse(given) && isLoopbackHttp(given)
    ? new URL(given).origin
    : undefined;
};

/** Whether a store is this machine with a port, which only a proof's stand-in mode takes. */
const onThisMachine = (site: string): boolean => LOOPBACK.test(site);

/**
 * Whether a host is a name on the internet, as written: the URL parser reads it back unchanged
 * (so 0x7f.0.0.1, which it reads as 127.0.0.1, is not), it is no address, and no name kept for
 * this machine, a home network or a tailnet.
 */
const isPublicName = (site: string): boolean => {
  const parsed = URL.canParse(`https://${site}`)
    ? new URL(`https://${site}`).hostname
    : undefined;
  return (
    parsed === site &&
    isIP(parsed) === 0 &&
    !isNearName(parsed) &&
    !/^[0-9.]+$/u.test(parsed)
  );
};

/**
 * Whether a store may be listed: a public host name in lowercase, or, in a proof's stand-in mode,
 * this machine with a port.
 */
const isStoreHost = (site: string): boolean =>
  (onThisMachine(site) && amazonStandIn() !== undefined) ||
  (site.length <= LONGEST_HOST &&
    site.includes(".") &&
    site.split(".").every((label) => LABEL.test(label)) &&
    isPublicName(site));

/** The origin a store's requests go to. */
export const storeOrigin = (site: string): string =>
  LOOPBACK.test(site) ? `http://${site}` : `https://${site}`;

/** Why the stores and the base a description names cannot be taken, if they cannot. */
const whyNotStores = (
  service: Service,
  sites: readonly string[]
): Said | undefined => {
  if (sites.length === 0 || sites.length > MOST_AMAZON_SITES) {
    return say("amazon-sites.sites-count", { count: MOST_AMAZON_SITES });
  }
  const bad = sites.find((site) => !isStoreHost(site));
  if (bad !== undefined) {
    return say("amazon-sites.sites-hosts");
  }
  const twice = sites.find((site, at) => sites.indexOf(site) !== at);
  if (twice !== undefined) {
    return say("amazon-sites.sites-twice");
  }
  const base = URL.canParse(service.api.base_url)
    ? new URL(service.api.base_url)
    : undefined;
  const isStore =
    base !== undefined &&
    base.pathname === "/" &&
    sites.some((site) => storeOrigin(site) === base.origin);
  return isStore ? undefined : say("amazon-sites.base-url");
};

/** Why the rest of a description cannot sit beside an Amazon device sign-in, if it cannot. */
const whyNotBeside = (service: Service): Said | undefined => {
  const { api } = service;
  if (service.site !== undefined) {
    return say("amazon-sites.no-site");
  }
  if (service.identity !== undefined) {
    return say("amazon-sites.no-identity");
  }
  if ((api.inputs?.length ?? 0) > 0 || (api.captures?.length ?? 0) > 0) {
    return say("amazon-sites.no-inputs");
  }
  return service.suite !== undefined || service.deliver !== undefined
    ? say("amazon-sites.own-suite")
    : undefined;
};

/** Why an Amazon device description cannot be taken, if it cannot. */
export const whyNotAmazon = (service: Service): Said | undefined => {
  const { auth } = service;
  if (auth.type !== "amazon_device") {
    return undefined;
  }
  // The refresh token goes to api.<domain>: one of Amazon's own marketplaces, never a pattern.
  const domain = auth.domain ?? "amazon.com";
  if (!isAmazonDomain(domain)) {
    return say("amazon-sites.domain");
  }
  const stores = whyNotStores(service, auth.sites);
  if (stores !== undefined) {
    return stores;
  }
  if (!/^[A-Za-z0-9-]{1,64}$/u.test(auth.header)) {
    return say("amazon-sites.header-name");
  }
  if (
    ["cookie", "host", "content-type", "content-length"].includes(
      auth.header.toLowerCase()
    )
  ) {
    return say("amazon-sites.header-carry");
  }
  return whyNotBeside(service);
};

/**
 * Where a request naming `site` goes: the store's origin, or why it may not go there. Only a host
 * the description lists now, and the account was connected for, and never connect's own.
 */
export const storeFor = (
  service: AmazonService,
  record: AccountRecord,
  site: string,
  place: Place
):
  | { readonly ok: true; readonly origin: string }
  | { readonly ok: false; readonly reason: Said } => {
  const listed = service.auth.sites.includes(site);
  const connected = record.sites === undefined || record.sites.includes(site);
  // Neither the sites nor the one a caller named is said: only the service's registered name.
  if (!listed || !connected) {
    return {
      ok: false,
      reason: say("amazon-sites.not-listed", { service: nameOf(service) }),
    };
  }
  // Checked again on every request, so a list taken before a rule tightened goes nowhere near.
  if (!isStoreHost(site)) {
    return {
      ok: false,
      reason: say("amazon-sites.not-a-store"),
    };
  }
  const origin = storeOrigin(site);
  return isOwn(origin, place)
    ? { ok: false, reason: say("amazon-sites.own-address") }
    : { ok: true, origin };
};
