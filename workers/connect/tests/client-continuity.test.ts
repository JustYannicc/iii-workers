import assert from "node:assert/strict";

import { Effect, Exit, Fiber } from "effect";
import { CallFailed } from "iii-effect";
import { stateGet, stateSwap } from "iii-effect/state";
import { onTestFinished, test } from "vitest";

import { findAccount, services } from "../src/accounts.ts";
import type { OAuthService } from "../src/contracts.ts";
import { requestLive } from "../src/functions.ts";
import {
  addClientLive,
  keepClientSecretLive,
  removeClientLive,
  setClientLive,
  updateClientLive,
} from "../src/oauth-client-functions.ts";
import { listClientsLive } from "../src/oauth-client-list.ts";
import { operatorClients, withClientBindings } from "../src/oauth-clients.ts";
import { SignIns } from "../src/sign-in.ts";
import { inScope, makeWorld, open } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
const { port } = new URL(provider.service.api.base_url);
const address = "http://localhost:{site}";
const desk: OAuthService = {
  ...provider.service,
  id: "desk",
  name: "Desk",
  auth: { ...provider.service.auth, client: { type: "operator" } },
};
const sites: OAuthService = {
  ...desk,
  api: { base_url: address },
  auth: { ...desk.auth, issuer: address },
  site: { example: port, kind: "label", name: "Port" },
};

