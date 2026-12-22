// Exercise the routes used by the http observers without starting an engine.
import assert from "node:assert/strict";

import { Effect, Exit } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { onTestFinished, test } from "vitest";

import { saveAccount, services, signInUrl, suiteOf } from "../src/accounts.ts";
import { isServiceAccount } from "../src/contracts.ts";
import type { OAuthService, Service } from "../src/contracts.ts";
import { listAccountsLive } from "../src/functions.ts";
import { PAGE_ROUTES } from "../src/page-routes.ts";
import { startPageLive } from "../src/routes.ts";
import { listServicesLive } from "../src/services.ts";
import { stepServices } from "../src/steps-records.ts";
import { describe as amazon } from "./amazon-world.ts";
import { makeWorld, open, PUBLIC_URL } from "./harness.ts";
import { describePin } from "./pin-stand-in.ts";

test("the overview paths fall through to a 404 without a redirect", async () => {
  // Effect's in-memory router stands in for iii's http worker. Every registered
  // route returns its function id so even a page that normally fails is a hit.
  const routes = PAGE_ROUTES.map(({ method, page, path }) =>
    HttpRouter.route(method, path, HttpServerResponse.text(page.id))
  );
  const app = HttpRouter.toWebHandler(HttpRouter.addAll(routes), {
    disableLogger: true,
  });
  onTestFinished(app.dispose);
  const request = async (path: string, method = "GET") =>
    await app.handler(new Request(new URL(path, PUBLIC_URL), { method }));

  const removed = [
    "/connect",
    "/connect/",
    "/connect?x=1",
    "/connect/?service=notes",
    "/connect#notes",
  ];
  await Promise.all(
    removed.map(async (path) => {
      const response = await request(path);
      assert.equal(response.status, 404, path);
      assert.equal(response.headers.get("location"), null, path);
    })
  );
  await Promise.all(
    PAGE_ROUTES.map(async ({ method, page, path }) => {
      const response = await request(path, method);
      assert.equal(await response.text(), page.id);
    })
  );
});

test("only the sign-in, delivery, agent key, pick and marker routes remain", () => {
  const routes = PAGE_ROUTES.map(
    ({ method, path, page }) => `${method} ${path} ${page.id}`
  );
  assert.deepEqual(routes.toSorted(), [
    "GET /connect/agents/new connect::pages::agent-key",
    "GET /connect/callback connect::pages::callback",
    "GET /connect/deliver connect::pages::deliver",
    "GET /connect/marker connect::pages::marker",
    "GET /connect/mcp/callback connect::pages::mcp-callback",
    "GET /connect/pick connect::pages::pick",
    "GET /connect/start connect::pages::start",
    "POST /connect/agents/new connect::pages::agent-key-made",
    "POST /connect/deliver connect::pages::deliver-allow",
    "POST /connect/link connect::pages::link",
    "POST /connect/start connect::pages::start",
  ]);
});

const tasks: OAuthService = {
  api: { base_url: "https://tasks.example.com" },
  auth: {
    client: { type: "dynamic" },
    issuer: "https://tasks.example.com",
    scopes: ["read"],
    type: "oauth2",
  },
  id: "tasks",
  name: "Tasks",
};

const notes: Service = {
  api: { base_url: "https://notes.example.com" },
  auth: { in: "header", name: "x-api-key", type: "api_key" },
  id: "notes",
  name: "Notes",
};

