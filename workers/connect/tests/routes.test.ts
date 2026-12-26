// Every route to connecting goes through connect's page: a service a stock worker carries gets
// its credential by reference, an MCP server is signed in to by mcp-client, and a key can come
// straight from the person's vault. mcp-client and the vault stand in as functions.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";

import {
  Context,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Schema,
  Scope,
} from "effect";
import { call, CurrentInvocation, implement, serve } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { stateGet, stateList, stateSet } from "iii-effect/state";
import { onTestFinished, test } from "vitest";

import {
  findAccount,
  PublicUrl,
  services,
  updateAccount,
} from "../src/accounts.ts";
import { accountAttemptLive } from "../src/attempts.ts";
import { authGetTokenLive } from "../src/auth-token.ts";
import {
  configurationGet,
  configurationList,
  functionsList,
  mcpLoginComplete,
  mcpLoginStart,
  vaultPickOffer,
  workersList,
  webFetch,
} from "../src/callees.ts";
import { Service as ServiceSchema } from "../src/contracts.ts";
import type { OAuthService, Service } from "../src/contracts.ts";
import { deliverAllowPageLive, deliverPageLive } from "../src/deliver-page.ts";
import { confirmDelivery, deliverAll } from "../src/deliver.ts";
import {
  removeAccountLive,
  requestLive,
  signInLive,
} from "../src/functions.ts";
import { bindKey } from "../src/key-bindings-store.ts";
import { destinationsOf } from "../src/key-bindings.ts";
import { link } from "../src/keys.ts";
import { operatorClients } from "../src/oauth-clients.ts";
import { Operator, operatorFromEnv } from "../src/operator.ts";
import {
  mcpCallbackPageLive,
  pickPageLive,
  startPageLive,
} from "../src/routes.ts";
import {
  MARKER_PATH,
  marker,
  markerPageLive,
  markerUrl,
  probeOn,
  SelfFetch,
  selfFetchLayerOn,
  servesConnect,
} from "../src/self-fetch.ts";
import type { Machine, probe, SelfFetchRefusal } from "../src/self-fetch.ts";
import { removeServiceLive } from "../src/service-owners.ts";
import { listServicesLive, registerServiceLive } from "../src/services.ts";
import { defaults } from "../src/settings.ts";
import { expectEnded } from "./attempt-checks.ts";
import { connect, makeWorld, open, POSTED, PUBLIC_URL } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();

const failure = <A, E>(exit: Exit.Exit<A, E>): E => {
  assert.ok(Exit.isFailure(exit), "expected a failure");
  const [reason] = exit.cause.reasons;
  assert.ok(reason !== undefined && reason._tag === "Fail");
  return reason.error;
};

// A service a stock worker carries: connect signs in, the stock worker reads secret://CHAT_TOKEN.
const chat: OAuthService = {
  ...provider.service,
  deliver: { secret: "CHAT_TOKEN", worker: "slack" },
  id: "chat",
  name: "Chat",
};

// An entry the configuration worker refuses to read.
const UNREADABLE = Symbol("unreadable");

/** Settings entries by id: a JSON value, or one that cannot be read. */
type SettingsEntries = Record<string, Schema.Json | typeof UNREADABLE>;

// The engine's settings entries, as iii's configuration worker answers them; changed in place.
const settingsEntries = (entries: SettingsEntries) =>
  serve(
    implement(configurationList, () =>
      Effect.succeed({
        configurations: Object.keys(entries).map((id) => ({ id })),
      })
    ),
    implement(configurationGet, ({ id }) =>
      entries[id] === UNREADABLE
        ? Effect.die(new Error(`${id} could not be read`))
        : Effect.succeed({ id, value: entries[id] ?? null })
    )
  );

// chat may hand its sign-in to slack, and to github; the operator's own login may allow it.
const OPERATOR = "him@example.com";
const ALLOWED = {
  allow_logins: [OPERATOR],
  deliver_to: { chat: ["slack", "github"] },
};
// What `tailscale serve` adds for the published page: the calling device's login.
const AS_OPERATOR = { "tailscale-user-login": OPERATOR };

const TARGET = {
  account: "main",
  secret: "CHAT_TOKEN",
  suite: "chat",
  worker: "slack",
};

const proposing = (deliverTo: { worker: string; secret: string }) => ({
  ...chat,
  deliver: deliverTo,
});

/** An offer as connect keeps it in state: only its expiry is read, the rest kept as it is. */
const StoredOffer = Schema.StructWithRest(
  Schema.Struct({ expires_at: Schema.Finite }),
  [Schema.Record(Schema.String, Schema.Json)]
);

/** The page's question: its status, body and the one-time token of its form. */
const ask = (account?: string, headers: Record<string, string> = AS_OPERATOR) =>
  deliverPageLive
    .handler({
      headers,
      query_params:
        account === undefined
          ? { service: "chat" }
          : { account, service: "chat" },
    })
    .pipe(
      Effect.map((page) => ({
        ...page,
        offer:
          /offer=(?<token>[A-Za-z0-9_-]{32})/u.exec(page.body)?.groups?.token ??
          "",
      }))
    );

/** What a browser sends with the page's own POST: its fetch metadata and its exact Origin. */
const FROM_PAGE = {
  origin: new URL(PUBLIC_URL).origin,
  "sec-fetch-site": "same-origin",
};

const SAME_ORIGIN = { ...FROM_PAGE, ...AS_OPERATOR };

/** The person's answer: the form's POST with the token. */
const answer = (offer: string, headers: Record<string, string> = SAME_ORIGIN) =>
  deliverAllowPageLive.handler({ headers, query_params: { offer } });

/** Ask and answer, as a person on the page does. */
const allow = (account?: string) =>
  Effect.flatMap(ask(account), (page) => answer(page.offer));

test("a stock worker's secret holds the account's current token, renewed before it runs out", async () => {
  const world = makeWorld(ALLOWED);
  const { close, run } = open(world);
  provider.lifetime = 3600;
  const first = await run(
    Effect.gen(function* signIn() {
      yield* connect(provider, "main", chat);
      const allowed = yield* allow();
      yield* deliverAll();
      return { allowed, token: provider.accessToken };
    }).pipe(Effect.provide(settingsEntries({})))
  );
  assert.ok(Exit.isSuccess(first));
  assert.equal(first.value.allowed.status_code, 200);
  assert.equal(world.secrets.get("CHAT_TOKEN"), first.value.token);
  assert.deepEqual(world.readersOf.get("CHAT_TOKEN"), ["slack"]);
  // A token that runs out within the margin is renewed and delivered again.
  provider.lifetime = 60;
  const second = await run(
    Effect.gen(function* shortLived() {
      yield* connect(provider, "main", chat);
      const before = provider.refreshes;
      yield* deliverAll();
      return {
        renewed: provider.refreshes - before,
        token: provider.accessToken,
      };
    }).pipe(Effect.provide(settingsEntries({})))
  );
  await close();
  provider.lifetime = 3600;
  assert.ok(Exit.isSuccess(second));
  assert.equal(second.value.renewed, 1);
  assert.equal(world.secrets.get("CHAT_TOKEN"), second.value.token);
});

