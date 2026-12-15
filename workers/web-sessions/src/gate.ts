// The only ways web-sessions reaches a site for an account: a tab, an HTTP call carrying its
// session, and a file followed off the site for it. Each asks the account's route first, so a
// path added later cannot forget to: an account set to a route that is not available (another
// device, a hosted browser, an egress route) gets no tab and sends nothing. No other module
// opens a tab or sends a request; tests/gate.test.ts holds that.
import { Effect, Option } from "effect";
import { EvlogLogger } from "iii-effect";

import { routeOf } from "./account-of.ts";
import { Browser } from "./browser.ts";
import type { Site } from "./contracts.ts";
import { callAsSession, plainDownload } from "./http.ts";
import { settings } from "./settings.ts";
import type { Saved } from "./store.ts";

/**
 * Fails RouteUnavailable unless the account's route is the engine's own network. A refusal here
 * means the route changed after the function's own check; the call's wide event says so.
 */
const routed = (site: Site, account: string) =>
  settings.get.pipe(
    Effect.flatMap((s) => routeOf(site, account, s)),
    Effect.tapError(() =>
      Effect.serviceOption(EvlogLogger).pipe(
        Effect.flatMap((found) =>
          Option.isSome(found)
            ? Effect.sync(() => {
                found.value.set({ web: { refused_by: "gate" } });
              })
            : Effect.void
        )
      )
    )
  );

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

/** Whether iii's browser answers with a Chromium to run: no tab, nothing sent to any site. */
export const browserAnswers = Effect.gen(function* answers() {
  const browser = yield* Browser;
  return yield* browser.ready.pipe(Effect.orElseSucceed(() => false));
});

/** An HTTP call carrying the account's session, once its route allows one. */
export const sendAs = (
  site: Site,
  account: string,
  saved: Saved,
  method: string,
  url: URL,
  body: Parameters<typeof callAsSession>[4],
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