test("a link without a name asks before signing in under a free one and directs key holders to the console", async () => {
  const { close, run } = open(makeWorld());
  const followed = { "sec-fetch-site": "cross-site" };
  const exit = await run(
    Effect.gen(function* unnamed() {
      yield* services.set(tasks.id, tasks);
      yield* services.set(notes.id, notes);
      const signIn = yield* startPageLive.handler({
        headers: followed,
        query_params: { service: tasks.id },
      });
      const key = yield* startPageLive.handler({
        headers: followed,
        query_params: { service: notes.id },
      });
      const renewal = yield* startPageLive.handler({
        headers: followed,
        query_params: { again: "1", service: tasks.id },
      });
      return { key, renewal, signIn };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { key, renewal, signIn } = exit.value;
  // Shown first, as any link is, and its button carries the name connect chose.
  assert.equal(signIn.status_code, 200);
  assert.match(signIn.body, /name="account" value="main"/u);
  assert.match(
    signIn.body,
    /action="http:\/\/127\.0\.0\.1:3111\/connect\/start"/u
  );
  assert.equal(key.status_code, 200);
  assert.match(key.body, /Connections page in iii&#39;s console/u);
  assert.doesNotMatch(key.body, /<form/u);
  assert.equal(renewal.status_code, 400);
  for (const page of [signIn, key, renewal]) {
    assert.equal(page.headers.location, undefined);
  }
});

const desk: OAuthService = {
  api: { base_url: "https://{site}.desk.example.com" },
  auth: { ...tasks.auth, issuer: "https://{site}.login.example.com" },
  id: "desk",
  name: "Desk",
  site: { example: "demo", kind: "label", name: "Workspace" },
};

test.each([
  { service: tasks, site: undefined, issuer: "https://tasks.example.com" },
  { service: desk, site: "team", issuer: "https://team.login.example.com" },
])(
  "a named $service.name link asks before going to $issuer",
  async ({ service, site, issuer }) => {
    const { close, run } = open(makeWorld());
    onTestFinished(close);
    const link = new URL(signInUrl(PUBLIC_URL, service.id, "work", site));
    const exit = await run(
      Effect.gen(function* followLink() {
        yield* services.set(service.id, service);
        return yield* startPageLive.handler({
          headers: { "sec-fetch-site": "cross-site" },
          query_params: Object.fromEntries(link.searchParams),
        });
      })
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
    const { body, headers, status_code } = exit.value;
    assert.equal(status_code, 200);
    assert.equal(headers.location, undefined);
    assert.ok(body.includes(`Continue to ${issuer}`));
    assert.ok(
      body.includes(`<form method="post" action="${PUBLIC_URL}/connect/start"`)
    );
    assert.ok(body.includes(`name="service" value="${service.id}"`));
    assert.match(body, /name="account" value="work"/u);
    if (site !== undefined) {
      assert.match(body, /name="site" value="team"/u);
    }
  }
);

const web: Service = {
  api: { base_url: "https://shop.example.com" },
  auth: { site: "shop", type: "web_session" },
  id: "shop",
  name: "Shop",
};
const mcp: Service = {
  api: { base_url: "https://mcp.tracker.example.com" },
  auth: { server: "tracker", type: "mcp" },
  id: "tracker",
  name: "Tracker",
};

const portal: Service = {
  api: { base_url: "https://portal.example.com" },
  auth: { scopes: ["sso:account:access"], type: "aws_identity_center" },
  id: "aws",
  name: "AWS",
  site: {
    example: "example.awsapps.com",
    kind: "host",
    name: "Access portal",
    region: "Region",
  },
};

const client: Service = {
  api: { base_url: "https://fleet.example.com" },
  auth: {
    token_endpoint: "https://fleet.example.com/token",
    type: "client_credentials",
  },
  id: "fleet",
  name: "Fleet",
};

const plex = describePin("https://plex.example.com");
const kinds = [
  tasks,
  notes,
  web,
  mcp,
  plex,
  portal,
  client,
  amazon({ host: "books.example.com", url: "https://books.example.com" }),
];

const stored = {
  account: "main",
  connected_at: "2026-01-01T00:00:00.000Z",
  identity: { id: "1", name: "Ada" },
  scopes: [],
  status: "connected",
} as const;

test("services and accounts list only start links across all service kinds", async () => {
  const { close, run } = open(makeWorld());
  onTestFinished(close);
  const exit = await run(
    Effect.gen(function* listed() {
      for (const service of kinds) {
        yield* services.set(service.id, service);
        // mcp-client keeps its own accounts.
        if (service.auth.type !== "mcp") {
          yield* saveAccount({
            ...stored,
            service: suiteOf(service),
            on: { [service.id]: service.api.base_url },
          });
        }
      }
      yield* saveAccount({
        ...stored,
        service: suiteOf(plex),
        account: "idle",
        on: {},
      });
      return {
        accounts: (yield* listAccountsLive.handler({})).accounts,
        services: (yield* listServicesLive.handler({})).services,
      };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { accounts, services: listed } = exit.value;
  assert.deepEqual(
    listed.map(({ id }) => id).toSorted(),
    kinds.map(({ id }) => id).toSorted()
  );
  assert.equal(accounts.length, kinds.length);
  for (const entry of listed) {
    assert.equal(
      entry.sign_in_url,
      `${PUBLIC_URL}/connect/start?service=${entry.id}`
    );
  }
  for (const account of accounts) {
    assert.ok(isServiceAccount(account));
    const url = new URL(account.sign_in_url);
    assert.equal(url.pathname, "/connect/start");
    assert.equal(url.hash, "");
    if (account.account === "idle") {
      assert.equal(url.searchParams.get("suite"), account.service);
      assert.equal(url.searchParams.has("service"), false);
    } else {
      assert.equal(url.searchParams.get("service"), account.services[0]);
    }
    assert.equal(
      url.searchParams.get("account"),
      account.account === "idle" ? null : "main"
    );
  }
});

test("suite and worker step links send the person to Connections without choosing a service", async () => {
  const { close, run } = open(makeWorld());
  onTestFinished(close);
  const exit = await run(
    Effect.gen(function* followed() {
      yield* services.set(plex.id, plex);
      yield* stepServices.set("shop", {
        id: "shop",
        name: "Shop",
        worker: "shop",
        kept: "on_machine",
      });
      return yield* Effect.forEach([suiteOf(plex), "shop"], (id) =>
        startPageLive.handler({
          headers: {},
          query_params: Object.fromEntries(
            new URL(signInUrl(PUBLIC_URL, id)).searchParams
          ),
        })
      );
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  for (const page of exit.value) {
    assert.equal(page.status_code, 200);
    assert.equal(page.headers.location, undefined);
    assert.match(page.body, /Connections page/u);
    assert.doesNotMatch(page.body, /<form/u);
  }
});
