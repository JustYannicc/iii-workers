// The only ways web-sessions reaches a site for an account: a tab, an HTTP call carrying its
// session, and a file followed off the site for it. Each asks the account's route first, so a
// path added later cannot forget to: an account on an egress route leaves through that route's
// proxy, and one set to a route that is not available (a route that is down, another device, a
// hosted browser) gets no tab and sends nothing. No other module opens a tab or sends a request;
// tests/gate.test.ts holds that.
import { Effect, Option } from "effect";
import { EvlogLogger } from "iii-effect";

import { routeOf } from "./account-of.ts";
import { Browser } from "./browser.ts";
import { RouteUnavailable } from "./contracts.ts";
import type { Site } from "./contracts.ts";
import { callAsSession, plainDownload, postHandOver } from "./http.ts";
import { settings } from "./settings.ts";
import type { Saved } from "./store.ts";
import { CurrentVisit, noting } from "./visit.ts";

/**
 * Fails RouteUnavailable unless the account's route is the engine's own network. A refusal here
 * means the route changed after the function's own check; the call's wide event says so.
 */
const routed = (site: Site, account: string, use: "tab" | "http") =>
  settings.get.pipe(
    Effect.flatMap((s) => routeOf(site, account, s, use)),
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

/**
 * How the account's tab leaves: the route's own, once the running browser takes a proxy per tab.
 * A browser that does not would open the tab on the engine's network, so a route's tab is refused.
 */
export const tabRoute = (site: Site, account: string) =>
  Effect.gen(function* forTab() {
    const leave = yield* routed(site, account, "tab");
    if (leave.via === "engine") {
      return leave;
    }
    const { route, socks } = leave;
    if (socks === undefined) {
      return yield* new RouteUnavailable({
        egress: route,
        reason: "the route's SOCKS gate is not held by the tailscale worker",
        route: `egress route ${route}`,
        site: site.id,
        state: "starting",
      });
    }
    const browser = yield* Browser;
    if (!(yield* browser.takesProxy.pipe(Effect.orElseSucceed(() => false)))) {
      return yield* new RouteUnavailable({
        egress: route,
        reason:
          "iii's browser here takes no proxy per tab, so the tab would leave from the engine; nothing was opened",
        route: `egress route ${route}`,
        site: site.id,
        state: "browser_takes_no_proxy",
      });
    }
    return { route, socks, via: "route" as const };
  });

/** A private tab for the account, once its route allows one: through the route's proxy when it has one. */
export const openTab = (
  site: Site,
  account: string,
  options: { readonly visible: boolean; readonly ttlMs: number }
) =>
  Effect.gen(function* tab() {
    const leave = yield* tabRoute(site, account);
    const browser = yield* Browser;
    const opened = yield* browser.open(
      leave.via === "route" ? { ...options, proxy: leave.socks } : options
    );
    const visit = yield* CurrentVisit;
    return visit === undefined ? opened : noting(opened, visit);
  });

/** The HTTP proxy a request leaves through, or RouteUnavailable when the account's route has none. */
const httpProxyOf = (site: Site, account: string) =>
  routed(site, account, "http").pipe(
    Effect.flatMap((leave) => {
      if (leave.via === "engine") {
        return Effect.succeed(undefined);
      }
      return leave.http === undefined
        ? Effect.fail(
            new RouteUnavailable({
              egress: leave.route,
              reason:
                "the route offers no HTTP proxy, so a request cannot leave through it; nothing was sent",
              route: `egress route ${leave.route}`,
              site: site.id,
              state: "starting",
            })
          )
        : Effect.succeed(leave.http);
    })
  );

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
  httpProxyOf(site, account).pipe(
    Effect.flatMap((proxy) =>
      callAsSession(site.id, saved, method, url, body, { ...options, proxy })
    )
  );

/** A selected session handed to the bridge origin already listed for this worker. */
export const sendToBridge = (
  site: string,
  url: URL,
  bearer: string,
  cookies: Readonly<Record<string, string>>
) => postHandOver(site, url, bearer, cookies, true);

/** A file the site's answer redirected to off the site, fetched for the account. */
export const followOffSite = (
  site: Site,
  account: string,
  url: URL,
  limit: number
) =>
  httpProxyOf(site, account).pipe(
    Effect.flatMap((proxy) => plainDownload(site.id, url, limit, proxy))
  );
