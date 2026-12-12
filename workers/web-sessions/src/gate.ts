// The only ways web-sessions reaches a site for an account: a tab, an HTTP call carrying its
// session, and a file followed off the site for it. Each asks the account's route first, so a
// path added later cannot forget to: an account set to a route that is not available (another
// device, a hosted browser, an egress route) gets no tab and sends nothing. No other module
// opens a tab or sends a request; tests/gate.test.ts holds that.
import { Effect } from "effect";

import { routeOf } from "./account-of.ts";
import { Browser } from "./browser.ts";
import type { Site } from "./contracts.ts";
import { callAsSession, plainDownload } from "./http.ts";
import { settings } from "./settings.ts";
import type { Saved } from "./store.ts";

/** Fails RouteUnavailable unless the account's route is the engine's own network. */
const routed = (site: Site, account: string) =>
  settings.get.pipe(Effect.flatMap((s) => routeOf(site, account, s)));

/** A private tab for the account, once its route allows one. */
export const openTab = (
  site: Site,
  account: string,
  options: { readonly visible: boolean; readonly ttlMs: number }
) =>
  Effect.gen(function* tab() {
    yield* routed(site, account);
    const browser = yield* Browser;
    return yield* browser.open(options);
  });

/** An HTTP call carrying the account's session, once its route allows one. */
export const sendAs = (
  site: Site,
  account: string,
  saved: Saved,
  method: string,
  url: URL,
  body: unknown,
  options: Parameters<typeof callAsSession>[5]
) =>
  routed(site, account).pipe(
    Effect.andThen(callAsSession(site.id, saved, method, url, body, options))
  );

/** A file the site's answer redirected to off the site, fetched for the account. */
export const followOffSite = (
  site: Site,
  account: string,
  url: URL,
  limit: number
) =>
  routed(site, account).pipe(
    Effect.andThen(plainDownload(site.id, url, limit))
  );
