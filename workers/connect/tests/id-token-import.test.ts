import assert from "node:assert/strict";

import { Effect } from "effect";
import { test } from "vitest";

import { accountsOf, services } from "../src/accounts.ts";
import { recover } from "../src/check.ts";
import { checkImportLive } from "../src/import-check.ts";
import { importLive } from "../src/importer.ts";
import { operatorClients } from "../src/oauth-clients.ts";
import { tokenName } from "../src/token-store.ts";
import { makeWorld } from "./harness.ts";
import { clientId, service } from "./id-token-provider.ts";

test("an ID token account requires sign-in before an import can touch the export", async () => {
  const world = makeWorld();
  const name = "IMPORT_TASKS_MAIN";
  world.secrets.set(name, "exported-refresh-token");
  const input = {
    client_id: clientId,
    refresh_token: `secret://${name}`,
    service: service.id,
  };
  const result = await Effect.runPromise(
    Effect.gen(function* attempt() {
      yield* services.set(service.id, service);
      yield* operatorClients.set(service.id, { client_id: clientId });
      const dry = yield* checkImportLive.handler(input);
      const failure = yield* importLive.handler(input).pipe(Effect.flip);
      return { dry, failure };
    }).pipe(Effect.provide(world.layer))
  );
  const { dry, failure } = result;
  assert.equal(dry.ready, false);
  assert.equal(failure._tag, "SignInFailed");
  assert.equal(failure.said?.id, "importer.id-token");
  assert.match(failure.reason, /import cannot confirm.*Sign in directly/u);
  assert.deepEqual(dry.checks, [
    { check: "service", detail: failure.reason, ok: false },
  ]);
  assert.equal(world.reads, 0);
  assert.equal(world.writes, 0);
  assert.equal(world.secrets.get(name), "exported-refresh-token");
});

test("recovery leaves an ID token grant for the person to sign in again", async () => {
  const world = makeWorld();
  const name = tokenName(service.id, "main");
  world.secrets.set(
    name,
    JSON.stringify({
      access_token: "example-access",
      client_id: clientId,
      expires_at: 1,
      refresh_token: "example-refresh",
      scopes: service.auth.scopes,
    })
  );
  const records = await Effect.runPromise(
    Effect.gen(function* trial() {
      yield* services.set(service.id, service);
      yield* recover(name, Effect.void);
      return yield* accountsOf(service.id);
    }).pipe(Effect.provide(world.layer))
  );
  assert.deepEqual(records, []);
  assert.equal(world.reads, 0);
  assert.equal(world.writes, 0);
});
