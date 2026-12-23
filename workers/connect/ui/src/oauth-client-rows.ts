import type {
  AppRedirects,
  ClientEntry,
  GetItRow,
  Mutable,
  OAuthApp,
  ServiceEntry,
  SuiteRow,
} from "./suites.ts";

type AppFrom = GetItRow & { readonly new_url?: string };

/**
 * Where a suite's app is registered, only when every service that says says the same: a suite of
 * several workers (Google) shows no link one of them alone chose.
 */
const agreedFrom = (
  own: readonly ServiceEntry[],
  field: "app_from" | "site_from"
): AppFrom | undefined => {
  const said = own.flatMap(({ connecting }) =>
    connecting?.[field] === undefined ? [] : [connecting[field]]
  );
  const [one] = said;
  return one !== undefined &&
    said.every((each) => JSON.stringify(each) === JSON.stringify(one))
    ? one
    : undefined;
};

/** Where a new app is made: the service's own form, filled in, when it can be opened so. */
const newAppFrom = ({
  new_url: newUrl,
  ...from
}: AppFrom): NonNullable<AppRedirects["from"]> =>
  newUrl === undefined ? from : { ...from, newUrl };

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
    if (usable && item.registered_redirect_uri === item.redirect_uri) {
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
