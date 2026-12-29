// Services whose address is each account's own: a Zendesk subdomain, a self-hosted GitLab. The
// description writes {site} where the address differs; an account fills it in when it is
// connected and keeps it, and everything connect sends for that account goes there.
import { Effect, Predicate } from "effect";

import type { AccountRecord } from "./accounts.ts";
import { isLoopbackHttp, isRegion, safeAddress } from "./addresses.ts";
import type { Service, SignInFailed } from "./contracts.ts";
import { signInFailed } from "./failures.ts";
import { portalOf } from "./identity-center-portal.ts";
import { nameOf, say, suiteNameOf } from "./said.ts";
import type { Said } from "./said.ts";
import {
  hasHostLabels,
  insideHost,
  isLabel,
  typedAddress,
} from "./site-rules.ts";

const PLACE = "{site}";
const REGION_PLACE = "{region}";

/** The only additional address an account's access token can go to. */
export const identityAddress = ({ identity }: Service) =>
  identity?.from === "id_token" ? identity.confirm_url : identity?.url;

/** Every address in a description that may hold {site}. */
export const addressesOf = (service: Service): string[] =>
  [
    service.api.base_url,
    service.identity?.url,
    service.identity?.confirm_url,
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

/**
 * Where connect itself is, from its public_url and, when set, its tailnet_url: its own hosts,
 * which no site may be on any port, and the tailnet it is in (<tailnet>.ts.net for
 * https://<hub>.<tailnet>.ts.net:<port>, a MagicDNS name that resolves only inside that tailnet),
 * whose devices may be given with a port.
 */
export interface Place {
  /** Connect's own host, refused on every port; its own origin only, when it is this machine. */
  readonly host?: string;
  readonly origin?: string;
  readonly tailnet?: string;
  /** Connect's own host on its tailnet, from tailnet_url, refused on every port as well. */
  readonly tailnetHost?: string;
}

/** The tailnet a host name is in, for <device>.<tailnet>.ts.net; none for any other name. */
const tailnetOfHost = (hostname: string): string | undefined => {
  const labels = hostname.split(".");
  return labels.length >= 4 && labels.slice(-2).join(".") === "ts.net"
    ? labels.slice(1).join(".")
    : undefined;
};

/** Why a tailnet_url was left out: never its value, which is the operator's words. */
export type TailnetIgnored =
  | "not_an_address"
  | "not_https"
  | "not_an_origin"
  | "not_on_a_tailnet";

/** What a tailnet_url says: nothing when empty, connect's host and tailnet, or why it is ignored. */
export type TailnetUrl =
  | { readonly kind: "unset" }
  | { readonly kind: "ignored"; readonly why: TailnetIgnored }
  | { readonly kind: "set"; readonly host: string; readonly tailnet: string };

/** tailnet_url read: an https origin, https://<host>.<tailnet>.ts.net[:port], and nothing more. */
export const tailnetOf = (tailnetUrl: string): TailnetUrl => {
  const given = tailnetUrl.trim().replace(/\/+$/u, "");
  if (given === "") {
    return { kind: "unset" };
  }
  if (!URL.canParse(given)) {
    return { kind: "ignored", why: "not_an_address" };
  }
  const url = new URL(given);
  if (url.protocol !== "https:") {
    return { kind: "ignored", why: "not_https" };
  }
  const extra =
    url.pathname !== "/" ||
    url.search !== "" ||
    url.hash !== "" ||
    url.username !== "" ||
    url.password !== "" ||
    given.endsWith("?") ||
    given.endsWith("#");
  if (extra) {
    return { kind: "ignored", why: "not_an_origin" };
  }
  const tailnet = tailnetOfHost(url.hostname);
  return tailnet === undefined
    ? { kind: "ignored", why: "not_on_a_tailnet" }
    : { host: url.hostname, kind: "set", tailnet };
};

const publicPlaceOf = (publicUrl: string): Place => {
  if (!URL.canParse(publicUrl)) {
    return {};
  }
  const url = new URL(publicUrl);
  // Plain HTTP on this machine is a run on one computer, where each port is a service of its own.
  if (isLoopbackHttp(publicUrl)) {
    return { origin: url.origin };
  }
  const tailnet = tailnetOfHost(url.hostname);
  return tailnet === undefined
    ? { host: url.hostname }
    : { host: url.hostname, tailnet };
};

/**
 * Where connect is. With a tailnet_url that is a tailnet origin, its tailnet comes from there and
 * never from public_url, and both hosts are connect's own; otherwise (empty, or ignored) it is
 * all public_url's.
 */
export const placeOf = (publicUrl: string, tailnetUrl: string): Place => {
  const fromPublic = publicPlaceOf(publicUrl);
  const own = tailnetOf(tailnetUrl);
  if (own.kind !== "set") {
    return fromPublic;
  }
  // public_url's own tailnet, if it names one, is replaced: never both.
  return { ...fromPublic, tailnet: own.tailnet, tailnetHost: own.host };
};

/**
 * Whether an address is connect's own: either of its hosts on any port, or, on this machine, its
 * origin.
 */
export const isOwn = (address: string, place: Place): boolean => {
  const url = new URL(address);
  return (
    url.hostname === place.host ||
    url.hostname === place.tailnetHost ||
    url.origin === place.origin
  );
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
    isLabel(label) &&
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
      ? isLabel(site)
      : inTailnet(site, place) || hasHostLabels(site);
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

/** The same address rule for sending a credential and showing whether it can be used. */
export const siteRefusal = (
  service: Service,
  site: string | undefined,
  /** Where connect is (placeOf, from public_url and tailnet_url), never public_url alone. */
  place: Place
): Said | undefined =>
  service.site !== undefined &&
  site !== undefined &&
  !isSite(service, site, place)
    ? say("credentials.site-not-sent-to", { service: nameOf(service) })
    : undefined;

/**
 * An address that reaches an IP number or a name of the local network rather than a service.
 * Plain HTTP to this machine stays allowed, as everywhere in connect; a name that only resolves
 * to an inside address can still get past a shape, and is stopped by HTTPS certificates.
 */
const inside = (address: string): boolean => {
  if (isLoopbackHttp(address)) {
    return false;
  }
  return insideHost(new URL(address).hostname);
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
  // One data centre's token must never name an account at another.
  if (
    service.identity?.issuer !== undefined &&
    !Predicate.isString(service.identity.issuer) &&
    !service.identity.issuer.every((value) => value.includes(PLACE))
  ) {
    return say("sites.token-issuers");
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

/** The iss values an account's ID token may carry, each at its own site. */
const issuersAt = (
  issuer: NonNullable<Service["identity"]>["issuer"],
  site: string
) => {
  if (issuer === undefined) {
    return {};
  }
  return {
    issuer: Predicate.isString(issuer)
      ? fill(issuer, site)
      : issuer.map((value) => fill(value, site)),
  };
};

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
            ...fillOptional("confirm_url", identity.confirm_url, site),
            ...issuersAt(identity.issuer, site),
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

/**
 * The label in a whole address of the service, as a browser shows it: `acme` for
 * https://acme.zendesk.com/agent where the service answers at https://{site}.zendesk.com. Any other
 * text, another service's address included, is left as it was given, for isSite to judge.
 */
const labelIn = (service: Service, typed: string): string => {
  const hostname = typedAddress(typed)?.hostname;
  if (service.site?.kind !== "label" || hostname === undefined) {
    return typed;
  }
  const [label = ""] = hostname.split(".");
  const own = atSite(service, label).api.base_url;
  return URL.canParse(own) && new URL(own).hostname === hostname
    ? label
    : typed;
};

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
  // An access portal may be pasted as its start URL: it is kept by its host.
  const written = given?.trim().toLowerCase();
  const typed = written === undefined ? undefined : labelIn(service, written);
  const site =
    service.auth.type === "aws_identity_center" && typed !== undefined
      ? (portalOf(typed)?.host ?? typed)
      : typed;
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
