// Where an account's traffic leaves: the engine's own network unless the person put the site (or
// one account of it) on a named egress route of iii's `tailscale` worker. A route is used only while
// it is up and has proved, within the last minute, that its traffic leaves at its exit node; then a
// tab goes through its SOCKS proxy and a request through its HTTP proxy. While a chosen route is
// down the call is refused, naming the route, unless the person set that route's `on_down` to
// `direct`: then it goes straight out from the engine, and the call's event says so.
import { Clock, Effect, Option, Schema } from "effect";
import { call, EvlogLogger } from "iii-effect";
import { defineFunction } from "iii-effect/contract";

import { RouteUnavailable } from "./contracts.ts";
import type { Site } from "./contracts.ts";
import type { Settings } from "./settings.ts";

// The route's two functions, as the `tailscale` worker offers them. It is not a worker of this
// repository, so its contracts are written here; fields web-sessions does not read are left out.

const RouteName = Schema.Struct({
  route: Schema.String.annotate({
    description: "The route's name, such as home.",
  }),
});

const maybe = <S extends Schema.Top>(schema: S) =>
  Schema.optionalKey(Schema.NullOr(schema));

export const egressStatus = defineFunction({
  description:
    "Whether an egress route is up: its daemon runs, its exit node is the route's, and that node is online. Its proxies when it is.",
  id: "tailscale::egress::status",
  input: RouteName,
  output: Schema.Struct({
    http_proxy: maybe(Schema.String),
    proxy: maybe(Schema.String),
    reason: maybe(Schema.String),
    up: Schema.Boolean,
  }),
  readOnly: true,
});

export const egressVerify = defineFunction({
  description:
    "Fetches a check page through an egress route and says whether the traffic left at the route's exit node.",
  id: "tailscale::egress::verify",
  input: RouteName,
  output: Schema.Struct({
    ok: Schema.Boolean,
    reason: maybe(Schema.String),
  }),
  readOnly: true,
});

/** How the account's traffic leaves: the engine's own network, or a route's proxies. */
export type Leave =
  | { readonly via: "engine" }
  | {
      readonly via: "route";
      readonly route: string;
      /** For a tab: the route's SOCKS proxy, as the browser takes it (`socks5://host:port`). */
      readonly socks: string;
      /** For a request: the route's HTTP proxy, when it has one. */
      readonly http?: string;
    };

export const ENGINE: Leave = { via: "engine" };

type Route = Settings["routes"][string];

/** The route an account is set to: its own entry, else its site's, else none (the engine). */
export const routeSetFor = (
  site: string,
  account: string,
  s: Settings
): Route | undefined => s.routes[`${site}/${account}`] ?? s.routes[site];

/** Where an account is set to run, in words. */
export const setTo = (route: Route | undefined): string => {
  if (route === undefined) {
    return "the engine's own network";
  }
  return route.egress === undefined
    ? route.runs_on
    : `egress route ${route.egress}`;
};

/** How long the route may take to say whether it is up. */
const STATUS_ASK_MS = 3000;

/** How long a proof of where the route's traffic leaves is trusted before it is asked again. */
export const PROOF_MS = 60_000;

/** How long the route may take to prove where its traffic leaves. */
const PROOF_ASK_MS = 8000;

/** When each route last proved its traffic leaves at its exit node, in this worker. */
const proven = new Map<string, number>();

/** Chromium takes `socks5`, which resolves names at the proxy as `socks5h` means. */
const forBrowser = (proxy: string) => proxy.replace(/^socks5h:/u, "socks5:");

const down = (site: Site, route: string, reason: string) =>
  new RouteUnavailable({
    reason,
    route: `egress route ${route}`,
    site: site.id,
  });

/** The route's proof that traffic leaves at its exit node, asked now unless a fresh one is kept. */
const prove = (site: Site, route: string) =>
  Effect.gen(function* proving() {
    const now = yield* Clock.currentTimeMillis;
    const last = proven.get(route);
    if (last !== undefined && now - last < PROOF_MS) {
      return;
    }
    const verified = yield* call(
      egressVerify,
      { route },
      { timeout: PROOF_ASK_MS }
    ).pipe(
      Effect.mapError((failed) => {
        proven.delete(route);
        return down(
          site,
          route,
          `the tailscale worker could not prove where it leaves: ${failed.message}`
        );
      })
    );
    if (!verified.ok) {
      proven.delete(route);
      return yield* down(
        site,
        route,
        verified.reason ?? "its traffic did not leave at its exit node"
      );
    }
    proven.set(route, now);
  });

/** The route's proxies now, once it is up and proven; RouteUnavailable naming it otherwise. */
const throughRoute = (site: Site, name: string) =>
  Effect.gen(function* through() {
    const status = yield* call(
      egressStatus,
      { route: name },
      { timeout: STATUS_ASK_MS }
    ).pipe(
      Effect.mapError((failed) =>
        down(
          site,
          name,
          `the tailscale worker does not answer: ${failed.message}`
        )
      )
    );
    if (!status.up) {
      return yield* down(site, name, status.reason ?? "the route is down");
    }
    if (status.proxy === undefined || status.proxy === null) {
      return yield* down(site, name, "the route offers no proxy");
    }
    yield* prove(site, name);
    const socks = forBrowser(status.proxy);
    const http = status.http_proxy ?? undefined;
    const leave: Leave =
      http === undefined
        ? { route: name, socks, via: "route" }
        : { http, route: name, socks, via: "route" };
    return leave;
  });

/**
 * How the account's traffic leaves now, or why it cannot: a named route must be up and proven;
 * a browser on another device or a hosted one is not available yet.
 */
export const leaveFor = (site: Site, account: string, s: Settings) =>
  Effect.gen(function* leave() {
    const route = routeSetFor(site.id, account, s);
    if (route === undefined) {
      return ENGINE;
    }
    if (route.runs_on !== "engine") {
      return yield* new RouteUnavailable({
        reason: `iii's browser worker runs only on its own machine; a ${route.runs_on} browser needs the remote engine it does not have yet`,
        route: route.runs_on,
        site: site.id,
      });
    }
    const name = route.egress;
    if (name === undefined) {
      return ENGINE;
    }
    const through = yield* throughRoute(site, name).pipe(
      Effect.catchTag("RouteUnavailable", (refused) =>
        route.on_down === "direct"
          ? Effect.as(
              // The person chose this for the route: said on the call's event, never silent.
              Effect.serviceOption(EvlogLogger).pipe(
                Effect.tap((found) =>
                  Effect.sync(() => {
                    if (Option.isSome(found)) {
                      found.value.set({
                        web: { route_down: name, went: "direct" },
                      });
                    }
                  })
                )
              ),
              ENGINE
            )
          : Effect.fail(refused)
      )
    );
    return through;
  });
