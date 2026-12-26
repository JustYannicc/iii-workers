// The map: what it draws from what is set, and what it says when a worker is missing or silent.
import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import type { Schema } from "effect";
import { AtomRegistry } from "effect/reactivity";
import { call, CallFailed, serve, testLayer } from "iii-effect";
import { fakeConsole } from "iii-effect-ui/testing";
import { test } from "vitest";

import { map } from "../src/contracts.ts";
import { mapOf } from "../src/map.ts";
import type { MapParts, MapRouteSet, MapSite } from "../src/map.ts";
import { mapLive } from "../src/read-map.ts";
import type { Diagram } from "../src/shapes.ts";
import { drawn, lacks, mapRead, view } from "../ui/src/map-state.ts";
import { behind, notShown } from "../ui/src/state.ts";

const account = (name: string, service: string, services = [service]) => ({
  account: name,
  hasOwnSteps: false,
  needsPerson: false,
  service,
  services,
  title: name,
});
const via = (
  egress: string,
  on_down: "direct" | "fail" = "fail"
): MapRouteSet => ({ egress, on_down, runs_on: "engine" });
const HOME = {
  exitNodes: ["attic", "cellar"],
  movesOn: true,
  name: "home",
  state: { exitNode: "attic", up: true },
};
const site = (owner: string) => ({ isSite: true, owner });
const api = (owner: string) => ({ isSite: false, owner });
const shop = (more: Partial<MapSite> = {}): MapSite => ({
  accounts: [],
  id: "shop",
  owner: "shop",
  ...more,
});

/** Every line in words, so a test reads like the picture. */
const linesOf = ({ edges, nodes }: Diagram) => {
  const titles = new Map(nodes.map(({ id, title }) => [id, title]));
  return edges.map(({ from, label, to }) => {
    const line = `${titles.get(from)} > ${titles.get(to)}`;
    return label === undefined ? line : `${line} (${label})`;
  });
};
const mapped = (parts: Partial<MapParts>) =>
  mapOf({
    accounts: [],
    routes: [],
    services: new Map([["shop", site("shop")]]),
    sites: [],
    ...parts,
  });
const detailOf = ({ nodes }: Diagram, title: string) =>
  nodes.find((node) => node.title === title)?.detail;
/** The chain of one route. */
const through = (
  { routes }: Pick<ReturnType<typeof mapOf>, "routes">,
  name: string
) => {
  const found = routes.find(({ title }) => title === name);
  assert.ok(found, `no chain for ${name}`);
  return found.diagram;
};

test("a chain runs from the account to the exit nodes of its route", () => {
  const drawing = mapped({
    accounts: [account("me", "shop")],
    routes: [HOME],
    sites: [shop({ route: via("home") })],
  });
  const chain = through(drawing, "home");
  assert.deepEqual(linesOf(chain), [
    "me > Shop",
    "Shop > home",
    "home > attic",
    "home > cellar (stands by)",
  ]);
  assert.equal(detailOf(chain, "home"), "Up");
  assert.equal(detailOf(chain, "attic"), "Online");
  assert.deepEqual([drawing.direct, drawing.nowhere], [[], []]);
});

test("one sign-in is listed under every app it is turned on for, by the worker that serves each", () => {
  const { direct } = mapped({
    accounts: [account("me", "google", ["gmail", "drive"])],
    services: new Map([
      ["drive", api("google-drive")],
      ["gmail", api("gmail")],
    ]),
  });
  assert.deepEqual(direct, [
    { accounts: ["me"], app: "gmail", title: "Gmail" },
    { accounts: ["me"], app: "google-drive", title: "Google Drive" },
  ]);
});

test("accounts of one app that leave differently each stand where they are set to", () => {
  const drawing = mapped({
    accounts: ["a", "b", "c"].map((name) => account(name, "shop")),
    routes: [HOME],
    sites: [
      shop({ accounts: [{ account: "a", route: via("home", "direct") }] }),
    ],
  });
  assert.deepEqual(linesOf(through(drawing, "home")), [
    "a > Shop",
    "Shop > home",
    "home > attic",
    "home > cellar (stands by)",
    "Shop > Directly (if it is down)",
  ]);
  assert.deepEqual(drawing.direct, [
    { accounts: ["b", "c"], app: "shop", title: "Shop" },
  ]);
});

