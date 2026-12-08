// Services whose address is each account's own: a Zendesk subdomain, a self-hosted GitLab. The
// description writes {site} where the address differs; an account fills it in when it is
// connected and keeps it, and everything connect sends for that account goes there.
import { Effect } from "effect";

import type { AccountRecord } from "./accounts.ts";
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

// Whatever a description allows, a site is a host name or part of one: never a path, a port, a
// user or anything else that would move a request somewhere the person did not mean.
const HOSTLIKE = /^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/u;

/** Whether a value may be a site of this service. */
export const isSite = (service: Service, site: string): boolean =>
  service.site !== undefined &&
  HOSTLIKE.test(site) &&
  new RegExp(service.site.pattern, "u").test(site);

/** Why a description's site cannot be taken, if it cannot. */
export const whyNotSite = (service: Service): string | undefined => {
  const { site } = service;
  if (hasSite(service) !== (site !== undefined)) {
    return "addresses with {site} and a site description go together";
  }
  if (site === undefined) {
    return undefined;
  }
  if (!site.pattern.startsWith("^") || !site.pattern.endsWith("$")) {
    return "site.pattern must be anchored with ^ and $";
  }
  let matches: boolean;
  try {
    matches = new RegExp(site.pattern, "u").test(site.example);
  } catch {
    return `site.pattern is not a regular expression: ${site.pattern}`;
  }
  return matches && isSite(service, site.example)
    ? undefined
    : `site.example ${site.example} does not match site.pattern, or is not a host name`;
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
  const kept = existing?.site;
  if (kept !== undefined) {
    return given === undefined || given === kept
      ? Effect.succeed(kept)
      : ask(
          `"${account}" is connected to ${kept}. Give an account for ${given} a name of its own.`
        );
  }
  if (given === undefined) {
    return ask(
      `Say which ${service.site.name} to connect, such as ${service.site.example}.`
    );
  }
  return isSite(service, given)
    ? Effect.succeed(given)
    : ask(
        `${given} is not a ${service.site.name}. It looks like ${service.site.example}.`
      );
};