test("a service turned off for the account takes its token back from the worker that got it", async () => {
  const world = makeWorld(ALLOWED);
  const { close, run } = open(world);
  onTestFinished(close);
  const exit = await run(
    Effect.gen(function* takenOut() {
      yield* connect(provider, "main", chat);
      yield* allow();
      yield* deliverAll();
      assert.equal(world.secrets.has("CHAT_TOKEN"), true);
      const record = yield* findAccount(chat.id, "main");
      yield* updateAccount(record, (current) => ({
        ...current,
        on: { another: "https://another.example.com" },
      }));
      yield* deliverAll();
      assert.equal(world.secrets.has("CHAT_TOKEN"), false);
    }).pipe(Effect.provide(settingsEntries({})))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("the allow page lets its own form carry its Origin, and sends nothing of its address to another site", async () => {
  const world = makeWorld(ALLOWED);
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* page() {
      yield* connect(provider, "main", chat);
      return yield* ask();
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  // Under no-referrer a browser sends "Origin: null" with the form's POST, which the allow refuses.
  assert.equal(exit.value.headers?.["referrer-policy"], "same-origin");
});

test("the allow is a POST with a one-time token for what was shown: not a link, not a replay, not a forged header", async () => {
  const world = makeWorld(ALLOWED);
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* allowOnce() {
      yield* connect(provider, "main", chat);
      // A GET, even one that says allow, only asks.
      const linked = yield* deliverPageLive.handler({
        headers: SAME_ORIGIN,
        query_params: { allow: "1", offer: "x".repeat(32), service: "chat" },
      });
      const afterLink = world.secrets.has("CHAT_TOKEN");
      const page = yield* ask();
      const forged = yield* answer(page.offer, {});
      // A self-set same-origin header without the operator's login, or with another login.
      const sameOriginOnly = yield* answer(page.offer, FROM_PAGE);
      const otherLogin = yield* answer(page.offer, {
        ...FROM_PAGE,
        "tailscale-user-login": "someone@example.com",
      });
      const otherOrigin = yield* answer(page.offer, {
        ...SAME_ORIGIN,
        origin: "https://elsewhere.example.com",
      });
      // Fetch metadata alone is not enough: the form's POST carries its Origin, exactly.
      const { origin: _origin, ...noOriginHeaders } = SAME_ORIGIN;
      const noOrigin = yield* answer(page.offer, noOriginHeaders);
      const afterForged = world.secrets.has("CHAT_TOKEN");
      const unknown = yield* answer("y".repeat(32));
      const allowed = yield* answer(page.offer);
      const delivered = world.secrets.get("CHAT_TOKEN");
      const replayed = yield* answer(page.offer);
      // A question that no longer matches allows nothing: the service changed its mind meanwhile.
      const stale = yield* ask();
      yield* services.set(
        "chat",
        proposing({ secret: "CHAT_TOKEN_2", worker: "github" })
      );
      const late = yield* answer(stale.offer);
      return {
        afterForged,
        afterLink,
        allowed,
        delivered,
        forged,
        late,
        linked,
        otherLogin,
        noOrigin,
        otherOrigin,
        page,
        replayed,
        sameOriginOnly,
        unknown,
      };
    }).pipe(Effect.provide(settingsEntries({})))
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  const v = exit.value;
  assert.equal(v.linked.status_code, 200);
  assert.equal(
    v.sameOriginOnly.status_code,
    403,
    "a self-set same-origin header is not the person"
  );
  assert.equal(
    v.otherLogin.status_code,
    403,
    "only the operator's login allows"
  );
  assert.equal(v.afterLink, false, "a link allows nothing");
  assert.match(v.page.body, /method="post"/u);
  assert.match(v.page.body, /ada@example\.com/u);
  // No secret's name on the page itself: it is behind the disclosure, for tracing.
  const [shownPart = ""] = v.page.body.split("<details>");
  assert.doesNotMatch(shownPart, /secret:\/\//u);
  assert.match(v.page.body, /<summary>For tracing<\/summary>/u);
  assert.equal(v.forged.status_code, 403);
  assert.equal(v.otherOrigin.status_code, 403);
  assert.equal(v.noOrigin.status_code, 403);
  assert.equal(v.afterForged, false);
  assert.equal(v.unknown.status_code, 400);
  assert.equal(v.allowed.status_code, 200);
  assert.ok(v.delivered !== undefined);
  assert.equal(v.replayed.status_code, 400, "a token is used once");
  assert.equal(v.late.status_code, 400);
  assert.match(v.late.body, /something else/u);
  assert.equal(world.secrets.has("CHAT_TOKEN_2"), false);
});

const proposed = (deliverTo: { worker: string; secret: string }) =>
  services.set("chat", proposing(deliverTo)).pipe(Effect.flatMap(() => ask()));

test("readers are per service, and names others read or hold are refused", async () => {
  const world = makeWorld(ALLOWED);
  world.secrets.set("SOMEONE_ELSES", "theirs");
  const entries = {
    "default-github": { token: "secret://PLANTED" },
    "default-slack": { user_token: "secret://CHAT_TOKEN" },
  } satisfies SettingsEntries;
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* rules() {
      yield* connect(provider, "main", chat);
      const unlisted = yield* proposed({
        secret: "CHAT_TOKEN",
        worker: "llm-router",
      });
      // A name another worker's settings already read: the service could plant a value there.
      const planted = yield* proposed({ secret: "PLANTED", worker: "slack" });
      const overwrite = yield* proposed({
        secret: "SOMEONE_ELSES",
        worker: "slack",
      });
      const overwritten = yield* answer(overwrite.offer);
      const reserved = yield* proposed({ secret: "IMPORT_X", worker: "slack" });
      // Its own worker's settings reading it: shown, and allowed with it.
      const bound = yield* proposed({ secret: "CHAT_TOKEN", worker: "slack" });
      const allowed = yield* answer(bound.offer);
      // Another worker starts reading it afterwards: the delivery is taken back.
      entries["default-github"] = { token: "secret://CHAT_TOKEN" };
      yield* deliverAll();
      return { allowed, bound, overwritten, planted, reserved, unlisted };
    }).pipe(Effect.provide(settingsEntries(entries)))
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  const v = exit.value;
  assert.equal(v.unlisted.status_code, 400);
  assert.match(v.unlisted.body, /CONNECT_DELIVER_TO/u);
  assert.equal(v.planted.status_code, 400);
  assert.match(v.planted.body, /default-github/u);
  assert.match(v.overwritten.body, /exists already/u);
  assert.equal(world.secrets.get("SOMEONE_ELSES"), "theirs");
  assert.equal(v.reserved.status_code, 400);
  assert.match(v.bound.body, /default-slack/u);
  assert.equal(v.allowed.status_code, 200);
  assert.equal(world.secrets.has("CHAT_TOKEN"), false, "taken back");
});

const keyed: Service = {
  api: { base_url: provider.service.api.base_url },
  auth: { in: "header", name: "x-api-key", type: "api_key" },
  id: "keyed",
  identity: { id: "id", name: "email", path: "/api/me" },
  name: "Keyed",
};

test("each name connect must not write is refused with its reason", async () => {
  const world = makeWorld(ALLOWED);
  world.secrets.set("CHAT_KEY", "k-1");
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* reasons() {
      yield* connect(provider, "main", chat);
      // A key linked as an account of another service, kept as CHAT_KEY.
      provider.keys.set("k-1", { email: "kay@example.com", id: "u-kay" });
      yield* services.set(keyed.id, keyed);
      yield* bindKey("CHAT_KEY", "keyed", undefined, destinationsOf(keyed));
      yield* link({
        account: "main",
        secret: "secret://CHAT_KEY",
        service: "keyed",
      });
      yield* operatorClients.set("other-suite", {
        client_id: "c",
        client_secret: "secret://APP_SECRET",
      });
      return {
        app: yield* proposed({ secret: "APP_SECRET", worker: "slack" }),
        connects: yield* proposed({
          secret: "connect.chat.main",
          worker: "slack",
        }),
        imported: yield* proposed({ secret: "IMPORT_X", worker: "slack" }),
        linkedKey: yield* proposed({ secret: "CHAT_KEY", worker: "slack" }),
      };
    }).pipe(Effect.provide(settingsEntries({})))
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.match(exit.value.app.body, /key or an app/u);
  assert.match(exit.value.imported.body, /keeps for itself/u);
  assert.match(exit.value.connects.body, /keeps for itself/u);
  assert.match(exit.value.linkedKey.body, /key or an app/u);
});

test("a name is matched whole: one a worker reads does not reserve a longer one", async () => {
  const world = makeWorld(ALLOWED);
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* whole() {
      yield* connect(provider, "main", chat);
      return yield* proposed({ secret: "CHAT_TOKEN_2", worker: "slack" });
    }).pipe(
      Effect.provide(
        settingsEntries({ "default-github": { token: "secret://CHAT_TOKEN" } })
      )
    )
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(exit.value.status_code, 200);
});

test("a cross-site answer, an expired one and a second of two at once allow nothing more", async () => {
  const world = makeWorld(ALLOWED);
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* edges() {
      yield* connect(provider, "main", chat);
      const crossSite = yield* answer((yield* ask()).offer, {
        "sec-fetch-site": "cross-site",
      });
      // A question nobody answered in time.
      const stale = yield* ask();
      const scope = "connect.delivery-offers";
      const kept = Schema.decodeUnknownSync(StoredOffer)(
        yield* call(stateGet, { key: stale.offer, scope })
      );
      yield* call(stateSet, {
        key: stale.offer,
        scope,
        value: { ...kept, expires_at: 0 },
      });
      const expired = yield* answer(stale.offer);
      return { crossSite, expired };
    }).pipe(Effect.provide(settingsEntries({})))
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(exit.value.crossSite.status_code, 403);
  assert.equal(exit.value.expired.status_code, 400);
  assert.equal(world.secrets.has("CHAT_TOKEN"), false);
  // Two answers with one token at once: one is taken, the other finds nothing.
  const both = makeWorld(ALLOWED);
  const twice = open(both);
  const raced = await twice.run(
    Effect.gen(function* race() {
      yield* connect(provider, "main", chat);
      const { offer } = yield* ask();
      return yield* Effect.all([answer(offer), answer(offer)], {
        concurrency: "unbounded",
      });
    }).pipe(Effect.provide(settingsEntries({})))
  );
  await twice.close();
  assert.ok(Exit.isSuccess(raced));
  assert.deepEqual(
    raced.value.map((page) => page.status_code).toSorted((a, b) => a - b),
    [200, 400]
  );
});

