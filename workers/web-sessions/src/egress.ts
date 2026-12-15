// Where an account's traffic leaves: the engine's own network unless the person put the site (or
// one account of it) on a named egress route of iii's `tailscale` worker. A tab needs the route's
// held SOCKS gate and loopback proxy; a request needs its held HTTP gate and loopback proxy. Both
// need a fresh proof that the exit address is expected. An unavailable route is refused unless
// the person set `on_down` to `direct`; then it goes straight out from the engine, and the event
// says so.
import { Clock, Effect, Option, Schema } from "effect";
import { call, EvlogLogger, implement } from "iii-effect";
import { defineFunction } from "iii-effect/contract";

import { forHost, NotAllowed, RouteUnavailable } from "./contracts.ts";
import type { Site } from "./contracts.ts";
import { callerName } from "./owners.ts";
import { recentSiteEntries } from "./registry.ts";
import { settings } from "./settings.ts";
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
    "Whether an egress route is up: its daemon runs, its exit node is the route's, and that node is online. Returns its proxies and whether the tailscale worker currently holds their gates.",
  id: "tailscale::egress::status",
  input: RouteName,
  output: Schema.Struct({
    http_proxy: maybe(Schema.String),
    listening: Schema.optionalKey(
      Schema.Struct({
        http: Schema.NullOr(Schema.Boolean),
        socks: Schema.Boolean,
      })
    ),
    proxy: maybe(Schema.String),
    reason: maybe(Schema.String),
    up: Schema.Boolean,
  }),
  readOnly: true,
});

export const egressVerify = defineFunction({
  description:
    "Fetches a check page through an egress route and says whether its exit address is proven by the route's list or tailnet.",
  id: "tailscale::egress::verify",
  input: RouteName,
  output: Schema.Struct({
    ok: Schema.Boolean,
    route: maybe(Schema.String),
    address_seen: maybe(Schema.String),
    expected_by: Schema.optionalKey(
      Schema.NullOr(Schema.Literals(["list", "tailnet"]))
    ),
    exit_node: maybe(Schema.String),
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
      readonly socks?: string;
      /** For a request: the route's HTTP proxy, when it has one. */
      readonly http?: string;
    };

export type RouteUse = "tab" | "http";

export const ENGINE: Leave = { via: "engine" };

type Route = Settings["routes"][string];

/** The route an account is set to: its own entry, else its site's, else none (the engine). */
export const routeSetFor = (
  site: string,
  account: string | undefined,
  s: Settings
): Route | undefined =>
  account === undefined
    ? s.routes[site]
    : (s.routes[`${site}/${account}`] ?? s.routes[site]);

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

/** A proxy host accepted by this worker: a literal loopback address, never a name. */
const isLoopbackProxy = (proxy: string) => {
  try {
    const hostname = new URL(proxy).hostname.toLowerCase();
    const bare =
      hostname.startsWith("[") && hostname.endsWith("]")
        ? hostname.slice(1, -1)
        : hostname;
    return bare === "127.0.0.1" || bare === "::1";
  } catch {
    return false;
  }
};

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
    if (
      !verified.ok ||
      (verified.expected_by !== "list" && verified.expected_by !== "tailnet")
    ) {
      proven.delete(route);
      return yield* down(
        site,
        route,
        verified.reason === undefined || verified.reason === null
          ? "the route's exit address is not proven"
          : `the route's exit address is not proven: ${verified.reason}`
      );
    }
    proven.set(route, now);
  });

/** The route's proxies now, once it is up and proven; RouteUnavailable naming it otherwise. */
const throughRoute = (site: Site, name: string, use?: RouteUse) =>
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
    if (use === "tab" && status.listening?.socks !== true) {
      return yield* down(
        site,
        name,
        "the route's SOCKS gate is not held by the tailscale worker"
      );
    }
    if (use === "http" && status.listening?.http !== true) {
      return yield* down(
        site,
        name,
        "the route's HTTP gate is not held by the tailscale worker"
      );
    }
    let leave: Leave;
    if (use === "tab") {
      if (status.proxy === undefined || status.proxy === null) {
        return yield* down(site, name, "the route offers no SOCKS proxy");
      }
      if (!isLoopbackProxy(status.proxy)) {
        return yield* down(
          site,
          name,
          "the route's SOCKS proxy is not on loopback"
        );
      }
      leave = {
        route: name,
        socks: forBrowser(status.proxy),
        via: "route",
      };
    } else if (use === "http") {
      if (status.http_proxy === undefined || status.http_proxy === null) {
        return yield* down(site, name, "the route offers no HTTP proxy");
      }
      if (!isLoopbackProxy(status.http_proxy)) {
        return yield* down(
          site,
          name,
          "the route's HTTP proxy is not on loopback"
        );
      }
      leave = { http: status.http_proxy, route: name, via: "route" };
    } else {
      leave = { route: name, via: "route" };
    }
    yield* prove(site, name);
    return leave;
  });

