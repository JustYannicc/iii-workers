// Where an account's traffic leaves: the engine unless the person put the site, or one account of
// it, on an egress route. A route is used only while it is up and has proved where it leaves; its
// tab gets the route's proxy and its requests go through the route's HTTP proxy. A route that is
// down is a refusal naming it, never the engine's network instead.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, request as httpRequest } from "node:http";
import type { IncomingMessage } from "node:http";
import { connect as tcpConnect } from "node:net";
import type { Socket } from "node:net";

import { Effect, Schema } from "effect";
import { call, implement, serve } from "iii-effect";
import {
  egressStatus,
  egressVerify,
} from "iii-effect-adapters/egress-contracts";
import { afterAll, test } from "vitest";

import {
  canSignIn,
  forHost,
  json,
  listAccounts,
  register,
  signIn,
} from "../src/contracts.ts";
import type { Settings } from "../src/settings.ts";
import { harness, until } from "./harness.ts";
import {
  describeStandIn,
  PASSWORD,
  startStandIn,
  USER,
} from "./stand-in/site.ts";
import type { StandIn } from "./stand-in/site.ts";

const site: StandIn = await startStandIn();

/** An HTTP proxy that forwards what it is sent and keeps where each request was going. */
const recordingProxy = async () => {
  const seen: string[] = [];
  const server = createServer((req: IncomingMessage, res) => {
    seen.push(`${req.method} ${req.url}`);
    const target = new URL(req.url ?? "");
    const upstream = httpRequest(
      target,
      { headers: req.headers, method: req.method },
      (answer) => {
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(res);
      }
    );
    req.pipe(upstream);
  });
  server.on("connect", (req: IncomingMessage, client: Socket, head) => {
    seen.push(`CONNECT ${req.url}`);
    const [host, port] = (req.url ?? "").split(":");
    const upstream = tcpConnect(Number(port), host, () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = Schema.decodeUnknownSync(
    Schema.Struct({ port: Schema.Int })
  )(server.address());
  return {
    close: () => {
      server.closeAllConnections();
      server.close();
    },
    seen,
    url: `http://127.0.0.1:${port}`,
  };
};

const proxy = await recordingProxy();

afterAll(async () => {
  proxy.close();
  await site.close();
});

/** The tailscale worker as the test sets it: up or down, proving where it leaves or not. */
interface Route {
  up: boolean;
  proves: boolean;
  http: boolean;
  verified: number;
  listening?: { socks: boolean; http: boolean | null };
  omitListening?: boolean;
  expectedBy?: "list" | "tailnet" | null;
  omitExpectedBy?: boolean;
  socksProxy?: string;
  httpProxy?: string;
  /**
   * The status of a route that is not up, shaped from the tailscale worker's real answers (as
   * its thread describes them at the deployed pin): a route with nothing started still reports
   * its first exit node, offline, with `daemon: false`; `daemon` is true only while the route's
   * own tailscaled runs, and an older worker leaves it out.
   */
  exitNode?: { name: string; online: boolean; in_use: boolean };
  daemon?: boolean;
  downReason?: string;
}

interface StatusAnswer {
  http_proxy?: string;
  listening?: { http: boolean | null; socks: boolean };
  proxy: string;
  up: boolean;
}

interface NotUpAnswer {
  daemon?: boolean;
  exit_node?: { name: string; online: boolean; in_use: boolean };
  reason: string;
  up: false;
}

interface VerifyAnswer {
  expected_by?: "list" | "tailnet" | null;
  ok: boolean;
  reason?: string;
}

const tailscale = (route: Route) =>
  serve(
    implement(egressStatus, () =>
      Effect.sync(() => {
        if (!route.up) {
          const notUp: NotUpAnswer = {
            reason: route.downReason ?? "its exit node is offline",
            up: false,
          };
          if (route.exitNode !== undefined) {
            notUp.exit_node = route.exitNode;
          }
          if (route.daemon !== undefined) {
            notUp.daemon = route.daemon;
          }
          return notUp;
        }
        const status: StatusAnswer = {
          proxy: route.socksProxy ?? "socks5h://127.0.0.1:1055",
          up: true,
        };
        if (route.http) {
          status.http_proxy = route.httpProxy ?? proxy.url;
        }
        if (route.omitListening !== true) {
          status.listening = route.listening ?? {
            http: route.http,
            socks: true,
          };
        }
        return status;
      })
    ),
    implement(egressVerify, () =>
      Effect.sync(() => {
        route.verified += 1;
        const verified: VerifyAnswer = { ok: route.proves };
        if (route.omitExpectedBy !== true) {
          if (route.expectedBy !== undefined) {
            verified.expected_by = route.expectedBy;
          } else if (route.proves) {
            verified.expected_by = "list";
          } else {
            verified.expected_by = null;
          }
        }
        if (!route.proves) {
          verified.reason = "traffic left at another address";
        }
        return verified;
      })
    )
  );

/** A harness whose routes setting is `routes`, with the tailscale worker answering as `route`. */
const onRoute = (routes: Settings["routes"], route: Route) =>
  harness({ functions: tailscale(route), settings: { routes } });

/** A browser call from outside an invocation, with the registered site's secrets. */
const browserWithRoute = (
  routes: Settings["routes"],
  route: Route,
  vault: Map<string, string>
) =>
  harness({
    caller: "browser",
    functions: tailscale(route),
    settings: { routes },
    vault,
  });

const askBrowser = async (h: ReturnType<typeof harness>, host: string) =>
  await Effect.runPromise(
    Effect.result(call(forHost, { host })).pipe(Effect.provide(h.worker))
  );

const as = { account: "personal", site: "stand-in" };

/** What a person does in the sign-in tab: fill the form, submit it, press continue. */
const signsIn = (h: ReturnType<typeof harness>) => {
  h.browser.person = async (tab) => {
    await Effect.runPromise(
      Effect.gen(function* person() {
        for (const [css, value] of [
          ["#email", USER],
          ["#pw", PASSWORD],
        ] as const) {
          const at = yield* tab.locate({ css }, true);
          if (at._tag === "Some") {
            yield* tab.type(value);
          }
        }
        const submit = yield* tab.locate({ css: "button[type=submit]" }, false);
        if (submit._tag === "Some") {
          yield* tab.click(submit.value);
        }
      })
    );
    return true;
  };
};

test("a site the person put on a route: its sign-in tab opens through the route's proxy, and its requests go through the route", async () => {
  const route = { http: true, proves: true, up: true, verified: 0 };
  // Every account of the site and its signed-out calls: the site's own entry.
  const h = onRoute(
    { "stand-in": { egress: "home-a", runs_on: "engine" } },
    route
  );
  signsIn(h);
  const before = proxy.seen.length;
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* call(register, describeStandIn(site.origin));
      const ready = yield* call(canSignIn, as);
      yield* call(signIn, as);
      yield* until(
        "the person's sign-in to connect the account",
        call(listAccounts, {}),
        (found) => found.accounts[0]?.state === "connected"
      );
      const cart = yield* call(json, {
        ...as,
        method: "GET",
        path: "/api/cart",
      });
      return { ready, status: cart.status };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, { ready: { ready: true }, status: 200 });
  assert.deepEqual(
    h.browser.proxies,
    ["socks5://127.0.0.1:1055"],
    "the tab took the route's SOCKS proxy, as Chromium names it"
  );
  assert.ok(
    proxy.seen
      .slice(before)
      .some((line) => line.includes(new URL(site.origin).host)),
    `the request went through the route's HTTP proxy: ${JSON.stringify(proxy.seen.slice(before))}`
  );
  assert.equal(
    route.verified,
    1,
    "one proof served every call within a minute"
  );
});

test("an account's own entry wins over its site's", async () => {
  const route = { http: true, proves: true, up: false, verified: 0 };
  const h = onRoute(
    {
      "stand-in": { egress: "home-b", runs_on: "engine" },
      "stand-in/personal": { runs_on: "engine" },
    },
    route
  );
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* call(register, describeStandIn(site.origin));
      return {
        other: yield* call(canSignIn, { account: "work", site: "stand-in" }),
        personal: yield* call(canSignIn, as),
      };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success.personal, { ready: true });
  assert.equal(result.success.other.why, "route_unavailable");
});

for (const [what, route, says] of [
  [
    "is down",
    { http: true, proves: true, up: false, verified: 0 },
    /egress route home-c.*its exit node is offline/u,
  ],
  [
    "cannot prove where it leaves",
    { http: true, proves: false, up: true, verified: 0 },
    /egress route home-c.*exit address is not proven/u,
  ],
] as const) {
  test(`a route that ${what} is a refusal naming it: no tab, nothing sent, never the engine's network`, async () => {
    const h = onRoute(
      { "stand-in": { egress: "home-c", runs_on: "engine" } },
      { ...route }
    );
    const sent = site.requests.length;
    const through = proxy.seen.length;
    const result = await h.run(
      Effect.gen(function* flow() {
        yield* call(register, describeStandIn(site.origin));
        const ready = yield* call(canSignIn, as);
        const started = yield* Effect.result(call(signIn, as));
        const called = yield* Effect.result(
          call(json, {
            guest: true,
            method: "GET",
            path: "/api/cart",
            site: "stand-in",
          })
        );
        return { called, ready, started };
      })
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    const { called, ready, started } = result.success;
    assert.equal(ready.why, "route_unavailable");
    assert.match(ready.reason ?? "", says);
    assert.ok(
      started._tag === "Failure" && started.failure._tag === "RouteUnavailable"
    );
    assert.ok(
      called._tag === "Failure" && called.failure._tag === "RouteUnavailable"
    );
    assert.equal(h.browser.opened.count, 0, "no tab opened");
    assert.equal(site.requests.length - sent, 0, "nothing reached the site");
    assert.equal(
      proxy.seen.length - through,
      0,
      "nothing went through the proxy"
    );
  });
}

for (const [what, route, routes, takesProxy, state] of [
  [
    "has nothing running (its exit node still listed, offline)",
    {
      daemon: false,
      downReason:
        "the route's node has not joined and its auth key is not available: nothing is started",
      exitNode: { in_use: false, name: "exit-1", online: false },
      http: true,
      proves: true,
      up: false,
      verified: 0,
    },
    { "stand-in": { egress: "home-s1", runs_on: "engine" } },
    true,
    "down",
  ],
  [
    "runs its daemon but its exit node is offline",
    {
      daemon: true,
      exitNode: { in_use: false, name: "exit-1", online: false },
      http: true,
      proves: true,
      up: false,
      verified: 0,
    },
    { "stand-in": { egress: "home-s2", runs_on: "engine" } },
    true,
    "exit_offline",
  ],
  [
    "runs its daemon with its exit node online but is not up yet",
    {
      daemon: true,
      exitNode: { in_use: false, name: "exit-1", online: true },
      http: true,
      proves: true,
      up: false,
      verified: 0,
    },
    { "stand-in": { egress: "home-s7", runs_on: "engine" } },
    true,
    "starting",
  ],
  [
    "is down on an older tailscale worker that does not report its daemon",
    {
      exitNode: { in_use: false, name: "exit-1", online: false },
      http: true,
      proves: true,
      up: false,
      verified: 0,
    },
    { "stand-in": { egress: "home-s8", runs_on: "engine" } },
    true,
    "down",
  ],
  [
    "is up without its SOCKS gate held yet",
    {
      http: true,
      listening: { http: true, socks: false },
      proves: true,
      up: true,
      verified: 0,
    },
    { "stand-in": { egress: "home-s3", runs_on: "engine" } },
    true,
    "starting",
  ],
  [
    "cannot prove where it leaves",
    { http: true, proves: false, up: true, verified: 0 },
    { "stand-in": { egress: "home-s4", runs_on: "engine" } },
    true,
    "down",
  ],
  [
    "is fine but the browser takes no proxy per tab",
    { http: true, proves: true, up: true, verified: 0 },
    { "stand-in": { egress: "home-s5", runs_on: "engine" } },
    false,
    "browser_takes_no_proxy",
  ],
] as const) {
  test(`can-sign-in names the route and says why as a code when it ${what}`, async () => {
    const h = onRoute(routes, { ...route });
    h.browser.takesProxy = takesProxy;
    const result = await h.run(
      Effect.gen(function* flow() {
        yield* call(register, describeStandIn(site.origin));
        return yield* call(canSignIn, as);
      })
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    const ready = result.success;
    assert.equal(ready.ready, false);
    assert.equal(ready.why, "route_unavailable");
    assert.equal(ready.route_state, state);
    assert.equal(ready.route, routes["stand-in"].egress);
  });
}

test("can-sign-in says no_tailscale, naming the route, when the tailscale worker does not answer", async () => {
  const h = harness({
    settings: {
      routes: { "stand-in": { egress: "home-s6", runs_on: "engine" } },
    },
  });
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* call(register, describeStandIn(site.origin));
      return yield* call(canSignIn, as);
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.why, "route_unavailable");
  assert.equal(result.success.route_state, "no_tailscale");
  assert.equal(result.success.route, "home-s6");
});

test("can-sign-in says elsewhere, with no egress name, for a route on another device", async () => {
  const h = onRoute(
    { "stand-in": { runs_on: "device" } },
    { http: true, proves: true, up: true, verified: 0 }
  );
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* call(register, describeStandIn(site.origin));
      return yield* call(canSignIn, as);
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.why, "route_unavailable");
  assert.equal(result.success.route_state, "elsewhere");
  assert.equal(result.success.route, undefined);
});

test("a route with no HTTP proxy refuses a request, naming the route", async () => {
  const route = { http: false, proves: true, up: true, verified: 0 };
  const h = onRoute(
    { "stand-in": { egress: "home-d", runs_on: "engine" } },
    route
  );
  const sent = site.requests.length;
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* call(register, describeStandIn(site.origin));
      return yield* Effect.result(
        call(json, {
          guest: true,
          method: "GET",
          path: "/api/cart",
          site: "stand-in",
        })
      );
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const called = result.success;
  assert.ok(
    called._tag === "Failure" && called.failure._tag === "RouteUnavailable"
  );
  assert.match(
    called.failure.message,
    /egress route home-d.*HTTP gate is not held by the tailscale worker/u
  );
  assert.equal(site.requests.length - sent, 0, "nothing reached the site");
});

test("a browser that takes no proxy per tab gets no tab for a route: refused, naming it, nothing opened", async () => {
  const route = { http: true, proves: true, up: true, verified: 0 };
  const h = onRoute(
    { "stand-in": { egress: "home-e", runs_on: "engine" } },
    route
  );
  h.browser.takesProxy = false;
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* call(register, describeStandIn(site.origin));
      return {
        ready: yield* call(canSignIn, as),
        started: yield* Effect.result(call(signIn, as)),
      };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const { ready, started } = result.success;
  assert.equal(ready.why, "route_unavailable");
  assert.match(ready.reason ?? "", /egress route home-e.*no proxy per tab/u);
  assert.ok(
    started._tag === "Failure" && started.failure._tag === "RouteUnavailable"
  );
  assert.equal(h.browser.opened.count, 0, "no tab opened");
});

test("a route set to go direct while down sends straight from the engine, and says so", async () => {
  const route = { http: true, proves: true, up: false, verified: 0 };
  const h = onRoute(
    { "stand-in": { egress: "home-f", on_down: "direct", runs_on: "engine" } },
    route
  );
  const sent = site.requests.length;
  const through = proxy.seen.length;
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* call(register, describeStandIn(site.origin));
      return yield* call(json, {
        guest: true,
        method: "GET",
        path: "/api/cart",
        site: "stand-in",
      });
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.ok(site.requests.length > sent, "the request reached the site");
  assert.equal(proxy.seen.length - through, 0, "not through the route's proxy");
  assert.ok(
    h.events.some((e) => JSON.stringify(e).includes('"went":"direct"')),
    "the call's event says it went direct"
  );
});

test("a host without a matching site route uses the engine", async () => {
  const owner = harness();
  const registered = await owner.run(
    call(register, describeStandIn("https://shop.example.com:8443"))
  );
  assert.ok(registered._tag === "Success", JSON.stringify(registered));
  const browser = harness({ caller: "browser", vault: owner.vault });

  const registeredHost = await askBrowser(browser, "shop.example.com");
  const unknownHost = await askBrowser(browser, "unregistered.example.com");
  assert.ok(registeredHost._tag === "Success", JSON.stringify(registeredHost));
  assert.ok(unknownHost._tag === "Success", JSON.stringify(unknownHost));
  assert.deepEqual(registeredHost.success, { via: "engine" });
  assert.deepEqual(unknownHost.success, { via: "engine" });
});

test("the browser's host answer uses a proven site route and ignores account routes", async () => {
  const route = {
    expectedBy: "tailnet" as const,
    http: true,
    proves: true,
    up: true,
    verified: 0,
  };
  const routes: Settings["routes"] = {
    "stand-in": { egress: "host-route", runs_on: "engine" },
  };
  const owner = onRoute(routes, route);
  const registered = await owner.run(
    call(register, describeStandIn("https://shop.example.com:8443"))
  );
  assert.ok(registered._tag === "Success", JSON.stringify(registered));

  const browser = browserWithRoute(routes, route, owner.vault);
  const answer = await askBrowser(browser, "shop.example.com");
  assert.ok(answer._tag === "Success", JSON.stringify(answer));
  assert.deepEqual(answer.success, {
    proxy: "socks5://127.0.0.1:1055",
    route: "host-route",
    via: "route",
  });
  assert.equal(route.verified, 1);

  const accountRoute = { http: true, proves: true, up: false, verified: 0 };
  const accountRoutes: Settings["routes"] = {
    "stand-in/personal": { egress: "account-only", runs_on: "engine" },
  };
  const accountOwner = onRoute(accountRoutes, accountRoute);
  const accountSite = await accountOwner.run(
    call(register, describeStandIn("https://account.example.com"))
  );
  assert.ok(accountSite._tag === "Success", JSON.stringify(accountSite));
  const accountBrowser = browserWithRoute(
    accountRoutes,
    accountRoute,
    accountOwner.vault
  );
  const ignored = await askBrowser(accountBrowser, "account.example.com");
  assert.ok(ignored._tag === "Success", JSON.stringify(ignored));
  assert.deepEqual(ignored.success, { via: "engine" });
  assert.equal(accountRoute.verified, 0);
});

test("a host the site's JSON API lives on takes the site's route too", async () => {
  const route = {
    expectedBy: "tailnet" as const,
    http: true,
    proves: true,
    up: true,
    verified: 0,
  };
  const routes: Settings["routes"] = {
    "stand-in": { egress: "api-route", runs_on: "engine" },
  };
  const owner = onRoute(routes, route);
  const registered = await owner.run(
    call(register, {
      ...describeStandIn("https://pages.example.com"),
      apis: [{ origin: "https://api.example.com" }],
    })
  );
  assert.ok(registered._tag === "Success", JSON.stringify(registered));
  const browser = browserWithRoute(routes, route, owner.vault);
  const answer = await askBrowser(browser, "api.example.com");
  assert.ok(answer._tag === "Success", JSON.stringify(answer));
  assert.deepEqual(answer.success, {
    proxy: "socks5://127.0.0.1:1055",
    route: "api-route",
    via: "route",
  });
});

test("a host route that is down is refused, or goes direct when the site says so", async () => {
  const downRoute = { http: true, proves: true, up: false, verified: 0 };
  const downSettings: Settings["routes"] = {
    "stand-in": { egress: "host-down", runs_on: "engine" },
  };
  const downOwner = onRoute(downSettings, downRoute);
  const downSite = await downOwner.run(
    call(register, describeStandIn("https://down.example.com"))
  );
  assert.ok(downSite._tag === "Success", JSON.stringify(downSite));
  const downBrowser = browserWithRoute(
    downSettings,
    downRoute,
    downOwner.vault
  );
  const refused = await askBrowser(downBrowser, "down.example.com");
  assert.ok(refused._tag === "Success", JSON.stringify(refused));
  assert.deepEqual(refused.success, {
    reason: "its exit node is offline",
    route: "host-down",
    via: "refused",
  });

  const directRoute = { http: true, proves: true, up: false, verified: 0 };
  const directSettings: Settings["routes"] = {
    "stand-in": {
      egress: "host-direct",
      on_down: "direct",
      runs_on: "engine",
    },
  };
  const directOwner = onRoute(directSettings, directRoute);
  const directSite = await directOwner.run(
    call(register, describeStandIn("https://direct.example.com"))
  );
  assert.ok(directSite._tag === "Success", JSON.stringify(directSite));
  const directBrowser = browserWithRoute(
    directSettings,
    directRoute,
    directOwner.vault
  );
  const answer = await askBrowser(directBrowser, "direct.example.com");
  assert.ok(answer._tag === "Success", JSON.stringify(answer));
  assert.deepEqual(answer.success, { via: "engine" });
  assert.ok(
    directBrowser.events.some((event) =>
      JSON.stringify(event).includes('"went":"direct"')
    )
  );
});

test("sites sharing a host with different route entries are refused", async () => {
  const routes: Settings["routes"] = {
    "stand-in": { egress: "first-route", runs_on: "engine" },
    "stand-in-shop": { egress: "second-route", runs_on: "engine" },
  };
  const route = { http: true, proves: true, up: true, verified: 0 };
  const h = onRoute(routes, route);
  const sameOrigin = "https://shared.example.com";
  const second = { ...describeStandIn(sameOrigin), id: "stand-in-shop" };
  const registered = await h.run(
    Effect.gen(function* registerBoth() {
      yield* call(register, describeStandIn(sameOrigin));
      yield* call(register, second);
    })
  );
  assert.ok(registered._tag === "Success", JSON.stringify(registered));

  const browser = browserWithRoute(routes, route, h.vault);
  const answer = await askBrowser(browser, "shared.example.com");
  assert.ok(answer._tag === "Success", JSON.stringify(answer));
  assert.deepEqual(answer.success, {
    reason: "sites on shared.example.com are set to different routes",
    route: "conflict",
    via: "refused",
  });
});

test("the host answer refuses callers other than browser, including an unnamed caller", async () => {
  const named = await Effect.runPromise(
    Effect.result(call(forHost, { host: "shop.example.com" })).pipe(
      Effect.provide(harness({ caller: "x" }).worker)
    )
  );
  const unnamed = await Effect.runPromise(
    Effect.result(call(forHost, { host: "shop.example.com" })).pipe(
      Effect.provide(harness().worker)
    )
  );
  assert.ok(named._tag === "Failure", JSON.stringify(named));
  assert.equal(named.failure._tag, "NotAllowed");
  assert.ok(unnamed._tag === "Failure", JSON.stringify(unnamed));
  assert.equal(unnamed.failure._tag, "NotAllowed");
});

test("a proof without an approved expected_by does not establish the exit address", async () => {
  const routes: Settings["routes"] = {
    "stand-in": { egress: "unlisted-proof", runs_on: "engine" },
  };
  const route = {
    expectedBy: null,
    http: true,
    proves: true,
    up: true,
    verified: 0,
  };
  const owner = onRoute(routes, route);
  const registered = await owner.run(
    call(register, describeStandIn("https://unlisted.example.com"))
  );
  assert.ok(registered._tag === "Success", JSON.stringify(registered));
  const browser = browserWithRoute(routes, route, owner.vault);
  const answer = await askBrowser(browser, "unlisted.example.com");
  assert.ok(answer._tag === "Success", JSON.stringify(answer));
  assert.equal(answer.success.via, "refused");
  if (answer.success.via === "refused") {
    assert.match(answer.success.reason, /exit address is not proven/u);
    assert.equal(answer.success.route, "unlisted-proof");
  }
});

test("a failed verification does not prove the exit address even when expected_by is listed", async () => {
  const routes: Settings["routes"] = {
    "stand-in": { egress: "failed-proof", runs_on: "engine" },
  };
  const route = {
    expectedBy: "list" as const,
    http: true,
    proves: false,
    up: true,
    verified: 0,
  };
  const owner = onRoute(routes, route);
  const registered = await owner.run(
    call(register, describeStandIn("https://failed-proof.example.com"))
  );
  assert.ok(registered._tag === "Success", JSON.stringify(registered));
  const browser = browserWithRoute(routes, route, owner.vault);
  const answer = await askBrowser(browser, "failed-proof.example.com");
  assert.ok(answer._tag === "Success", JSON.stringify(answer));
  assert.deepEqual(answer.success, {
    reason:
      "the route's exit address is not proven: traffic left at another address",
    route: "failed-proof",
    via: "refused",
  });
});

test("a route without the new status and proof fields fails closed", async () => {
  const h = onRoute(
    { "stand-in": { egress: "older-worker", runs_on: "engine" } },
    {
      http: true,
      omitExpectedBy: true,
      omitListening: true,
      proves: true,
      up: true,
      verified: 0,
    }
  );
  const sent = site.requests.length;
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* call(register, describeStandIn(site.origin));
      const ready = yield* call(canSignIn, as);
      const request = yield* Effect.result(
        call(json, {
          guest: true,
          method: "GET",
          path: "/api/cart",
          site: "stand-in",
        })
      );
      return { ready, request };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.ready.why, "route_unavailable");
  assert.match(
    result.success.ready.reason ?? "",
    /SOCKS gate is not held by the tailscale worker/u
  );
  assert.ok(
    result.success.request._tag === "Failure" &&
      result.success.request.failure._tag === "RouteUnavailable"
  );
  assert.match(
    result.success.request._tag === "Failure"
      ? result.success.request.failure.reason
      : "",
    /exit address is not proven/u
  );
  assert.equal(h.browser.opened.count, 0);
  assert.equal(site.requests.length, sent);
});

