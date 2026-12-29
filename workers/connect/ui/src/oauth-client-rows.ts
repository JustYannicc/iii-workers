import { agreed } from "../../src/agreed.ts";
import type {
  AppRedirects,
  ClientEntry,
  GetItRow,
  Mutable,
  OAuthApp,
  ServiceEntry,
  SuiteRow,
} from "./suites.ts";

type AppFrom = GetItRow & {
  readonly new_url?: string;
  readonly no_secret?: true;
  readonly redirect_in?: string;
};

/**
 * Where a suite's app is registered, only when every service that says says the same: a suite of
 * several workers (Google) shows no link one of them alone chose.
 */
const agreedFrom = (
  own: readonly ServiceEntry[],
  field: "app_from" | "site_from"
): AppFrom | undefined =>
  agreed(own.map(({ connecting }) => connecting?.[field]));

/** Where a new app is made: the service's own form, filled in, when it can be opened so. */
const newAppFrom = ({
  new_url: newUrl,
  no_secret: noSecret,
  redirect_in: redirectIn,
  ...given
}: AppFrom): NonNullable<AppRedirects["from"]> => {
  const from: Mutable<NonNullable<AppRedirects["from"]>> = given;
  if (newUrl !== undefined) {
    from.newUrl = newUrl;
  }
  if (noSecret !== undefined) {
    from.noSecret = noSecret;
  }
  if (redirectIn !== undefined) {
    from.redirectIn = redirectIn;
  }
  return from;
};

type SuiteApps = Pick<
  SuiteRow,
  "providerTab" | "clients" | "needsApp" | "givenApp" | "newApp"
>;

/** Setup rows have no ref. A client saved at a previous address can still be edited or removed. */
export const appOf = (
  rows: readonly ClientEntry[] | undefined,
  first: ServiceEntry,
  own: readonly ServiceEntry[]
): SuiteApps => {
  const entries = rows ?? [];
  const entry =
    entries.find((item) => item.state === "set" && item.default) ?? entries[0];
  if (first.takes !== "sign_in" || entry === undefined) {
    return {};
  }
  const from = agreedFrom(own, "app_from");
  const siteFrom = agreedFrom(own, "site_from");
  const site = first.site === undefined ? {} : { site: first.site };
  const clients = entries.flatMap((item): OAuthApp[] => {
    if (item.client_ref === undefined || item.client_id === undefined) {
      return [];
    }
    // An issuer shared by several API sites has no site on its client row.
    const usable = item.state === "set";
    const client: Mutable<OAuthApp> = {
      accounts: item.accounts_bound,
      clientId: item.client_id,
      isDefault: usable && item.default,
      name: item.name,
      redirects: { redirect: item.redirect_uri, ...site },
      ref: item.client_ref,
      secretSet: item.secret_set,
      site: item.site,
      usable,
    };
    if (item.agents !== undefined) {
      const { client_id: id, how, secret_set: secretSet } = item.agents;
      client.agents =
        id === undefined
          ? { how, secretSet }
          : { clientId: id, how, secretSet };
    }
    if (from?.no_secret === true && !item.secret_set) {
      client.needsNoSecret = true;
    }
    // Only the service knows what its app allows, and an app having been given beside the address
    // says nothing of it. One with an account most likely has it, so nothing is said there; one
    // given before connect kept that address counts by its accounts alone.
    const given = item.registered_redirect_uri ?? item.redirect_uri;
    if (
      usable &&
      item.accounts_bound.length > 0 &&
      given === item.redirect_uri
    ) {
      client.knowsAddress = true;
    }
    return [client];
  });
  const result: Mutable<SuiteApps> = { providerTab: true };
  if (clients.length > 0) {
    result.clients = clients;
  }
  const setup: Mutable<AppRedirects> = {
    redirect: entry.redirect_uri,
    ...site,
  };
  if (from !== undefined) {
    setup.from = newAppFrom(from);
  }
  if (siteFrom !== undefined) {
    setup.siteFrom = siteFrom;
  }
  if (first.site_options !== undefined) {
    setup.siteOptions = first.site_options;
  }
  if (first.site_kind !== undefined) {
    setup.siteKind = first.site_kind;
  }
  if (first.site_example !== undefined) {
    setup.siteExample = first.site_example;
  }
  if (entry.state === "needed") {
    result.needsApp = setup;
  } else if (entry.state === "registers_itself") {
    if (from !== undefined) {
      result.newApp = setup;
    }
  } else {
    result.givenApp = { redirect: entry.redirect_uri };
    result.newApp = setup;
  }
  return result;
};
