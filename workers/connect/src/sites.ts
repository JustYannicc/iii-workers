// Services whose address is each account's own: a Zendesk subdomain, a self-hosted GitLab. The
// description writes {site} where the address differs; an account fills it in when it is
// connected and keeps it, and everything connect sends for that account goes there.
import { Effect } from "effect";

import type { AccountRecord } from "./accounts.ts";
import { safeAddress } from "./addresses.ts";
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
        !NUMERIC.test(site) &&
        !PRIVATE.test(site) &&
        site.split(".").every((label) => LABEL.test(label));
  return (
    shaped &&
    addressesOf(atSite(service, site)).every((address) => safeAddress(address))
  );
};

/** Why a description's site cannot be taken, if it cannot. */
export const whyNotSite = (service: Service): string | undefined => {
  const { site } = service;
  if (hasSite(service) !== (site !== undefined)) {
    return "addresses with {site} and a site description go together";
  }
  if (site === undefined) {
    return undefined;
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
    auth:
      auth.type === "oauth2"
        ? {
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
          }
        : auth,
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
