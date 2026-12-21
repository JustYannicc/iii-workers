import assert from "node:assert/strict";

import { Effect } from "effect";
import { test } from "vitest";

import { accountsOf, services } from "../src/accounts.ts";
import { addClientLive, setClientLive } from "../src/oauth-client-functions.ts";
import { listClientsLive } from "../src/oauth-client-list.ts";
import { TokenFetch } from "../src/oauth.ts";
import { listServicesLive } from "../src/services.ts";
import { SignIns } from "../src/sign-in.ts";
import { signInsOf } from "../ui/src/suites.ts";
import { makeWorld } from "./harness.ts";
import { service } from "./withings-provider.ts";

const app = { client_id: "app-id", name: "Personal", suite: service.id };
const add = addClientLive.handler({
  ...app,
  secret: { pasted: "synthetic-app-secret" },
});

test("the shared setup shows the callback and requires the secret before offering sign-in", async () => {
  const world = makeWorld();
  await Effect.runPromise(
    Effect.gen(function* setup() {
      yield* services.set(service.id, service);
      const listed = yield* listServicesLive.handler({});
      const initial = yield* listClientsLive.handler({});
      const [row] = signInsOf(listed.services, [], initial.clients);
      assert.ok(row?.needsApp);
      assert.equal(row.needsApp.redirect, initial.clients[0]?.redirect_uri);
      assert.match(row.needsApp.redirect, /\/connect\/callback$/u);
      assert.deepEqual(row.needsApp.from, service.connecting?.app_from);
      const missing = yield* addClientLive.handler(app).pipe(Effect.flip);
      assert.match(missing.message, /requires a client secret/u);
      const unset = yield* setClientLive
        .handler({ service: service.id, client_id: app.client_id })
        .pipe(Effect.flip);
      assert.match(unset.message, /requires a client secret/u);
      assert.equal(world.writes, 0);
      const saved = yield* add;
      assert.equal(saved.secret_set, true);
      const [ready] = signInsOf(listed.services, [], [saved]);
      assert.ok(ready?.givenApp);
      assert.equal(ready.needsApp, undefined);
      assert.equal(ready.importHere, undefined);
      assert.equal(ready.canName, true);
    }).pipe(Effect.provide(world.layer))
  );
});

test("one Withings profile cannot be connected twice or replace a different profile", async () => {
  const world = makeWorld();
  const users = [123, 123, 456, 456];
  const send = async (url: string, options: RequestInit) => {
    const form = new URLSearchParams(await new Request(url, options).text());
    assert.equal(form.get("client_id"), app.client_id);
    assert.equal(form.get("grant_type"), "authorization_code");
    return Response.json({
      status: 0,
      body: {
        userid: users.shift(),
        access_token: "synthetic-access",
        refresh_token: "synthetic-refresh",
        expires_in: 10_800,
        scope: service.auth.scopes.join(","),
        token_type: "Bearer",
      },
    });
  };
  await Effect.runPromise(
    Effect.gen(function* binding() {
      yield* services.set(service.id, service);
      const client = yield* add;
      const signIns = yield* SignIns;
      const finish = Effect.fnUntraced(function* finish(account: string) {
        const url = yield* signIns.begin(service, account);
        const state = new URL(url).searchParams.get("state");
        assert.ok(state !== null);
        return yield* signIns.finish({ code: "example-code", state });
      });
      yield* finish("work");
      const duplicate = yield* finish("home").pipe(Effect.flip);
      assert.equal(duplicate.kind, "already_connected");
      const wrong = yield* finish("work").pipe(Effect.flip);
      assert.equal(wrong.kind, "wrong_person");
      yield* finish("home");
      const records = yield* accountsOf();
      assert.deepEqual(
        new Map(records.map((r) => [r.account, r.identity.id])),
        new Map([
          ["work", "123"],
          ["home", "456"],
        ])
      );
      assert.ok(records.every((r) => r.client_ref === client.client_ref));
    }).pipe(
      Effect.provide(world.layer),
      Effect.provideService(TokenFetch, send)
    )
  );
});