test("a route that is down, unknown or not there says so", () => {
  const sites = [shop({ route: via("home") })];
  const reason = "attic is offline";
  const down = {
    ...HOME,
    state: { exitNode: "attic", reason, up: false },
  };
  const said = (routes: MapParts["routes"]) =>
    detailOf(through(mapped({ routes, sites }), "home"), "home");
  assert.equal(said([down]), "Down: attic is offline");
  assert.equal(
    said([{ ...HOME, state: undefined }]),
    "Its state is not known yet"
  );
  assert.equal(said([]), "No such route on this engine");
  assert.equal(said(undefined), "Its state could not be read");
});

test("a route nothing takes is drawn, and a site set to a browser that is not there goes nowhere", () => {
  const drawing = mapped({
    routes: [HOME],
    sites: [shop({ route: { on_down: "direct", runs_on: "device" } })],
  });
  assert.deepEqual(linesOf(through(drawing, "home")), [
    "home > attic",
    "home > cellar (stands by)",
  ]);
  assert.deepEqual(drawing.nowhere, [
    { accounts: [], app: "shop", title: "Shop" },
  ]);
  assert.deepEqual(drawing.direct, []);
});

test("a map that lacks which site takes which route says so, and never that it is direct", () => {
  const accounts = [account("me", "shop"), account("key", "mail")];
  const services = new Map([
    ["shop", site("shop")],
    ["mail", api("mail")],
  ]);
  const said = mapped({ accounts, services, sites: undefined });
  assert.deepEqual(
    said.unknown.map(({ app }) => app),
    ["shop"]
  );
  assert.deepEqual(
    said.direct.map(({ app }) => app),
    ["mail"]
  );
  // The same for a site that web-sessions does not name, and for a service whose worker is away.
  const others = mapped({
    accounts: [...accounts, account("me", "gone")],
    services,
  });
  assert.deepEqual(
    others.unknown.map(({ app }) => app),
    ["gone", "shop"]
  );
});

test("a key of the same worker does not take its website's route", () => {
  const drawing = mapped({
    accounts: [account("me", "shop"), account("me", "shop-api")],
    routes: [HOME],
    services: new Map([
      ["shop", site("shop")],
      ["shop-api", api("shop")],
    ]),
    sites: [shop({ route: via("home") })],
  });
  assert.equal(
    through(drawing, "home").nodes.filter(({ kind }) => kind === "account")
      .length,
    1
  );
  assert.deepEqual(drawing.direct, [
    { accounts: ["me"], app: "shop", title: "Shop" },
  ]);
});

test("a site's route is drawn though its app is only signed in to by a key", () => {
  const drawing = mapped({
    accounts: [account("me", "shop-app")],
    routes: [HOME],
    services: new Map([
      ["shop", site("shop")],
      ["shop-app", api("shop")],
    ]),
    sites: [shop({ route: via("home") })],
  });
  assert.equal(linesOf(through(drawing, "home"))[0], "Shop > home");
  assert.deepEqual(drawing.direct, [
    { accounts: ["me"], app: "shop", title: "Shop" },
  ]);
});

test("a website that is not listed does not take the route of another one of the same worker", () => {
  const drawing = mapped({
    accounts: [account("me", "club")],
    services: new Map([
      ["club", site("shop")],
      ["store", site("shop")],
    ]),
    sites: [shop({ id: "stores", route: via("home") })],
  });
  assert.deepEqual(
    drawing.unknown.map(({ accounts, app }) => [app, accounts]),
    [["shop", ["me"]]]
  );
});

test("a route that keeps its first exit node says so before anybody looked at it", () => {
  const chain = through(
    mapped({ routes: [{ ...HOME, movesOn: false, state: undefined }] }),
    "home"
  );
  assert.deepEqual(linesOf(chain), [
    "home > attic",
    "home > cellar (not used)",
  ]);
});

test("two services of one sign-in on a website both take its route", () => {
  const drawing = mapped({
    accounts: [account("me", "shop", ["shop-orders", "shop-lists"])],
    routes: [HOME],
    services: new Map([
      ["shop-orders", site("shop")],
      ["shop-lists", site("shop")],
    ]),
    sites: [shop({ route: via("home") })],
  });
  assert.deepEqual(drawing.unknown, []);
  assert.deepEqual(linesOf(through(drawing, "home")).slice(0, 2), [
    "me > Shop",
    "Shop > home",
  ]);
});

