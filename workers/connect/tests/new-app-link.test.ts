// A service's page for a new app, opened with its form filled in: what connect puts in, what a
// description may say of it, and which of the two pages a row opens.
import assert from "node:assert/strict";

import { Effect, Exit } from "effect";
import { CurrentInvocation } from "iii-effect";
import { onTestFinished, test } from "vitest";

import type {
  listClients,
  OAuthService,
  NewAppLink,
} from "../src/contracts.ts";
import { listClientsLive } from "../src/oauth-client-list.ts";
import { listServicesLive, registerServiceLive } from "../src/services.ts";
import { suitesOf } from "../ui/src/suites.ts";
import { makeWorld, open } from "./harness.ts";

const APPS = "https://api.chat.example.com/apps";

/** Shaped as Slack's: a manifest as JSON in the address, the scopes a list in it. */
const chat = {
  api: { base_url: "https://chat.example.com" },
  auth: {
    authorization_endpoint: "https://chat.example.com/authorize",
    client: { type: "operator" },
    issuer: "https://chat.example.com",
    more_scopes: ["chat:write"],
    scope_separator: ",",
    scopes: ["channels:read", "users:read"],
    token_endpoint: "https://chat.example.com/token",
    type: "oauth2",
  },
  connecting: {
    app_from: {
      how: "Press Next, then Create.",
      new_app: {
        query: {
          manifest_json: {
            display_information: { name: "iii & co" },
            oauth_config: {
              redirect_urls: ["{redirect_uri}"],
              scopes: { user: "{scopes}" },
            },
            settings: { token_rotation_enabled: false },
          },
          new_app: "1",
          scope: "{scopes}",
        },
        url: APPS,
      },
      url: APPS,
    },
  },
  id: "chat",
  identity: { id: "id", name: "name", path: "/me" },
  name: "Chat",
} as const satisfies OAuthService;

const world = () => {
  const opened = open(makeWorld());
  onTestFinished(opened.close);
  return opened.run;
};
const register = (service: OAuthService) =>
  registerServiceLive.handler(service).pipe(
    Effect.provideService(CurrentInvocation, {
      caller: { function: undefined, invocation: undefined, worker: "chat" },
      functionId: "connect::services::register",
      invocationId: "test",
      recognised: Effect.succeed("recognised" as const),
      within: undefined,
    })
  );
const listed = async (...all: readonly OAuthService[]) => {
  const exit = await world()(
    Effect.gen(function* listing() {
      yield* Effect.forEach(all, register, { discard: true });
      const { services } = yield* listServicesLive.handler({});
      const { clients } = yield* listClientsLive.handler({});
      return { clients, services };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  return exit.value;
};

test("the page for a new app opens with the redirect address and every scope filled in", async () => {
  const { clients, services } = await listed(chat);
  const from = services[0]?.connecting?.app_from;
  assert.ok(from?.new_url !== undefined);
  assert.ok(!("new_app" in from));
  const url = new URL(from.new_url);
  assert.equal(url.origin + url.pathname, APPS);
  assert.equal(url.searchParams.get("new_app"), "1");
  assert.equal(
    url.searchParams.get("scope"),
    "channels:read,users:read,chat:write"
  );
  const redirect = clients[0]?.redirect_uri;
  assert.ok(redirect !== undefined);
  assert.deepEqual(JSON.parse(url.searchParams.get("manifest_json") ?? ""), {
    display_information: { name: "iii & co" },
    oauth_config: {
      redirect_urls: [redirect],
      scopes: { user: ["channels:read", "users:read", "chat:write"] },
    },
    settings: { token_rotation_enabled: false },
  });
});

test("one app serves a suite, so it is made with the scopes of all its services", async () => {
  const suite = { id: "chats", name: "Chats" };
  const files: OAuthService = {
    ...chat,
    auth: { ...chat.auth, more_scopes: [], scopes: ["users:read", "files"] },
    id: "chat-files",
    name: "Chat files",
    suite,
  };
  const { services } = await listed({ ...chat, suite }, files);
  const links = services.map(({ connecting }) => connecting?.app_from?.new_url);
  assert.equal(links.length, 2);
  assert.equal(links[0], links[1]);
  assert.equal(
    new URL(links[0] ?? "").searchParams.get("scope"),
    "channels:read,users:read,chat:write,files"
  );
});

const member = (id: string, suite: string, scope: string): OAuthService => ({
  ...chat,
  auth: { ...chat.auth, more_scopes: [], scopes: [scope] },
  id,
  name: id,
  suite: { id: suite, name: suite },
});

test("one app serves the suites kept apart from another too, so it asks for their scopes", async () => {
  const { services } = await listed(
    member("mail", "google", "mail"),
    member("projects", "google-cloud", "cloud"),
    member("sleep", "google-health", "sleep")
  );
  for (const { connecting } of services) {
    assert.equal(
      new URL(connecting?.app_from?.new_url ?? "").searchParams.get("scope"),
      "mail,cloud,sleep"
    );
  }
});

test("a new app opens the filled form, one already given the list of apps", async () => {
  const { clients, services } = await listed(chat);
  const filled = services[0]?.connecting?.app_from?.new_url;
  assert.ok(filled !== undefined);
  const [needed] = suitesOf(services, [], clients);
  assert.deepEqual(needed?.needsApp?.from, {
    how: "Press Next, then Create.",
    newUrl: filled,
    url: APPS,
  });
  const given: (typeof listClients.output.Type.clients)[number][] = clients.map(
    (client) => ({
      ...client,
      accounts_bound: [],
      client_id: "123.456",
      client_ref: "ref",
      default: true,
      name: "Default",
      secret_set: true,
      state: "set",
    })
  );
  const [set] = suitesOf(services, [], given);
  // The apps there are and the form for another, each at its own address.
  assert.equal(set?.newApp?.from?.url, APPS);
  assert.equal(set?.newApp?.from?.newUrl, filled);
});

test("a filled form that is no plain https page, stands for anything else or is too long is refused", async () => {
  const { new_app: link } = chat.connecting.app_from;
  const refused = async (given: Partial<typeof NewAppLink.Type>) => {
    const exit = await world()(
      register({
        ...chat,
        connecting: { app_from: { new_app: { ...link, ...given }, url: APPS } },
      })
    );
    assert.ok(Exit.isFailure(exit), JSON.stringify(given));
    return String(exit.cause);
  };
  assert.match(await refused({ url: `${APPS}?x=1` }), /goes in query/u);
  assert.match(
    await refused({ url: "http://api.chat.example.com" }),
    /https page/u
  );
  assert.match(
    await refused({ query: { name: "{account}" } }),
    /placeholders/u
  );
  assert.match(await refused({ query: { x: "y".repeat(4000) } }), /longer/u);
});
