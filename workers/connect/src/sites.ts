// Services whose address is each account's own: a Zendesk subdomain, a self-hosted GitLab. The
// description writes {site} where the address differs; an account fills it in when it is
// connected and keeps it, and everything connect sends for that account goes there.
import { Effect } from "effect";

import type { AccountRecord } from "./accounts.ts";
import { isLoopbackHttp, isRegion, safeAddress } from "./addresses.ts";
import type { Service, SignInFailed } from "./contracts.ts";
import { signInFailed } from "./failures.ts";
import { say, suiteNameOf } from "./said.ts";
import type { Said } from "./said.ts";

const PLACE = "{site}";
const REGION_PLACE = "{region}";

/** Every address in a description that may hold {site}. */
export const addressesOf = (service: Service): string[] =>
  [
    service.api.base_url,
    service.identity?.url,
    ...(service.auth.type === "oauth2"
      ? [
          service.auth.issuer,
          service.auth.authorization_endpoint,
          service.auth.token_endpoint,
          service.auth.registration_endpoint,
        ]
      : []),
    ...(service.auth.type === "client_credentials"
      ? [service.auth.token_endpoint]
      : []),
  ].filter((address) => address !== undefined);

/** A region to judge a regional description's addresses with, as {site} is judged by an example. */
export const sampleRegion = (service: Service): string | undefined =>
  service.site?.region === undefined ? undefined : "us-east-1";

/** Whether the description has an address of each account's own. */
export const hasSite = (service: Service): boolean =>
  addressesOf(service).some((address) => address.includes(PLACE));

// One part of a host name, as DNS allows it.
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
// Names that would reach this machine or another on its network rather than a service.
const PRIVATE = /^(?:localhost|.+\.local|.+\.internal|.+\.localhost)$/u;
const NUMERIC = /^[0-9.]+$|:/u;

/**
 * Where connect itself is, from its public_url: its own host, which no site may be on any port,
 * and the tailnet that host is in (<tailnet>.ts.net for https://<hub>.<tailnet>.ts.net:<port>, a
 * MagicDNS name that resolves only inside that tailnet), whose devices may be given with a port.
 */
export interface Place {
  /** Connect's own host, refused on every port; its own origin only, when it is this machine. */
  readonly host?: string;
  readonly origin?: string;
  readonly tailnet?: string;
}

export const placeOf = (publicUrl: string): Place => {
  if (!URL.canParse(publicUrl)) {
    return {};
  }
  const url = new URL(publicUrl);
  // Plain HTTP on this machine is a run on one computer, where each port is a service of its own.
  if (isLoopbackHttp(publicUrl)) {
    return { origin: url.origin };
  }
  const labels = url.hostname.split(".");
  return labels.length >= 4 && labels.slice(-2).join(".") === "ts.net"
    ? { host: url.hostname, tailnet: labels.slice(1).join(".") }
    : { host: url.hostname };
};

/** Whether an address is connect's own: its host on any port, or, on this machine, its origin. */
export const isOwn = (address: string, place: Place): boolean => {
  const url = new URL(address);
  return url.hostname === place.host || url.origin === place.origin;
};

const HIGHEST_PORT = 65_535;
const PORT = /^[1-9][0-9]{0,4}$/u;

/**
 * A host name of a device in connect's own tailnet with a port, <device>.<tailnet>.ts.net:<port>:
 * one label before the tailnet's own name. Only such a site may name a port, for a device whose
 * port 443 serves something else; the name resolves only inside that tailnet.
 */
const inTailnet = (site: string, { tailnet }: Place): boolean => {
  if (tailnet === undefined) {
    return false;
  }
  const [host = "", port = "", ...rest] = site.split(":");
  const [label = "", ...domain] = host.split(".");
  return (
    rest.length === 0 &&
    PORT.test(port) &&
    Number(port) <= HIGHEST_PORT &&
    LABEL.test(label) &&
    domain.join(".") === tailnet
  );
};

/**
 * Whether a value may be a site of this service: a label, or a host name of labels with at least
 * one dot, never an IP number or a name of the local network; and every address it fills in is
 * one a credential may go to, never connect's own host on any port. A host may name a port only
 * when it is a device of connect's own tailnet (`place`, from placeOf). Sites are compared in
 * lowercase.
 */
export const isSite = (
  service: Service,
  site: string,
  place: Place = {}
): boolean => {
  if (service.site === undefined || site !== site.toLowerCase()) {
    return false;
  }
  const shaped =
    service.site.kind === "label"
      ? LABEL.test(site)
      : inTailnet(site, place) ||
        (site.length <= 253 &&
          site.includes(".") &&
          site.split(".").every((label) => LABEL.test(label)));
  // Judged on the addresses as the URL parser reads them, which turns 0x7f.1 into 127.0.0.1.
  // An access portal is no address connect sends to, but it is still one a person signs in at.
  const portal =
    service.auth.type === "aws_identity_center" ? [`https://${site}`] : [];
  return (
    shaped &&
    [
      ...addressesOf(atSite(service, site, sampleRegion(service))),
      ...portal,
    ].every(
      (address) =>
        safeAddress(address) && !inside(address) && !isOwn(address, place)
    )
  );
};