test("a site's route is drawn too when its only account has another one", () => {
  const drawing = mapped({
    accounts: [account("me", "shop")],
    routes: [HOME],
    sites: [
      shop({
        accounts: [{ account: "me", route: via("office") }],
        route: via("home"),
      }),
    ],
  });
  assert.equal(linesOf(through(drawing, "home"))[0], "Shop > home");
  assert.equal(linesOf(through(drawing, "office"))[0], "me > Shop");
});

test("an app with two websites on one route is drawn once, with one line to it", () => {
  const drawing = mapped({
    accounts: [account("me", "shop")],
    routes: [HOME],
    sites: [
      shop({ route: via("home") }),
      shop({ id: "stores", route: via("home") }),
    ],
  });
  const chain = through(drawing, "home");
  assert.deepEqual(linesOf(chain).slice(0, 3), [
    "me > Shop",
    "Shop > home",
    "home > attic",
  ]);
  const ids = chain.nodes.map(({ id }) => id);
  assert.deepEqual(ids, [...new Set(ids)]);
});

test("only a route that moves on has exit nodes standing by, and only one that is up an online one", () => {
  const chain = through(
    mapped({
      routes: [
        { ...HOME, movesOn: false, state: { exitNode: "attic", up: false } },
      ],
    }),
    "home"
  );
  assert.deepEqual(linesOf(chain), [
    "home > attic",
    "home > cellar (not used)",
  ]);
  assert.equal(detailOf(chain, "attic"), undefined);
});

test("of two accounts on one route only the one that may leave directly is drawn so", () => {
  const drawing = mapped({
    accounts: [account("a", "shop"), account("b", "shop")],
    routes: [{ ...HOME, exitNodes: ["attic"] }],
    sites: [
      shop({
        accounts: [{ account: "a", route: via("home", "direct") }],
        route: via("home"),
      }),
    ],
  });
  const { edges, nodes } = through(drawing, "home");
  const apps = nodes.filter(({ kind }) => kind === "app");
  assert.equal(apps.length, 2);
  const direct = edges.filter(({ label }) => label === "if it is down");
  assert.equal(direct.length, 1);
  const leads = edges.filter(({ to }) => to === direct[0]?.from);
  assert.deepEqual(
    leads.map(({ from }) => nodes.find(({ id }) => id === from)?.title),
    ["a"]
  );
});

test("an app whose accounts leave directly for two reasons is listed once", () => {
  const { direct } = mapped({
    accounts: [account("a", "shop"), account("b", "shop")],
    sites: [
      shop({
        accounts: [
          { account: "a", route: { on_down: "direct", runs_on: "engine" } },
        ],
      }),
    ],
  });
  assert.deepEqual(direct, [
    { accounts: ["a", "b"], app: "shop", title: "Shop" },
  ]);
});

const IDS = {
  accounts: "connect::accounts::list",
  routes: "tailscale::egress::routes::list",
  services: "connect::services::list",
  sites: "web-sessions::routes::list",
} as const;

/** The map as the worker answers it, over what each of the others says: null is no answer, and one left out is not there. */
const read = async (said: Readonly<Record<string, Schema.Json>>) =>
  await Effect.runPromise(
    call(map, {}).pipe(
      Effect.provide(
        serve(mapLive).pipe(
          Layer.provideMerge(
            testLayer({
              caller: { worker: "apps" },
              intercept: ({ functionId }, proceed) => {
                if (!functionId.includes("::") || functionId === map.id) {
                  return proceed;
                }
                const answer = said[functionId];
                return answer === undefined || answer === null
                  ? Effect.fail(
                      new CallFailed({
                        code:
                          answer === undefined
                            ? "function_not_found"
                            : "TIMEOUT",
                        functionId,
                        message: "no answer",
                      })
                    )
                  : Effect.succeed(answer);
              },
              name: "apps",
            })
          )
        )
      )
    )
  );

