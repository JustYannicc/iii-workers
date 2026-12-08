// Services whose address is each account's own: a Zendesk subdomain, a self-hosted GitLab. The
// description writes {site} where the address differs; an account fills it in when it is
// connected and keeps it, and everything connect sends for that account goes there.
import { Effect } from "effect";

import type { AccountRecord } from "./accounts.ts";
import { isLoopbackHttp, safeAddress } from "./addresses.ts";
import { SignInFailed } from "./contracts.ts";
import type { Service } from "./contracts.ts";

const PLACE = "{site}";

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

/** Whether the description has an address of each account's own. */
export const hasSite = (service: Service): boolean =>
  addressesOf(service).some((address) => address.includes(PLACE));

// One part of a host name, as DNS allows it.
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
// Names that would reach this machine or another on its network rather than a service.
const PRIVATE = /^(?:localhost|.+\.local|.+\.internal|.+\.localhost)$/u;
const NUMERIC = /^[0-9.]+$|:/u;

/**
 * Whether a value may be a site of this service: a label, or a host name of labels with at least
 * one dot, never an IP number or a name of the local network; and every address it fills in is
 * one a credential may go to. Sites are compared in lowercase.
 */
export const isSite = (service: Service, site: string): boolean => {
  if (service.site === undefined || site !== site.toLowerCase()) {
    return false;
  }
  const shaped =
    service.site.kind === "label"
      ? LABEL.test(site)
      : site.length <= 253 &&
        site.includes(".") &&
        site.split(".").every((label) => LABEL.test(label));
  // Judged on the addresses as the URL parser reads them, which turns 0x7f.1 into 127.0.0.1.
  return (
    shaped &&
    addressesOf(atSite(service, site)).every(
      (address) => safeAddress(address) && !inside(address)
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
export const whyNotSite = (service: Service): string | undefined => {
  const { auth, site } = service;
  if (hasSite(service) !== (site !== undefined)) {
    return "addresses with {site} and a site description go together";
  }
  if (site === undefined) {
    return undefined;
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
    return "an issuer must hold {site} when its endpoints do";
  }
  return isSite(service, site.example)
    ? undefined
    : `site.example ${site.example} is not a ${site.kind}`;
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
  site: string | undefined
): S => {
  if (site === undefined || !hasSite(service)) {
    return service;
  }
  const { api, auth, identity } = service;
  // The same description with its addresses filled in: its kind (a sign-in or a key) is unchanged.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only addresses change
  return {
    ...service,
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
const ask = (reason: string) =>
  Effect.fail(new SignInFailed({ kind: "site", reason }));

export const siteOf = (
  service: Service,
  account: string,
  existing: AccountRecord | undefined,
  given: string | undefined
): Effect.Effect<string | undefined, SignInFailed> => {
  if (service.site === undefined) {
    return Effect.succeed(undefined);
  }
  const site = given?.trim().toLowerCase();
  const kept = existing?.site;
  if (kept !== undefined) {
    return site === undefined || site === kept
      ? Effect.succeed(kept)
      : ask(
          `"${account}" is connected to ${kept}. Give an account for ${site} a name of its own.`
        );
  }
  if (site === undefined || site === "") {
    return ask(
      `Say which ${service.site.name} to connect, such as ${service.site.example}.`
    );
  }
  return isSite(service, site)
    ? Effect.succeed(site)
    : ask(
        `${site} is not a ${service.site.name}. It looks like ${service.site.example}.`
      );
};