/**
 * How the account's traffic leaves now, or why it cannot: a named route must be up and proven;
 * a browser on another device or a hosted one is not available yet.
 */
export const leaveFor = (
  site: Site,
  account: string | undefined,
  s: Settings,
  use?: RouteUse
) =>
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
    const through = yield* throughRoute(site, name, use).pipe(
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

const hostName = (host: string) => {
  try {
    const url = new URL(`http://${host}/`);
    if (
      url.username !== "" ||
      url.password !== "" ||
      url.pathname !== "/" ||
      url.search !== "" ||
      url.hash !== ""
    ) {
      return null;
    }
    const hostname = url.hostname.toLowerCase();
    if (hostname === "") {
      return null;
    }
    return hostname.startsWith("[") && hostname.endsWith("]")
      ? hostname.slice(1, -1)
      : hostname.replace(/\.$/u, "");
  } catch {
    return null;
  }
};

const originHost = (origin: string) => {
  try {
    return hostName(new URL(origin).host);
  } catch {
    return null;
  }
};

const sameRoute = (left: Route | undefined, right: Route | undefined) =>
  left === undefined || right === undefined
    ? left === right
    : left.egress === right.egress &&
      left.on_down === right.on_down &&
      left.runs_on === right.runs_on;

const refused = (route: string, reason: string) => ({
  reason,
  route,
  via: "refused" as const,
});

/** Answers iii's browser filtering proxy before it dials a host. */
export const forHostLive = implement(forHost, ({ host }) =>
  Effect.gen(function* answerHost() {
    if ((yield* callerName) !== "browser") {
      return yield* new NotAllowed({
        reason: "only iii's browser worker may ask for a host's route",
        site: host,
      });
    }
    const wanted = hostName(host);
    if (wanted === null) {
      return { via: "engine" as const };
    }
    const listed = yield* Effect.result(recentSiteEntries(host));
    if (listed._tag === "Failure") {
      return refused("registry", listed.failure.message);
    }
    // The site's pages and the hosts its JSON API lives on: both are the site as it sees him.
    const matches = listed.success.filter((entry) =>
      [
        ...entry.site.origins,
        ...(entry.site.apis ?? []).map((api) => api.origin),
      ].some((origin) => originHost(origin) === wanted)
    );
    if (matches.length === 0) {
      return { via: "engine" as const };
    }
    const [siteEntry] = matches;
    if (siteEntry === undefined) {
      return { via: "engine" as const };
    }
    const s = yield* settings.get;
    const choices = matches.map((entry) => s.routes[entry.site.id]);
    const [first] = choices;
    if (choices.some((choice) => !sameRoute(first, choice))) {
      return refused(
        "conflict",
        `sites on ${host} are set to different routes`
      );
    }
    const routed = yield* Effect.result(
      leaveFor(siteEntry.site, undefined, s, "tab")
    );
    if (routed._tag === "Failure") {
      return refused(
        first?.egress ?? first?.runs_on ?? "route",
        routed.failure.reason
      );
    }
    const leave = routed.success;
    if (leave.via === "engine") {
      return leave;
    }
    if (leave.socks === undefined) {
      return refused(
        leave.route,
        "the route's SOCKS gate is not held by the tailscale worker"
      );
    }
    return { proxy: leave.socks, route: leave.route, via: "route" as const };
  })
);