const SAID = {
  [IDS.accounts]: {
    accounts: [
      {
        account: "main",
        connected_at: "2026-01-02T03:04:05.000Z",
        default: true,
        display_name: "Me",
        identity: { id: "7", name: "someone@example.com" },
        labels: [],
        scopes: [],
        sign_in_url: "https://example.com/",
        service: "shop",
        services: ["shop"],
        status: "needs_sign_in",
      },
    ],
  },
  [IDS.routes]: {
    routes: [
      {
        auth_key: "secret://EXIT_KEY",
        exit_nodes: ["attic"],
        on_down: "fail-closed",
        route: "home",
        state: {
          exit_node: { in_use: false, name: "attic", online: false },
          reason:
            "the route's node has not signed in yet, so nothing is started: secret_unavailable: secret://EXIT_KEY could not be resolved (SECRET_NOT_FOUND: secret `EXIT_KEY` is not stored)",
          up: false,
        },
      },
    ],
  },
  [IDS.services]: {
    services: [
      {
        accounts: ["main"],
        id: "shop",
        name: "Shop",
        owner: "shop",
        sign_in_url: "https://example.com/",
        suite: "shop",
        suite_name: "Shop",
        takes: "web",
      },
    ],
  },
  [IDS.sites]: {
    sites: [
      {
        accounts: [],
        id: "shop",
        owner: "shop",
        route: { egress: "home", on_down: "fail", runs_on: "engine" },
      },
    ],
  },
};

test("the worker asks the others and draws what they say, no key's name among it", async () => {
  const answer = await read(SAID);
  const chain = through(answer, "home");
  assert.deepEqual(answer.unread, []);
  assert.deepEqual(linesOf(chain), [
    "Me > Shop",
    "Shop > home",
    "home > attic",
  ]);
  assert.match(detailOf(chain, "Me") ?? "", /sign in again/u);
  assert.match(
    detailOf(chain, "home") ?? "",
    /^Down: the key it signs in with/u
  );
  assert.ok(!/EXIT_KEY|someone@/u.test(JSON.stringify(answer)));
});

test("an exit node whose name speaks of a secret is still named", async () => {
  const [route] = SAID[IDS.routes].routes;
  assert.ok(route);
  const reason = "exit node `secret-lair` is offline";
  const answer = await read({
    ...SAID,
    [IDS.routes]: { routes: [{ ...route, state: { ...route.state, reason } }] },
  });
  assert.equal(detailOf(through(answer, "home"), "home"), `Down: ${reason}`);
});

test("a worker that is silent is named; one that is not there only where something needs it", async () => {
  const silent = await read({
    ...SAID,
    [IDS.accounts]: null,
    [IDS.routes]: null,
  });
  assert.deepEqual(silent.unread, ["accounts", "routes"]);
  assert.deepEqual(linesOf(through(silent, "home")), ["Shop > home"]);
  const empty = { direct: [], nowhere: [], routes: [], unknown: [] };
  assert.deepEqual(await read({}), { ...empty, unread: [] });
  const { [IDS.routes]: _tailscale, ...unrouted } = SAID;
  const stateless = await read(unrouted);
  assert.deepEqual(stateless.unread, ["routes"]);
  assert.equal(
    detailOf(through(stateless, "home"), "home"),
    "Its state could not be read"
  );
  const { [IDS.sites]: _sessions, ...unsited } = SAID;
  const sessionless = await read(unsited);
  assert.deepEqual(sessionless.unread, ["sites"]);
  assert.deepEqual(sessionless.direct, []);
  assert.equal(sessionless.unknown.length, 1);
});

test("the page has the map and says what it lacks, and nothing of the automations beside it", async () => {
  const answer = {
    direct: [],
    nowhere: [],
    routes: [],
    unknown: [],
    unread: ["routes"],
  };
  const registry = fakeConsole((functionId) => {
    if (functionId !== map.id) {
      throw new Error("no answer");
    }
    return answer;
  }).registry();
  registry.mount(drawn);
  registry.mount(lacks);
  registry.mount(behind);
  registry.mount(notShown);
  registry.set(view, "map");
  await Effect.runPromise(AtomRegistry.getResult(registry, mapRead));
  assert.deepEqual(registry.get(drawn), answer);
  assert.equal(registry.get(lacks), "whether the routes are up");
  assert.equal(registry.get(notShown), undefined);
});