test("an account from before refs and sign-in addresses keeps its site's client when IDs repeat", async () => {
  const world = makeWorld();
  const { run, close } = open(world);
  onTestFinished(close);
  const exit = await run(
    Effect.gen(function* oldAccount() {
      yield* services.set(desk.id, sites);
      yield* operatorClients.set(desk.id, {
        client_id: "shared",
        signs_in_at: `http://localhost:${port}`,
      });
      const signIns = yield* SignIns;
      const first = yield* signIns.begin(sites, "main", [], port);
      yield* signIns.finish(provider.consent(first));
      world.changeAccount(
        desk.id,
        "main",
        ({ client_ref: _ref, signed_in_at: _at, ...old }) => old
      );
      yield* addClientLive.handler({
        client_id: "shared",
        name: "Other",
        make_default: true,
        site: "1234",
        suite: desk.id,
      });
      const { clients } = yield* listClientsLive.handler({});
      const home = clients.find((client) => client.site === port);
      assert.ok(home?.client_ref !== undefined);
      assert.deepEqual(home.accounts_bound, ["main"]);
      assert.deepEqual(
        clients.find((client) => client.site === "1234")?.accounts_bound,
        []
      );
      const target = { client_ref: home.client_ref, suite: desk.id };
      assert.ok(
        Exit.isFailure(yield* Effect.exit(removeClientLive.handler(target)))
      );
      assert.ok(
        Exit.isFailure(
          yield* Effect.exit(
            updateClientLive.handler({ ...target, client_id: "new" })
          )
        )
      );
      const reconnect = yield* signIns.begin(sites, "main");
      assert.equal(new URL(reconnect).port, port);
      provider.expireAccessToken();
      yield* requestLive.handler({
        account: "main",
        service: desk.id,
        method: "GET",
        path: "/api/items",
      });
      const renewed = yield* findAccount(desk.id, "main");
      assert.equal(renewed.client_ref, home.client_ref);
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test.each(["set", "keep-secret"])(
  "a pending sign-in keeps its app when %s selects another default",
  async (method) => {
    const { run, close } = open(makeWorld());
    onTestFinished(close);
    const exit = await run(
      Effect.gen(function* pending() {
        yield* services.set(desk.id, desk);
        const first = yield* addClientLive.handler({
          suite: desk.id,
          client_id: "first",
          name: "First",
        });
        const signIns = yield* SignIns;
        const url = yield* signIns.begin(desk, "main");
        const input = { client_id: "other", service: desk.id };
        const chosen = yield* method === "set"
          ? setClientLive.handler(input)
          : keepClientSecretLive.handler({ ...input, secret: "example" });
        assert.notEqual(chosen.client_ref, first.client_ref);
        const { record } = yield* signIns.finish(provider.consent(url));
        assert.equal(record.client_ref, first.client_ref);
        const next = yield* signIns.begin(desk, "new");
        assert.equal(new URL(next).searchParams.get("client_id"), "other");
      })
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
  }
);

test("a shared issuer needs one client even when the API uses each account's site", async () => {
  const { run, close } = open(makeWorld());
  onTestFinished(close);
  const exit = await run(
    Effect.gen(function* shared() {
      yield* services.set(desk.id, { ...sites, auth: desk.auth });
      yield* addClientLive.handler({
        suite: desk.id,
        client_id: "shared",
        name: "Shared",
        site: port,
      });
      return yield* listClientsLive.handler({});
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.clients.length, 1);
  const [row] = exit.value.clients;
  assert.ok(row);
  assert.equal(row.state, "set");
  assert.equal(row.default, true);
  assert.equal(row.site, undefined);
  assert.equal(row.registered_redirect_uri, row.redirect_uri);
});

test("add and update answer with the committed row when a subsequent read times out", async () => {
  const written = { yes: false };
  const world = makeWorld({}, ({ functionId, payload }, proceed) =>
    Effect.gen(function* timeout() {
      if (!inScope("connect.oauth-clients")(payload)) {
        return yield* proceed;
      }
      if (written.yes && functionId === stateGet.id) {
        return yield* Effect.fail(
          new CallFailed({ functionId, code: "TIMEOUT", message: "timed out" })
        );
      }
      const answer = yield* proceed;
      if (functionId === stateSwap.id) {
        written.yes = true;
      }
      return answer;
    })
  );
  const { run, close } = open(world);
  onTestFinished(close);
  const exit = await run(
    Effect.gen(function* saves() {
      yield* services.set(desk.id, desk);
      const first = yield* addClientLive.handler({
        suite: desk.id,
        client_id: "first",
        name: "First",
      });
      written.yes = false;
      const next = yield* updateClientLive.handler({
        suite: desk.id,
        client_ref: first.client_ref,
        name: "Updated",
      });
      written.yes = false;
      const { clients } = yield* listClientsLive.handler({});
      assert.equal(first.name, "First");
      assert.equal(next.name, "Updated");
      assert.deepEqual(clients, [next]);
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test.each(["named", "legacy"])(
  "an account with a %s client can sign in again after its token endpoint moves",
  async (kind) => {
    const world = makeWorld();
    const { run, close } = open(world);
    onTestFinished(close);
    const { issuer } = desk.auth;
    const moved: OAuthService = {
      ...desk,
      auth: {
        ...desk.auth,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer.replace("127.0.0.1", "localhost")}/token`,
      },
    };
    const exit = await run(
      Effect.gen(function* reconnect() {
        yield* services.set(desk.id, desk);
        const original = yield* setClientLive.handler({
          service: desk.id,
          client_id: "original",
        });
        const signIns = yield* SignIns;
        const initial = yield* signIns.begin(desk, "main");
        yield* signIns.finish(provider.consent(initial));
        if (kind === "legacy") {
          world.changeAccount(
            desk.id,
            "main",
            ({ client_ref: _ref, ...old }) => old
          );
        }
        yield* services.set(desk.id, moved);
        const next = yield* setClientLive.handler({
          service: desk.id,
          client_id: "replacement",
        });
        const stale = yield* Effect.exit(
          signIns.begin(
            moved,
            "main",
            [],
            undefined,
            true,
            true,
            undefined,
            original.client_ref
          )
        );
        assert.ok(Exit.isFailure(stale));
        const before = yield* findAccount(desk.id, "main");
        assert.equal(before.client_id, "original");
        const link = yield* signIns.begin(
          moved,
          "main",
          [],
          undefined,
          true,
          true
        );
        assert.equal(
          new URL(link).searchParams.get("client_id"),
          "replacement"
        );
        yield* signIns.finish(provider.consent(link));
        const saved = yield* findAccount(desk.id, "main");
        assert.equal(saved.client_ref, next.client_ref);
        assert.equal(saved.client_id, "replacement");
        const { clients } = yield* listClientsLive.handler({});
        assert.deepEqual(
          clients.find((row) => row.client_ref === original.client_ref)
            ?.accounts_bound,
          []
        );
        assert.deepEqual(
          clients.find((row) => row.client_ref === next.client_ref)
            ?.accounts_bound,
          ["main"]
        );
      })
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
  }
);

test("a rename reports the bindings checked at commit when an account disappears while waiting", async () => {
  const world = makeWorld();
  const { run, close } = open(world);
  onTestFinished(close);
  const exit = await run(
    Effect.gen(function* rename() {
      yield* services.set(desk.id, desk);
      const first = yield* setClientLive.handler({
        service: desk.id,
        client_id: "original",
      });
      const signIns = yield* SignIns;
      const initial = yield* signIns.begin(desk, "main");
      yield* signIns.finish(provider.consent(initial));
      const pending = yield* withClientBindings(
        Effect.gen(function* holdCommit() {
          const changing = yield* Effect.forkChild(
            updateClientLive.handler({
              suite: desk.id,
              client_ref: first.client_ref,
              name: "Renamed",
            }),
            { startImmediately: true }
          );
          world.changeAccount(desk.id, "main", () => {});
          return changing;
        })
      );
      const saved = yield* Fiber.join(pending);
      const { clients } = yield* listClientsLive.handler({});
      assert.equal(saved.name, "Renamed");
      assert.deepEqual(saved.accounts_bound, []);
      assert.deepEqual(clients, [saved]);
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});
