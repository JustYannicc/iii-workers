import assert from "node:assert/strict";

import { Effect, Exit } from "effect";
import { memoryState } from "iii-effect";
import { test } from "vitest";

import { findAccount, PublicUrl, services } from "../src/accounts.ts";
import { sendAs } from "../src/api.ts";
import {
  addClientLive,
  setClientLive,
  updateClientLive,
} from "../src/oauth-client-functions.ts";
import { listClientsLive } from "../src/oauth-client-list.ts";
import { operatorClients } from "../src/oauth-clients.ts";
import { SignIns } from "../src/sign-in.ts";
import { connect, makeWorld, open, PUBLIC_URL } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
const { service } = provider;
const MOVED = "https://new.example.com:8443";
const HERE = `${PUBLIC_URL}/connect/callback`;
const THERE = `${MOVED}/connect/callback`;

const moved = Effect.provideService(PublicUrl, {
  get: Effect.succeed(MOVED),
  tailnet: Effect.succeed(""),
});

test("an app records only the active callback, and a move leaves the record alone", async () => {
  const { close, run } = open(
    makeWorld({ next_public_url: " https://later.example.com/ " })
  );
  const exit = await run(
    Effect.gen(function* move() {
      yield* services.set(service.id, service);
      const set = yield* setClientLive.handler({
        client_id: "given",
        service: service.id,
      });
      const after = yield* listClientsLive.handler({}).pipe(moved);
      return { after, set };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { after, set } = exit.value;
  assert.equal(set.redirect_uri, HERE);
  assert.equal(set.registered_redirect_uri, HERE);
  assert.ok(!("redirect_changed" in set));
  assert.deepEqual(after.clients, [
    {
      ...set,
      redirect_uri: THERE,
      redirect_changed: true,
      next_redirect_uri: "https://later.example.com/connect/callback",
    },
  ]);
});

test("a legacy app without a recorded callback does not show a move warning", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* legacyApp() {
      yield* services.set(service.id, service);
      yield* operatorClients.set(service.id, { client_id: "older" });
      return yield* listClientsLive.handler({}).pipe(moved);
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  const [older] = exit.value.clients;
  assert.ok(older);
  assert.equal(older.redirect_uri, THERE);
  assert.equal(older.state, "set");
  assert.ok(!("registered_redirect_uri" in older));
  assert.ok(!("redirect_changed" in older));
});

const withUser = new URL(MOVED);
withUser.username = "name";

test.each([
  "",
  "http://new.example.com",
  `${MOVED}/path`,
  `${MOVED}?`,
  `${MOVED}#`,
  withUser.href,
])(
  "a missing or invalid planned address gives no next callback (%s)",
  async (next) => {
    const { close, run } = open(
      makeWorld({
        next_public_url: next,
        tailnet_url: "https://hub.example.com",
      })
    );
    const exit = await run(
      Effect.gen(function* list() {
        yield* services.set(service.id, service);
        return yield* listClientsLive.handler({});
      })
    );
    await close();
    assert.ok(Exit.isSuccess(exit), String(exit));
    const [client] = exit.value.clients;
    assert.ok(client);
    assert.equal(client.redirect_uri, HERE);
    assert.ok(!("next_redirect_uri" in client));
  }
);

test("dynamic registration follows the actual move once and ignores a planned address", async () => {
  const { close, run } = open(makeWorld({ next_public_url: MOVED }));
  const start = provider.registeredRedirects.length;
  const exit = await run(
    Effect.gen(function* move() {
      const signIns = yield* SignIns;
      const begin = signIns.begin(service, "main");
      return [yield* begin, yield* begin.pipe(moved), yield* begin.pipe(moved)];
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(provider.registeredRedirects.slice(start), [
    [HERE],
    [THERE],
  ]);
  const urls = exit.value.map((url) => new URL(url).searchParams);
  assert.deepEqual(
    urls.map((params) => params.get("redirect_uri")),
    [HERE, THERE, THERE]
  );
  const [first, second, third] = urls.map((params) => params.get("client_id"));
  assert.notEqual(first, second);
  assert.equal(second, third);
});

test("a new name registers a new app at the next sign-in, and a connected account renews with its own", async () => {
  const state = memoryState();
  const before = makeWorld({ app_name: "Signalbox" }, undefined, state);
  const named = provider.registeredNames.length;
  const old = open(before);
  provider.lifetime = 1;
  const made = await old.run(connect(provider, "main"));
  provider.lifetime = 3600;
  await old.close();
  assert.ok(Exit.isSuccess(made), String(made));
  const [first] = provider.clientIds.slice(-1);

  // Connect starts again on the same records, under its new default name.
  const after = makeWorld({}, undefined, state);
  for (const [name, value] of before.secrets) {
    after.secrets.set(name, value);
  }
  const { close, run } = open(after);
  const exit = await run(
    Effect.gen(function* renamed() {
      const record = yield* findAccount("tasks", "main");
      const answer = yield* sendAs(service, record, {
        method: "GET",
        path: "/api/me",
      });
      const renewedAs = provider.clientIds.at(-1);
      const signIns = yield* SignIns;
      const urls = [
        yield* signIns.begin(service, "second"),
        yield* signIns.begin(service, "third"),
      ];
      return { renewedAs, status: answer.status, urls };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.status, 200);
  assert.equal(exit.value.renewedAs, first);
  assert.deepEqual(provider.registeredNames.slice(named), ["Signalbox", "iii"]);
  const [second, third] = exit.value.urls.map((url) =>
    new URL(url).searchParams.get("client_id")
  );
  assert.notEqual(second, first);
  assert.equal(second, third);
});

test("a new token endpoint does not inherit the previous app's callback or move warning", async () => {
  const { close, run } = open(makeWorld({ next_public_url: MOVED }));
  const exit = await run(
    Effect.gen(function* replaceEndpoint() {
      yield* services.set(service.id, service);
      yield* setClientLive.handler({
        client_id: "old-app",
        service: service.id,
      });
      yield* services.set(service.id, {
        ...service,
        auth: {
          ...service.auth,
          client: { type: "operator" },
          token_endpoint: `${service.auth.issuer}/other-token`,
        },
      });
      return yield* listClientsLive.handler({}).pipe(moved);
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  const [row] = exit.value.clients;
  assert.ok(row);
  assert.equal(row.state, "needed");
  assert.equal(row.redirect_uri, THERE);
  assert.ok(!("client_id" in row));
  assert.ok(!("registered_redirect_uri" in row));
  assert.ok(!("redirect_changed" in row));
  const previous = exit.value.clients.find(
    (client) => client.client_id === "old-app"
  );
  assert.ok(previous?.client_ref !== undefined);
  assert.equal(previous.default, false);
  assert.ok(!("registered_redirect_uri" in previous));
  assert.ok(!("redirect_changed" in previous));
});

test("each named client keeps its own setup address across a rename and a change of default", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* twoApps() {
      yield* services.set(service.id, service);
      yield* operatorClients.set(service.id, {
        client_id: "original",
        registered_redirect_uri: HERE,
      });
      const second = yield* addClientLive
        .handler({
          suite: service.id,
          client_id: "second",
          name: "Second",
          make_default: true,
        })
        .pipe(moved);
      yield* updateClientLive.handler({
        suite: service.id,
        client_ref: second.client_ref,
        name: "Renamed",
      });
      return yield* listClientsLive.handler({}).pipe(moved);
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(
    exit.value.clients.map((row) => [
      row.name,
      row.default,
      row.redirect_uri,
      row.registered_redirect_uri,
      row.redirect_changed,
    ]),
    [
      ["Renamed", true, THERE, THERE, undefined],
      ["Default", false, THERE, HERE, true],
    ]
  );
});