test("an entry that cannot be read stops new allows, not the deliveries already allowed", async () => {
  const world = makeWorld(ALLOWED);
  const entries: SettingsEntries = {};
  const { close, run } = open(world);
  provider.lifetime = 60;
  const exit = await run(
    Effect.gen(function* unreadable() {
      yield* connect(provider, "main", chat);
      yield* allow();
      const first = world.secrets.get("CHAT_TOKEN");
      entries.broken = UNREADABLE;
      const refused = yield* ask();
      provider.expireAccessToken();
      yield* deliverAll();
      return { first, refused };
    }).pipe(Effect.provide(settingsEntries(entries)))
  );
  provider.lifetime = 3600;
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(exit.value.refused.status_code, 400);
  assert.match(exit.value.refused.body, /broken/u);
  const now = world.secrets.get("CHAT_TOKEN");
  assert.ok(now !== undefined && now !== exit.value.first, "still renewed");
});

test("a service not listed in CONNECT_DELIVER_TO hands its credential to nobody", async () => {
  const world = makeWorld({ allow_logins: [OPERATOR] });
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* unlistedService() {
      yield* connect(provider, "main", chat);
      return yield* ask();
    }).pipe(Effect.provide(settingsEntries({})))
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(exit.value.status_code, 400);
  assert.match(exit.value.body, /CONNECT_DELIVER_TO/u);
});

test("one secret per account with {ACCOUNT}, each allowed on its own, each taken back with its account", async () => {
  const world = makeWorld(ALLOWED);
  const perAccount = proposing({
    secret: "CHAT_{ACCOUNT}_TOKEN",
    worker: "slack",
  });
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* eachAccount() {
      provider.person = { email: "ada@example.com", id: "u-1" };
      yield* connect(provider, "main", perAccount);
      provider.person = { email: "bo@example.com", id: "u-2" };
      yield* connect(provider, "work-2", perAccount);
      const main = yield* allow("main");
      const work = yield* allow("work-2");
      const both = [
        world.secrets.has("CHAT_MAIN_TOKEN"),
        world.secrets.has("CHAT_WORK_2_TOKEN"),
      ];
      yield* removeAccountLive.handler({ account: "work-2", service: "chat" });
      yield* deliverAll();
      return { both, main, work };
    }).pipe(Effect.provide(settingsEntries({})))
  );
  provider.person = { email: "ada@example.com", id: "u-1" };
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(exit.value.main.status_code, 200);
  assert.equal(exit.value.work.status_code, 200);
  assert.deepEqual(exit.value.both, [true, true]);
  assert.ok(world.secrets.has("CHAT_MAIN_TOKEN"));
  assert.equal(world.secrets.has("CHAT_WORK_2_TOKEN"), false);
});

test("a delivery moved to another suite is taken back, not handed that suite's sign-in", async () => {
  const world = makeWorld(ALLOWED);
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* resuited() {
      yield* connect(provider, "main", chat);
      yield* confirmDelivery(chat, TARGET, []);
      const delivered = world.secrets.has("CHAT_TOKEN");
      yield* services.set("chat", {
        ...chat,
        suite: { id: "elsewhere", name: "Elsewhere" },
      });
      yield* deliverAll();
      return delivered;
    }).pipe(Effect.provide(settingsEntries({})))
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(exit.value, true);
  assert.equal(world.secrets.has("CHAT_TOKEN"), false);
});

// An MCP server mcp-client signs in to.
const linear: Service = {
  api: { base_url: "https://mcp.linear.example.com" },
  auth: { server: "linear-me", type: "mcp" },
  id: "linear",
  name: "Linear",
};

const named = (server: string) =>
  Schema.is(ServiceSchema)({ ...linear, auth: { server, type: "mcp" } });

test("an MCP server is named as mcp-client names its entries", () => {
  assert.equal(named("linear-me"), true);
  assert.equal(named("a".repeat(24)), true);
  // A digit first, or a dash last, is fine to mcp-client.
  assert.equal(named("1linear"), true);
  assert.equal(named("linear-"), true);
  for (const refused of [
    "Linear-me",
    "linear_me",
    "linear.me",
    "-linear",
    "a".repeat(25),
    "",
  ]) {
    assert.equal(named(refused), false, refused);
  }
});

