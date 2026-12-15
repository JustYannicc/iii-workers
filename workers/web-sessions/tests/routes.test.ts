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
import { afterAll, test } from "vitest";

import {
  canSignIn,
  json,
  listAccounts,
  register,
  signIn,
} from "../src/contracts.ts";
import { egressStatus, egressVerify } from "../src/egress.ts";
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
}

const tailscale = (route: Route) =>
  serve(
    implement(egressStatus, () =>
      Effect.sync(() => {
        if (!route.up) {
          return { reason: "its exit node is offline", up: false };
        }
        const socks = { proxy: "socks5h://127.0.0.1:1055", up: true };
        return route.http ? { ...socks, http_proxy: proxy.url } : socks;
      })
    ),
    implement(egressVerify, () =>
      Effect.sync(() => {
        route.verified += 1;
        return route.proves
          ? { ok: true }
          : { ok: false, reason: "traffic left at another address" };
      })
    )
  );

/** A harness whose routes setting is `routes`, with the tailscale worker answering as `route`. */
const onRoute = (routes: Settings["routes"], route: Route) =>
  harness({ functions: tailscale(route), settings: { routes } });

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
    /egress route home-c.*traffic left at another address/u,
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
  assert.match(called.failure.message, /egress route home-d.*no HTTP proxy/u);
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
