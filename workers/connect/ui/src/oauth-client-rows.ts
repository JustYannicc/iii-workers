import { GOOGLE_REDIRECT } from "../../src/callback-words.ts";
import type {
  AppRedirects,
  ClientEntry,
  GetItRow,
  Mutable,
  OAuthApp,
  ServiceEntry,
  SuiteRow,
} from "./suites.ts";

/**
 * Where a suite's app is registered, only when every service that says says the same: a suite of
 * several workers (Google) shows no link one of them alone chose.
 */
const agreedFrom = (
  own: readonly ServiceEntry[],
  field: "app_from" | "site_from"
): GetItRow | undefined => {
  const said = own.flatMap(({ connecting }) =>
    connecting?.[field] === undefined ? [] : [connecting[field]]
  );
  const [one] = said;
  return one !== undefined &&
    said.every((each) => JSON.stringify(each) === JSON.stringify(one))
    ? one
    : undefined;
};

const appLink = (from: GetItRow | undefined): GetItRow | undefined =>
  from?.url === undefined ? undefined : { url: from.url };

/** Where to add the callbacks, for both a new app and one already given. */
const appRedirects = (
  client: ClientEntry,
  setup: GetItRow | undefined,
  registering = false
): AppRedirects => {
  // Registration steps can ask for a fresh secret. An existing app only needs its callback edited.
  const from =
    !registering && client.suite !== "google" ? appLink(setup) : setup;
  const app: Mutable<AppRedirects> = { redirect: client.redirect_uri };
  if (
    client.next_redirect_uri !== undefined &&
    client.next_redirect_uri !== client.redirect_uri
  ) {
    app.next = client.next_redirect_uri;
  }
  if (
    !registering &&
    client.state === "set" &&
    client.registered_redirect_uri !== undefined
  ) {
    app.recorded = client.registered_redirect_uri;
    if (client.redirect_changed === true) {
      app.changed = true;
    }
  }
  if (
    client.suite === "google" &&
    from?.how?.includes("Authorized redirect URIs") !== true
  ) {
    app.from = {
      ...from,
      how:
        from?.how === undefined || !registering
          ? GOOGLE_REDIRECT
          : `${GOOGLE_REDIRECT} ${from.how}`,
    };
  } else if (from !== undefined) {
    app.from = from;
  }
  return app;
};

type SuiteApps = Pick<
  SuiteRow,
  "providerTab" | "clients" | "needsApp" | "givenApp" | "newApp" | "importHere"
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
    return [
      {
        accounts: item.accounts_bound,
        firstSignIns: item.first_sign_ins,
        clientId: item.client_id,
        isDefault: usable && item.default,
        name: item.name,
        redirects: { ...appRedirects(item, from), ...site },
        ref: item.client_ref,
        secretSet: item.secret_set,
        site: item.site,
        usable,
      },
    ];
  });
  const result: Mutable<SuiteApps> = { providerTab: true };
  if (clients.length > 0) {
    result.clients = clients;
  }
  const setup: Mutable<AppRedirects> = {
    ...appRedirects(entry, from, true),
    ...site,
  };
  if (siteFrom !== undefined) {
    setup.siteFrom = siteFrom;
  }
  if (entry.state === "needed") {
    result.needsApp = setup;
  } else if (entry.state === "registers_itself") {
    if (from !== undefined) {
      result.newApp = setup;
    }
  } else {
    const current = appRedirects(entry, from);
    const { recorded: _recorded, changed: _changed, ...shared } = current;
    result.givenApp = clients.length > 1 ? shared : current;
    result.newApp = setup;
    const chosen = clients.find((client) => client.isDefault);
    if (chosen !== undefined && first.id !== "withings") {
      result.importHere =
        first.site === undefined
          ? { clientId: chosen.clientId }
          : { site: first.site };
    }
  }
  return result;
};