/**
 * The engine's function list, as a stand-in: which worker serves each function; those workers are
 * connected unless `stopped` says otherwise.
 */
const servedFunctions = (
  served: Readonly<Record<string, string>>,
  stopped: readonly string[] = [],
  alsoRunning: readonly string[] = []
) =>
  serve(
    implement(functionsList, () =>
      Effect.succeed({
        functions: Object.entries(served).map(([id, worker]) => ({
          function_id: id,
          worker_name: worker,
        })),
      })
    ),
    implement(workersList, () =>
      Effect.succeed({
        workers: [...Object.values(served), ...alsoRunning].map((name) => ({
          name,
          status: stopped.includes(name) ? "disconnected" : "connected",
        })),
      })
    )
  );

const mcpClient = (seen: string[]) =>
  serve(
    implement(mcpLoginStart, (input) =>
      Effect.sync(() => {
        const server = "server" in input ? input.server : input.manual_server;
        seen.push(`start ${server}`);
        return {
          authorize_url: `https://mcp.linear.example.com/authorize?server=${server}`,
          expires_at: 0,
          redirect_uri: "https://engine.example.com/connect/mcp/callback",
        };
      })
    ),
    implement(mcpLoginComplete, ({ callback_url: url }) =>
      Effect.sync(() => {
        seen.push(`complete ${url}`);
        return {};
      })
    )
  );

test("the generic start page refuses a stored managed MCP service without a declaration", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* managedStart() {
      yield* services.set(linear.id, {
        ...linear,
        auth: { type: "mcp_client", url: "https://mcp.linear.example.com/mcp" },
      });
      const { attempt, url } = yield* signInLive.handler({
        service: linear.id,
        account: "work",
      });
      const page = yield* startPageLive.handler({
        ...POSTED,
        query_params: Object.fromEntries(new URL(url).searchParams),
      });
      yield* expectEnded(attempt, linear.id, { key: "sign-in.unavailable" });
      return page;
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.status_code, 400);
  assert.match(exit.value.body, /accounts are added on the Connections page/u);
});

test("an MCP server is connected from connect's page: mcp-client starts and finishes it", async () => {
  const seen: string[] = [];
  const { close, run } = open(makeWorld());
  const query = { account: "main", service: "linear" };
  const exit = await run(
    Effect.gen(function* mcp() {
      yield* services.set(linear.id, linear);
      const tracked = yield* signInLive.handler(query);
      const started = yield* startPageLive
        .handler({
          ...POSTED,
          query_params: Object.fromEntries(new URL(tracked.url).searchParams),
        })
        .pipe(
          Effect.provide(
            servedFunctions({ "mcp-client::login::start": "mcp-client" })
          )
        );
      assert.deepEqual(
        yield* accountAttemptLive.handler({ attempt: tracked.attempt }),
        { service: "", state: "gone" }
      );
      // Answered by another worker than mcp-client, or listed under its name while no worker by
      // that name is connected: nobody is sent anywhere.
      const impostor = yield* startPageLive
        .handler({ ...POSTED, query_params: query })
        .pipe(
          Effect.provide(
            servedFunctions({ "mcp-client::login::start": "other" })
          )
        );
      const unnamed = yield* startPageLive
        .handler({ ...POSTED, query_params: query })
        .pipe(
          Effect.provide(
            servedFunctions({ "mcp-client::login::start": "mcp-client" }, [
              "mcp-client",
            ])
          )
        );
      // mcp-client itself, sending the browser somewhere the description does not name.
      yield* services.set(linear.id, {
        ...linear,
        api: { base_url: "https://elsewhere.example.com" },
      });
      const elsewhere = yield* startPageLive
        .handler({ ...POSTED, query_params: query })
        .pipe(
          Effect.provide(
            servedFunctions({ "mcp-client::login::start": "mcp-client" })
          )
        );
      // Named as where it signs in: sent there.
      yield* services.set(linear.id, {
        ...linear,
        api: { base_url: "https://elsewhere.example.com" },
        auth: {
          server: "linear-me",
          sign_in_origins: ["https://mcp.linear.example.com"],
          type: "mcp",
        },
      });
      const declared = yield* startPageLive
        .handler({ ...POSTED, query_params: query })
        .pipe(
          Effect.provide(
            servedFunctions({ "mcp-client::login::start": "mcp-client" })
          )
        );
      const finished = yield* mcpCallbackPageLive.handler({
        headers: {},
        query_params: { code: "c-1", state: "s-1" },
      });
      const asked = yield* Effect.exit(
        requestLive.handler({ method: "GET", path: "/x", service: "linear" })
      );
      const misnamed = yield* Effect.exit(
        registerServiceLive.handler({
          ...linear,
          auth: {
            server: "linear-me",
            sign_in_origins: ["https://auth.example.com/login"],
            type: "mcp",
          },
          id: "linear-2",
        })
      );
      return {
        asked,
        declared,
        elsewhere,
        finished,
        impostor,
        misnamed,
        started,
        unnamed,
      };
    }).pipe(Effect.provide(mcpClient(seen)))
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  const {
    asked,
    declared,
    elsewhere,
    finished,
    impostor,
    misnamed,
    started,
    unnamed,
  } = exit.value;
  assert.equal(unnamed.status_code, 502);
  assert.match(failure(misnamed).message, /origins only/u);
  assert.equal(started.status_code, 302);
  assert.equal(
    started.headers.location,
    "https://mcp.linear.example.com/authorize?server=linear-me"
  );
  assert.equal(impostor.status_code, 502);
  assert.match(impostor.body, /mcp-client is not the worker answering/u);
  assert.equal(elsewhere.status_code, 502);
  assert.match(elsewhere.body, /does not name/u);
  assert.equal(declared.status_code, 302);
  assert.equal(finished.status_code, 200);
  assert.equal(seen[0], "start linear-me");
  assert.match(
    seen.find((line) => line.startsWith("complete")) ?? "",
    /^complete http:\/\/127\.0\.0\.1:3111\/connect\/mcp\/callback\?code=c-1&state=s-1$/u
  );
  assert.match(failure(asked).message, /call its tools through mcp-client/u);
});

/** A vault served by the worker vault, whose pick page answers with `url`. */
const vault = (url: (service: string) => string) =>
  Layer.mergeAll(
    // The vault, and the worker named for the notes service, run.
    servedFunctions({ "vault::pick::offer": "vault" }, [], ["notes"]),
    serve(
      implement(vaultPickOffer, (input) =>
        Effect.succeed({ url: url(input.for) })
      )
    )
  );

test("a key can be picked from the vault on this engine only", async () => {
  const notes: Service = {
    api: { base_url: provider.service.api.base_url },
    auth: { in: "header", name: "x-api-key", type: "api_key" },
    id: "notes",
    name: "Notes",
  };
  const { close, run } = open(makeWorld());
  const query = { service: "notes" };
  const exit = await run(
    Effect.gen(function* pick() {
      yield* services.set(notes.id, notes);
      // Something answers the function, but nothing lists it as served: not offered.
      const unlisted = yield* pickPageLive
        .handler({ ...POSTED, query_params: query })
        .pipe(
          Effect.provide(
            serve(
              implement(vaultPickOffer, () =>
                Effect.succeed({ url: `${PUBLIC_URL}/pick/notes` })
              )
            )
          )
        );
      const offered = yield* pickPageLive
        .handler({ ...POSTED, query_params: query })
        .pipe(
          Effect.provide(vault((service) => `${PUBLIC_URL}/pick/${service}`))
        );
      const away = yield* pickPageLive
        .handler({ ...POSTED, query_params: query })
        .pipe(
          Effect.provide(vault(() => "https://elsewhere.example.com/pick"))
        );
      return { away, offered, unlisted };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  const { away, offered, unlisted } = exit.value;
  assert.equal(unlisted.status_code, 503);
  assert.equal(offered.headers.location, `${PUBLIC_URL}/pick/notes`);
  assert.equal(away.status_code, 502);
});

test("a delivered secret deleted from outside is made again when the person allows it again", async () => {
  const world = makeWorld(ALLOWED);
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* remade() {
      yield* connect(provider, "main", chat);
      yield* confirmDelivery(chat, TARGET, []);
      world.secrets.delete("CHAT_TOKEN");
      // Nothing writes over a secret that is gone...
      yield* deliverAll();
      const afterCheck = world.secrets.has("CHAT_TOKEN");
      // ...until the person allows it again.
      const again = yield* confirmDelivery(chat, TARGET, []);
      return { afterCheck, again };
    }).pipe(Effect.provide(settingsEntries({})))
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(exit.value.afterCheck, false);
  assert.ok(Option.isNone(exit.value.again));
  assert.ok(world.secrets.has("CHAT_TOKEN"));
  assert.ok(
    !JSON.stringify([...world.secrets.keys()]).includes("deliveries."),
    "the fingerprint key is not an account's name"
  );
});

test("nobody but a login the operator named can even see the question", async () => {
  const world = makeWorld(ALLOWED);
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* whoAsks() {
      yield* connect(provider, "main", chat);
      return {
        anyone: yield* ask(undefined, {}),
        someoneElse: yield* ask(undefined, {
          "tailscale-user-login": "someone@example.com",
        }),
      };
    }).pipe(Effect.provide(settingsEntries({})))
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(exit.value.anyone.status_code, 403);
  assert.equal(exit.value.someoneElse.status_code, 403);
  assert.doesNotMatch(
    exit.value.anyone.body,
    /offer=/u,
    "no question is minted"
  );
});

test("a question is answered by the login it was asked of, and they are capped", async () => {
  const world = makeWorld({
    ...ALLOWED,
    allow_logins: [OPERATOR, "her@example.com"],
  });
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* boundAndCapped() {
      yield* connect(provider, "main", chat);
      const asked = yield* ask();
      const byOther = yield* answer(asked.offer, {
        ...FROM_PAGE,
        "tailscale-user-login": "her@example.com",
      });
      // Five more questions for one delivery: three are kept, the oldest go.
      for (let shown = 0; shown < 5; shown += 1) {
        yield* ask();
      }
      const kept = yield* call(stateList, { scope: "connect.delivery-offers" });
      return { byOther, kept: kept.length };
    }).pipe(Effect.provide(settingsEntries({})))
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(exit.value.byOther.status_code, 403);
  assert.equal(exit.value.kept, 3);
});

test("an allow for another suite than the delivery made is refused", async () => {
  const world = makeWorld(ALLOWED);
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* resuite() {
      yield* connect(provider, "main", chat);
      yield* confirmDelivery(chat, TARGET, []);
      const moved = { ...chat, suite: { id: "elsewhere", name: "Elsewhere" } };
      return yield* confirmDelivery(
        moved,
        { ...TARGET, suite: "elsewhere" },
        []
      );
    }).pipe(Effect.provide(settingsEntries({})))
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.ok(Option.isSome(exit.value));
});