test("a missing SOCKS gate refuses tabs", async () => {
  const route = {
    http: true,
    listening: { http: true, socks: false },
    proves: true,
    up: true,
    verified: 0,
  };
  const h = onRoute(
    { "stand-in": { egress: "no-socks", runs_on: "engine" } },
    route
  );
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* call(register, describeStandIn(site.origin));
      const ready = yield* call(canSignIn, as);
      const started = yield* Effect.result(call(signIn, as));
      return { ready, started };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.ok(
    result.success.started._tag === "Failure" &&
      result.success.started.failure._tag === "RouteUnavailable"
  );
  assert.match(
    result.success.ready.reason ?? "",
    /SOCKS gate is not held by the tailscale worker/u
  );
  assert.match(
    result.success.started._tag === "Failure"
      ? result.success.started.failure.reason
      : "",
    /SOCKS gate is not held by the tailscale worker/u
  );
  assert.equal(result.success.ready.why, "route_unavailable");
  assert.equal(h.browser.opened.count, 0);
});

for (const [label, listening] of [
  ["false", false],
  ["null", null],
] as const) {
  test(`the HTTP gate set to ${label} refuses requests without blocking tabs`, async () => {
    const route = {
      http: true,
      listening: { http: listening, socks: true },
      proves: true,
      up: true,
      verified: 0,
    };
    const h = onRoute(
      { "stand-in": { egress: `no-http-${label}`, runs_on: "engine" } },
      route
    );
    signsIn(h);
    const through = proxy.seen.length;
    const result = await h.run(
      Effect.gen(function* flow() {
        yield* call(register, describeStandIn(site.origin));
        const ready = yield* call(canSignIn, as);
        const started = yield* Effect.result(call(signIn, as));
        const request = yield* Effect.result(
          call(json, {
            guest: true,
            method: "GET",
            path: "/api/cart",
            site: "stand-in",
          })
        );
        return { ready, request, started };
      })
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.deepEqual(result.success.ready, { ready: true });
    assert.equal(result.success.started._tag, "Success");
    assert.deepEqual(h.browser.proxies, ["socks5://127.0.0.1:1055"]);
    assert.ok(
      result.success.request._tag === "Failure" &&
        result.success.request.failure._tag === "RouteUnavailable"
    );
    assert.match(
      result.success.request._tag === "Failure"
        ? result.success.request.failure.reason
        : "",
      /HTTP gate is not held by the tailscale worker/u
    );
    assert.equal(proxy.seen.length, through);
  });
}

test("SOCKS and HTTP proxies outside loopback are refused", async () => {
  const socksRoutes: Settings["routes"] = {
    "stand-in": { egress: "remote-socks", runs_on: "engine" },
  };
  const socksRoute = {
    http: true,
    proves: true,
    socksProxy: "socks5h://proxy.example.com:1055",
    up: true,
    verified: 0,
  };
  const socksOwner = onRoute(socksRoutes, socksRoute);
  const socksSite = await socksOwner.run(
    call(register, describeStandIn("https://remote-socks.example.com"))
  );
  assert.ok(socksSite._tag === "Success", JSON.stringify(socksSite));
  const socksBrowser = browserWithRoute(
    socksRoutes,
    socksRoute,
    socksOwner.vault
  );
  const socksAnswer = await askBrowser(
    socksBrowser,
    "remote-socks.example.com"
  );
  assert.ok(socksAnswer._tag === "Success", JSON.stringify(socksAnswer));
  assert.equal(socksAnswer.success.via, "refused");
  if (socksAnswer.success.via === "refused") {
    assert.match(socksAnswer.success.reason, /SOCKS proxy is not on loopback/u);
  }

  const http = onRoute(
    { "stand-in": { egress: "remote-http", runs_on: "engine" } },
    {
      http: true,
      httpProxy: "http://proxy.example.com:8080",
      proves: true,
      up: true,
      verified: 0,
    }
  );
  const httpSite = await http.run(
    call(register, describeStandIn("https://remote-http.example.com"))
  );
  assert.ok(httpSite._tag === "Success", JSON.stringify(httpSite));
  const request = await http.run(
    Effect.result(
      call(json, {
        guest: true,
        method: "GET",
        path: "/api/cart",
        site: "stand-in",
      })
    )
  );
  assert.ok(request._tag === "Success", JSON.stringify(request));
  assert.ok(
    request.success._tag === "Failure" &&
      request.success.failure._tag === "RouteUnavailable"
  );
  if (request.success._tag === "Failure") {
    assert.match(
      request.success.failure.reason,
      /HTTP proxy is not on loopback/u
    );
  }
});