/**
 * An address that reaches an IP number or a name of the local network rather than a service.
 * Plain HTTP to this machine stays allowed, as everywhere in connect; a name that only resolves
 * to an inside address can still get past a shape, and is stopped by HTTPS certificates.
 */
const inside = (address: string): boolean => {
  if (isLoopbackHttp(address)) {
    return false;
  }
  const { hostname } = new URL(address);
  return (
    NUMERIC.test(hostname) ||
    hostname.startsWith("[") ||
    PRIVATE.test(hostname) ||
    !hostname.includes(".")
  );
};

/** Why a description's site cannot be taken, if it cannot. */
export const whyNotSite = (service: Service): Said | undefined => {
  const { auth, site } = service;
  // An Identity Center site is the access portal, which names the sign-in and is no API address.
  if (
    auth.type !== "aws_identity_center" &&
    hasSite(service) !== (site !== undefined)
  ) {
    return say("sites.go-together");
  }
  if (site === undefined) {
    return undefined;
  }
  const regional = auth.type === "aws_identity_center";
  if (regional !== (site.region !== undefined)) {
    return say("sites.region");
  }
  if (regional !== service.api.base_url.includes(REGION_PLACE)) {
    return say("sites.region-in-base");
  }
  // Where a sign-in goes depends on the site, so the issuer an operator's app is bound to must too.
  const endpoints =
    auth.type === "oauth2"
      ? [
          auth.authorization_endpoint,
          auth.token_endpoint,
          auth.registration_endpoint,
        ]
      : [];
  if (
    auth.type === "oauth2" &&
    !auth.issuer.includes(PLACE) &&
    endpoints.some((address) => address?.includes(PLACE) === true)
  ) {
    return say("sites.issuer");
  }
  return isSite(service, site.example)
    ? undefined
    : say("sites.example", {
        kind: say(
          site.kind === "host" ? "sites.kind.host" : "sites.kind.label"
        ),
      });
};

const fill = (address: string, site: string) => address.replaceAll(PLACE, site);
const fillOptional = <K extends string>(
  key: K,
  address: string | undefined,
  site: string
): Partial<Record<K, string>> =>
  address === undefined
    ? {}
    : // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- one key, typed by K
      ({ [key]: fill(address, site) } as Record<K, string>);

/** A description's sign-in with the site in its addresses. */
const authAt = (auth: Service["auth"], site: string): Service["auth"] => {
  if (auth.type === "oauth2") {
    return {
      ...auth,
      issuer: fill(auth.issuer, site),
      ...fillOptional(
        "authorization_endpoint",
        auth.authorization_endpoint,
        site
      ),
      ...fillOptional(
        "registration_endpoint",
        auth.registration_endpoint,
        site
      ),
      ...fillOptional("token_endpoint", auth.token_endpoint, site),
    };
  }
  return auth.type === "client_credentials"
    ? { ...auth, token_endpoint: fill(auth.token_endpoint, site) }
    : auth;
};

/** The description with an account's site in every address; as it is for a service without one. */
export const atSite = <S extends Service>(
  service: S,
  site: string | undefined,
  /** For an Identity Center sign-in: the account's region, which api.base_url writes {region} for. */
  region?: string
): S => {
  // A region goes into a host name only once it is one of AWS's.
  const regional =
    region !== undefined && isRegion(region)
      ? {
          ...service,
          api: {
            ...service.api,
            base_url: service.api.base_url.replaceAll(REGION_PLACE, region),
          },
        }
      : service;
  if (site === undefined || !hasSite(regional)) {
    return regional;
  }
  const { api, auth, identity } = regional;
  // The same description with its addresses filled in: its kind (a sign-in or a key) is unchanged.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only addresses change
  return {
    ...regional,
    api: { ...api, base_url: fill(api.base_url, site) },
    auth: authAt(auth, site),
    ...(identity === undefined
      ? {}
      : {
          identity: {
            ...identity,
            ...fillOptional("url", identity.url, site),
          },
        }),
  };
};

/**
 * The site a sign-in is for: the account's own when it has one, else the one given, which must
 * be a site of the service. None for a service without sites.
 */
const ask = (reason: Said) => Effect.fail(signInFailed("site", reason));

/**
 * Where an account is connected, as connect says it: another site, or another address. The site
 * itself is the person's words, so it is never said.
 */
export const siteSaid = (site: string | undefined): Said =>
  say(site === undefined ? "sites.another-address" : "sites.another-site");

export const siteOf = (
  service: Service,
  account: string,
  existing: AccountRecord | undefined,
  given: string | undefined,
  /** Where connect itself is (placeOf): its own host is refused, its tailnet's devices take a port. */
  place?: Place
): Effect.Effect<string | undefined, SignInFailed> => {
  if (service.site === undefined) {
    return Effect.succeed(undefined);
  }
  const site = given?.trim().toLowerCase();
  const kept = existing?.site;
  // The kind of site, its example and the site given are words connect did not write: only the
  // name the service registered under is said.
  const suite = suiteNameOf(service);
  if (kept !== undefined) {
    return site === undefined || site === kept
      ? Effect.succeed(kept)
      : ask(say("sites.kept-elsewhere", { suite }));
  }
  if (site === undefined || site === "") {
    return ask(say("sites.say-which", { suite }));
  }
  return isSite(service, site, place)
    ? Effect.succeed(site)
    : ask(say("sites.not-a-site", { suite }));
};