test("a name inside a longer setting value is someone else's reference too", async () => {
  const world = makeWorld(ALLOWED);
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* inside() {
      yield* connect(provider, "main", chat);
      return yield* proposed({ secret: "PLANTED", worker: "slack" });
    }).pipe(
      Effect.provide(
        settingsEntries({
          "default-github": {
            hooks: [{ url: "https://example.com/hook?key=secret://PLANTED" }],
          },
        })
      )
    )
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(exit.value.status_code, 400);
  assert.match(exit.value.body, /default-github/u);
});

test("the readers allowed come from the environment the server definition sets, never from settings", () => {
  const read = operatorFromEnv({
    CONNECT_ALLOW_LOGINS: "Him@Example.com, her@example.com",
    CONNECT_DELIVER_TO: '{"slack": ["slack"]}',
  });
  assert.deepEqual(read.allowLogins, ["him@example.com", "her@example.com"]);
  assert.deepEqual(read.deliverTo, { slack: ["slack"] });
  assert.deepEqual(
    operatorFromEnv({ CONNECT_DELIVER_TO: "not json" }).deliverTo,
    {}
  );
  assert.equal(
    "deliver_to" in defaults,
    false,
    "no setting any worker could widen"
  );
});

/** Call as this worker, as the engine names a caller. */
const asCaller =
  (worker: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provideService(effect, CurrentInvocation, {
      caller: { function: undefined, invocation: undefined, worker },
      functionId: "connect::pages::deliver",
      invocationId: "test",
      recognised: Effect.succeed("recognised" as const),
      within: undefined,
    });

/** auth::get_token as a worker asks it, or as a caller the engine names no worker for. */
const tokenFor = (worker: string | undefined, asked = "chat") => {
  const asking = authGetTokenLive.handler({ provider: asked });
  return worker === undefined ? asking : asking.pipe(asCaller(worker));
};

test("a provider that names a service connect knows never answers with another service's token", async () => {
  const { close, run } = open(makeWorld(ALLOWED));
  const exit = await run(
    Effect.gen(function* otherService() {
      yield* connect(provider, "main", chat);
      yield* allow();
      yield* services.set("mail", { ...provider.service, id: "mail" });
      assert.equal(yield* tokenFor("slack", "mail::main"), null);
      // Its own word for what it asks, which connect knows as no service, still finds the one.
      assert.ok((yield* tokenFor("slack", "email::main")) !== null);
      assert.ok((yield* tokenFor("slack", "chat::main")) !== null);
    }).pipe(Effect.provide(settingsEntries({})))
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("auth::get_token hands an account's token only to the worker a person allowed it to, while allowed", async () => {
  const world = makeWorld(ALLOWED);
  const { close, run } = open(world);
  provider.lifetime = 3600;
  const exit = await run(
    Effect.gen(function* tokenSlot() {
      yield* connect(provider, "main", chat);
      const before = yield* tokenFor("slack");
      yield* allow();
      const slack = yield* tokenFor("slack");
      const byAccount = yield* tokenFor("slack", "email::main");
      const elsewhere = yield* tokenFor("slack", "chat::other");
      // The description now proposes another secret: what was allowed no longer matches, before
      // the scheduled check takes the delivery back.
      yield* services.set(
        chat.id,
        proposing({ secret: "CHAT_TOKEN_2", worker: "slack" })
      );
      const changed = yield* tokenFor("slack");
      yield* services.set(chat.id, chat);
      // github may be offered chat's sign-in, but nobody allowed it; an agent's calls come from
      // the harness; a caller the engine names no worker for is nobody.
      const github = yield* tokenFor("github");
      const agent = yield* tokenFor("harness");
      const unnamed = yield* tokenFor(undefined);
      const token = provider.accessToken;
      yield* removeAccountLive
        .handler({ account: "main", service: "chat" })
        .pipe(asCaller("slack"));
      const removed = yield* tokenFor("slack");
      return {
        agent,
        before,
        byAccount,
        changed,
        elsewhere,
        github,
        removed,
        slack,
        token,
        unnamed,
      };
    }).pipe(Effect.provide(settingsEntries({})))
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  const { slack, token } = exit.value;
  assert.equal(exit.value.before, null);
  assert.equal(slack?.type, "oauth");
  assert.equal(slack?.access_token, token);
  assert.ok(Number.isInteger(slack?.expires_at));
  assert.deepEqual(exit.value.byAccount, slack);
  for (const nothing of [
    "changed",
    "elsewhere",
    "github",
    "agent",
    "unnamed",
    "removed",
  ] as const) {
    assert.equal(exit.value[nothing], null, nothing);
  }
});

test("the pages answer only through the http worker: an agent's call with forged headers allows nothing", async () => {
  const world = makeWorld(ALLOWED);
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* direct() {
      yield* connect(provider, "main", chat);
      // A session calling the page as a function, every header its own.
      const asked = yield* ask().pipe(asCaller("harness"));
      // Through the http worker, the same request is the page, with a real question.
      const throughHttp = yield* ask().pipe(asCaller("http"));
      // Answering that real question as a function: refused, and so is a caller with no name.
      const answered = yield* answer(throughHttp.offer).pipe(
        asCaller("harness")
      );
      const nameless = yield* answer(throughHttp.offer).pipe(asCaller(""));
      return { answered, asked, nameless, throughHttp };
    }).pipe(Effect.provide(settingsEntries({})))
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(exit.value.asked.status_code, 403);
  assert.equal(exit.value.asked.offer, "");
  assert.equal(exit.value.answered.status_code, 403);
  assert.equal(exit.value.nameless.status_code, 403);
  assert.equal(exit.value.throughHttp.status_code, 200);
  assert.notEqual(exit.value.throughHttp.offer, "");
  assert.equal(world.secrets.has("CHAT_TOKEN"), false);
});

test("removing an account takes its delivery back at once, and the question shows what the sign-in may do", async () => {
  const world = makeWorld(ALLOWED);
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* removedNow() {
      yield* connect(provider, "main", chat);
      const page = yield* ask();
      yield* answer(page.offer);
      const delivered = world.secrets.has("CHAT_TOKEN");
      yield* removeAccountLive.handler({ account: "main", service: "chat" });
      return { delivered, page };
    }).pipe(Effect.provide(settingsEntries({})))
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(exit.value.delivered, true);
  // Gone without waiting for the scheduled check.
  assert.equal(world.secrets.has("CHAT_TOKEN"), false);
  assert.match(exit.value.page.body, /What it may do there:/u);
});

/**
 * A machine where the http worker answers at its loopback address and at `also`, gives no answer
 * in time at `slowAt`, and something else answers everywhere else.
 */
const machine = (
  also: readonly string[] = [],
  addresses: readonly string[] = [],
  slowAt: readonly string[] = [],
  unreachedAt: readonly string[] = []
): Machine => ({
  addresses: Effect.succeed(addresses),
  answers: (base) => {
    if (slowAt.includes(base)) {
      return Effect.succeed("unknown");
    }
    if (unreachedAt.includes(base)) {
      return Effect.succeed("unreached");
    }
    return Effect.succeed(
      base === "http://127.0.0.1:3111" || also.includes(base)
        ? "connect"
        : "other"
    );
  },
});

/** The real check in place of the harness's stand-in, run against the stand-ins a test serves. */
const probing = (on: Machine = machine()) =>
  Effect.gen(function* realCheck() {
    const context = yield* Effect.context<Effect.Services<typeof probe>>();
    const check = probeOn(on).pipe(Effect.provideContext(context));
    return { check, last: check };
  });

/** iii's web worker, answering a fetch of each address as `fetched` says; records what it was asked. */
const webWorker = (
  seen: (typeof webFetch.input.Type)[],
  fetched: (url: string) => typeof webFetch.output.Type
) =>
  serve(
    implement(webFetch, (input) =>
      Effect.sync(() => {
        seen.push(input);
        return fetched(input.url);
      })
    )
  );

// What stock web answers: its address guard refusing, a page (or a redirect, not followed), and
// failures after the guard let the address through.
const BLOCKED = { error: "blocked_host", ok: false } as const;
const ANSWERED = { ok: true, status: 404 } as const;
const REDIRECTED = { ok: true, status: 302 } as const;
const UNREACHED = { error: "transport_error", ok: false } as const;

/** The delivery page asked and answered, and the list the Accounts page reads, with `engine` serving. */
const deliveryWith = (
  engine: Layer.Layer<never, never, IIIWorker> | undefined,
  on: Machine = machine()
) =>
  Effect.gen(function* askedAndAnswered() {
    const page = yield* ask();
    const allowed = yield* answer(page.offer);
    const listed = yield* listServicesLive.handler({});
    return { allowed, listed, page };
  }).pipe(
    Effect.provideServiceEffect(SelfFetch, probing(on)),
    Effect.provide(
      (engine ?? Layer.empty).pipe(Layer.provideMerge(settingsEntries({})))
    )
  );

test("while iii's web worker can fetch an address the http worker answers at, no person's Allow is believed", async () => {
  const world = makeWorld(ALLOWED);
  const { close, run } = open(world);
  const seen: (typeof webFetch.input.Type)[] = [];
  const served = servedFunctions({ "web::fetch": "web" });
  const web = (fetched: (url: string) => typeof webFetch.output.Type) =>
    Layer.mergeAll(served, webWorker(seen, fetched));
  const exit = await run(
    Effect.gen(function* selfFetching() {
      yield* connect(provider, "main", chat);
      // Stock web as it ships: loopback allowed.
      const reaches = yield* deliveryWith(web(() => ANSWERED));
      const afterReaches = world.secrets.has("CHAT_TOKEN");
      // A redirect, not followed, is an answer too.
      const redirects = yield* deliveryWith(web(() => REDIRECTED));
      // web refusing everything, but the http worker answering at the machine's own address too:
      // anything that reaches the machine goes around the front with a login of its choosing.
      const lan = "http://machine.example.com:3111";
      const exposedLan = yield* deliveryWith(
        web(() => BLOCKED),
        machine([lan], ["machine.example.com"])
      );
      // Past web's guard but no answer: not a refusal.
      const unreached = yield* deliveryWith(web(() => UNREACHED));
      // A fetcher that does not answer, and an engine that does not list its functions.
      const unanswered = yield* deliveryWith(
        Layer.mergeAll(
          served,
          serve(implement(webFetch, () => Effect.die(new Error("no answer"))))
        )
      );
      const unlisted = yield* deliveryWith(undefined);
      // Nothing answering where the operator says the http worker is.
      const misplaced = yield* deliveryWith(
        web(() => BLOCKED),
        {
          addresses: Effect.succeed([]),
          answers: () => Effect.succeed("other"),
        }
      );
      // web refusing it, and the http worker on loopback alone: the person's Allow counts again.
      const refused = yield* deliveryWith(
        web(() => BLOCKED),
        machine([], ["machine.example.com", "idle.example.com"])
      );
      return {
        afterReaches,
        exposedLan,
        misplaced,
        reaches,
        redirects,
        refused,
        unanswered,
        unlisted,
        unreached,
      };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  const { afterReaches, refused, ...off } = exit.value;
  for (const [what, found] of Object.entries(off)) {
    assert.equal(found.page.status_code, 503, what);
    assert.equal(found.allowed.status_code, 503, what);
    assert.ok(found.listed.warning !== undefined, what);
  }
  for (const reached of [off.reaches, off.redirects]) {
    assert.match(reached.page.body, /is off \(self_fetch\)/u);
  }
  assert.match(off.exposedLan.page.body, /is off \(http_exposed\)/u);
  assert.match(off.exposedLan.page.body, /machine\.example\.com:3111/u);
  assert.equal(off.exposedLan.listed.warning?.code, "http_exposed");
  for (const unknown of [
    off.unreached,
    off.unanswered,
    off.unlisted,
    off.misplaced,
  ]) {
    assert.match(unknown.page.body, /self_fetch_unknown/u);
  }
  assert.equal(afterReaches, false);
  assert.ok(seen.every((input) => !input.follow_redirects));
  // web is asked about the http worker's own address, never the machine's others.
  assert.ok(!seen.some((input) => input.url.includes("example.com")));
  assert.equal(refused.page.status_code, 200);
  assert.equal(refused.allowed.status_code, 200);
  assert.equal(refused.listed.warning, undefined);
  assert.ok(world.secrets.has("CHAT_TOKEN"));
});

test("with no web worker, or nobody trusted on a page, nothing is fetched and nothing is off", async () => {
  const seen: (typeof webFetch.input.Type)[] = [];
  const web = webWorker(seen, () => ANSWERED);
  const first = open(makeWorld(ALLOWED));
  const without = await first.run(
    Effect.gen(function* withoutWeb() {
      yield* connect(provider, "main", chat);
      return yield* deliveryWith(servedFunctions({}));
    })
  );
  await first.close();
  const second = open(makeWorld());
  const unlisted = await second.run(
    probeOn(machine()).pipe(
      Effect.provide(
        Layer.mergeAll(web, servedFunctions({ "web::fetch": "web" }))
      )
    )
  );
  await second.close();
  assert.ok(Exit.isSuccess(without));
  assert.equal(without.value.page.status_code, 200);
  assert.equal(without.value.allowed.status_code, 200);
  assert.ok(Exit.isSuccess(unlisted));
  assert.ok(Option.isNone(unlisted.value));
  assert.deepEqual(seen, []);
});

test("a person named with no delivery set up is not believed while web can fetch connect's pages", async () => {
  const seen: (typeof webFetch.input.Type)[] = [];
  const { close, run } = open(makeWorld({ allow_logins: [OPERATOR] }));
  const exit = await run(
    probeOn(machine()).pipe(
      Effect.provide(
        Layer.mergeAll(
          webWorker(seen, () => ANSWERED),
          servedFunctions({ "web::fetch": "web" })
        )
      )
    )
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(Option.getOrUndefined(exit.value)?.code, "self_fetch");
});

test("CONNECT_HTTP_ADDRESS: the default when unset, and nothing believed when it is not an address", () => {
  assert.equal(operatorFromEnv({}).httpAddress, "http://127.0.0.1:3111");
  assert.equal(
    operatorFromEnv({ CONNECT_HTTP_ADDRESS: "http://127.0.0.1:3411/x" })
      .httpAddress,
    "http://127.0.0.1:3411"
  );
  assert.equal(
    operatorFromEnv({ CONNECT_HTTP_ADDRESS: "localhost:3112" }).httpAddress,
    null
  );
});

test("a removal connect refuses keeps the delivery; one it makes takes the delivery back", async () => {
  const world = makeWorld(ALLOWED);
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* removals() {
      // Described before anyone owned it, with an account: its description is kept.
      yield* connect(provider, "main", chat);
      yield* allow();
      const kept = yield* Effect.exit(
        removeServiceLive.handler({ service: "chat" })
      );
      const afterKept = world.secrets.has("CHAT_TOKEN");
      // Its own worker registers it, and the removal goes through.
      yield* registerServiceLive.handler(chat).pipe(asCaller("chat"));
      yield* removeServiceLive.handler({ service: "chat" });
      return { afterKept, kept };
    }).pipe(Effect.provide(settingsEntries({})))
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.ok(Exit.isFailure(exit.value.kept));
  assert.equal(exit.value.afterKept, true);
  assert.equal(world.secrets.has("CHAT_TOKEN"), false);
});

test("the http worker answering anywhere but loopback is reported whether or not deliveries are on", async () => {
  const lan = "http://machine.example.com:3111";
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* exposure() {
      const atLan = yield* probeOn(machine([lan], ["machine.example.com"]));
      const loopbackOnly = yield* probeOn(machine([], ["machine.example.com"]));
      // The operator naming a machine address as the http worker's own.
      const operatorsOwn = yield* probeOn(machine()).pipe(
        Effect.provideService(Operator, {
          ...operatorFromEnv({ CONNECT_HTTP_ADDRESS: lan }),
        })
      );
      return { atLan, loopbackOnly, operatorsOwn };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(Option.getOrUndefined(exit.value.atLan)?.code, "http_exposed");
  assert.ok(Option.isNone(exit.value.loopbackOnly));
  assert.equal(
    Option.getOrUndefined(exit.value.operatorsOwn)?.code,
    "http_exposed"
  );
});

test("a stranger's request starts no check, and requests at once share one", async () => {
  const world = makeWorld(ALLOWED);
  const { close, run } = open(world);
  let checks = 0;
  let asked = 0;
  const release = Effect.runSync(Deferred.make<true>());
  // A machine whose first answer waits until the test lets it go.
  const slow: Machine = {
    addresses: Effect.succeed([]),
    answers: () =>
      Effect.gen(function* slowly() {
        asked += 1;
        yield* Deferred.await(release);
        return "connect" as const;
      }),
  };
  const exit = await run(
    Effect.gen(function* shared() {
      yield* connect(provider, "main", chat);
      // Without a login allowed on the page: answered before any check.
      const counting = {
        check: Effect.sync(() => {
          checks += 1;
          return Option.none<SelfFetchRefusal>();
        }),
        last: Effect.succeed(Option.none<SelfFetchRefusal>()),
      };
      const strangerGet = yield* ask(undefined, {}).pipe(
        Effect.provideService(SelfFetch, counting)
      );
      const strangerPost = yield* answer("x".repeat(32), {
        "sec-fetch-site": "same-origin",
      }).pipe(Effect.provideService(SelfFetch, counting));
      // Five checks at once against the layer itself.
      const self = yield* Layer.build(selfFetchLayerOn(slow)).pipe(
        Effect.map((context) => Context.get(context, SelfFetch))
      );
      const fibers = yield* Effect.forEach([1, 2, 3, 4, 5], () =>
        Effect.forkChild(self.check)
      );
      yield* Effect.yieldNow;
      yield* Deferred.succeed(release, true);
      const answers = yield* Effect.all(
        fibers.map((fiber) => Fiber.join(fiber))
      );
      return { answers, strangerGet, strangerPost };
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(
          settingsEntries({}),
          servedFunctions({ "web::fetch": "web" }),
          webWorker([], () => BLOCKED)
        )
      )
    )
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(exit.value.strangerGet.status_code, 403);
  assert.equal(exit.value.strangerPost.status_code, 403);
  assert.equal(checks, 0);
  assert.equal(exit.value.answers.length, 5);
  // One check, not five: its two requests to the http worker's own address (the exposure round's
  // and the one that confirms CONNECT_HTTP_ADDRESS).
  assert.equal(asked, 2);
});

test("a check that never finishes still answers the requests waiting on it when connect stops", async () => {
  const { close, run } = open(makeWorld(ALLOWED));
  // A machine that never answers: the check runs until connect stops.
  const stuck: Machine = {
    addresses: Effect.succeed([]),
    answers: () => Effect.never,
  };
  const exit = await run(
    Effect.gen(function* stopping() {
      const scope = yield* Scope.make();
      const self = yield* Layer.buildWithScope(
        selfFetchLayerOn(stuck),
        scope
      ).pipe(Effect.map((context) => Context.get(context, SelfFetch)));
      const waiting = [
        yield* Effect.forkChild(self.check),
        yield* Effect.forkChild(self.check),
      ];
      yield* Effect.yieldNow;
      yield* Scope.close(scope, Exit.void);
      // Stopping before the check has even begun answers its requests too.
      const early = yield* Scope.make();
      const before = yield* Layer.buildWithScope(
        selfFetchLayerOn(stuck),
        early
      ).pipe(Effect.map((context) => Context.get(context, SelfFetch)));
      const unstarted = [
        yield* Effect.forkChild(before.check, { startImmediately: true }),
        yield* Effect.forkChild(before.check, { startImmediately: true }),
      ];
      yield* Scope.close(early, Exit.void);
      return yield* Effect.all(
        [...waiting, ...unstarted].map((fiber) => Fiber.join(fiber))
      );
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          servedFunctions({ "web::fetch": "web" }),
          webWorker([], () => BLOCKED)
        )
      )
    )
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(exit.value.length, 4);
  for (const waited of exit.value) {
    assert.equal(Option.getOrUndefined(waited)?.code, "self_fetch_unknown");
  }
});

/** Where a test server listens, as node reports it. */
const Listening = Schema.Struct({ port: Schema.Int });

/** A server on loopback answering every request with `status` and `body`; its root address. */
const answering = async (status: number, body: string) => {
  const server = createServer((_request, response) => {
    response.writeHead(status, { "content-type": "text/plain" }).end(body);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = Schema.decodeUnknownSync(Listening)(server.address());
  return {
    close: () => server.close(),
    root: `http://127.0.0.1:${port}/`,
  };
};

test("only an address that gives back this connect's own marker is the http worker", async () => {
  // A TLS front's answer to plain HTTP, another service's page, and connect's marker.
  const tlsFront = await answering(
    400,
    "Client sent an HTTP request to an HTTPS server."
  );
  const other = await answering(200, "hello");
  const ours = await answering(200, marker);
  // One that takes the connection and never answers.
  const quiet = createServer(() => {
    // Never answers.
  });
  quiet.listen(0, "127.0.0.1");
  await once(quiet, "listening");
  const quietAt = Schema.decodeUnknownSync(Listening)(quiet.address());
  const silent = { root: `http://127.0.0.1:${quietAt.port}/` };
  const found = await Effect.runPromise(
    Effect.all([
      servesConnect(tlsFront.root),
      servesConnect(other.root),
      servesConnect(ours.root),
      servesConnect("http://127.0.0.1:1/"),
      servesConnect(silent.root),
    ])
  );
  for (const server of [tlsFront, other, ours]) {
    server.close();
  }
  quiet.closeAllConnections();
  quiet.close();
  assert.deepEqual(found, ["other", "other", "connect", "other", "unknown"]);
  assert.equal(MARKER_PATH, "/connect/marker");
});

test("the marker answers through the http worker only", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* markerPages() {
      const viaHttp = yield* markerPageLive
        .handler({ headers: {}, query_params: {} })
        .pipe(asCaller("http"));
      const called = yield* markerPageLive
        .handler({ headers: {}, query_params: {} })
        .pipe(asCaller("someone"));
      return { called, viaHttp };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(exit.value.viaHttp.status_code, 200);
  assert.equal(exit.value.viaHttp.body, marker);
  assert.equal(exit.value.called.status_code, 403);
});

test("an address that gives no answer in time is not believed closed, and a front with a path is asked under it", async () => {
  const lan = "http://machine.example.com:3111";
  const front = "https://front.example.com/iii";
  const seen: (typeof webFetch.input.Type)[] = [];
  const { close, run } = open(makeWorld(ALLOWED));
  const exit = await run(
    Effect.gen(function* timingAndPaths() {
      const slow = yield* probeOn(machine([], ["machine.example.com"], [lan]));
      // The front answers connect's marker only under its path, as connect's own links are.
      const throughFront = yield* probeOn(machine([front])).pipe(
        Effect.provideService(PublicUrl, {
          get: Effect.succeed(front),
          tailnet: Effect.succeed(""),
        })
      );
      const frontSlow = yield* probeOn(machine([], [], [front])).pipe(
        Effect.provideService(PublicUrl, {
          get: Effect.succeed(front),
          tailnet: Effect.succeed(""),
        })
      );
      return { frontSlow, slow, throughFront };
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          servedFunctions({ "web::fetch": "web" }),
          webWorker(seen, (url) =>
            url === "https://front.example.com/" ? ANSWERED : BLOCKED
          )
        )
      )
    )
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(
    Option.getOrUndefined(exit.value.slow)?.code,
    "self_fetch_unknown"
  );
  assert.match(
    Option.getOrUndefined(exit.value.slow)?.reason ?? "",
    /machine\.example\.com:3111: no answer in time/u
  );
  // web reaches the front: asked about only because the marker came back under its path.
  assert.equal(
    Option.getOrUndefined(exit.value.throughFront)?.code,
    "self_fetch"
  );
  assert.ok(seen.some((input) => input.url === "https://front.example.com/"));
  assert.equal(
    Option.getOrUndefined(exit.value.frontSlow)?.code,
    "self_fetch_unknown"
  );
  assert.equal(
    markerUrl(front),
    "https://front.example.com/iii/connect/marker"
  );
  assert.equal(
    markerUrl("http://127.0.0.1:3111"),
    "http://127.0.0.1:3111/connect/marker"
  );
});

test("an address that takes no connection is nothing there, unless loopback takes none either", async () => {
  const lan = "http://machine.example.com:3111";
  const own = "http://127.0.0.1:3111";
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* unreached() {
      // A link-local address connect cannot reach itself, while loopback answers: nothing there.
      const quiet = yield* probeOn(
        machine([], ["machine.example.com"], [], [lan])
      );
      // Loopback takes no connection in time either: the listener may be too busy for any.
      const busy = yield* probeOn(
        machine([], ["machine.example.com"], [], [lan, own])
      );
      return { busy, quiet };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.ok(Option.isNone(exit.value.quiet));
  assert.equal(
    Option.getOrUndefined(exit.value.busy)?.code,
    "self_fetch_unknown"
  );
});
