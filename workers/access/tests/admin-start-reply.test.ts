import assert from "node:assert/strict";

import { Effect, Predicate } from "effect";
import { acquire, createLeaseTable } from "iii-effect-adapters/generation";
import { privateSql } from "iii-effect-adapters/private-sql";
import { test } from "vitest";

import { boundAccessClient } from "../src/client.ts";
import { privateReplyLimit, secret } from "../src/keys.ts";
import { listeners } from "../src/server.ts";
import { postgres } from "./postgres.ts";

test("an oversized administrator link is withheld after sign-in starts", async () => {
  const policy = {
    issuer: "https://example.org",
    authorizationEndpoint: "https://example.org/authorize",
    clientId: "x".repeat(privateReplyLimit),
    deviceEndpoint: "https://example.org/device",
    tokenEndpoint: "https://example.org/token",
    jwksUri: "https://example.org/keys",
    verificationOrigin: "https://example.org",
    acr: "test",
    teams: [{ group: "staff", team: "blue" }],
    admins: ["staff"],
    toolsOnly: [],
    entitlements: [],
    maxConcurrent: 1,
    staticPerMinute: 10,
  };
  const response = await Effect.runPromise(
    Effect.gen(function* start() {
      yield* createLeaseTable;
      const token = yield* acquire("example", secret(), 60_000);
      const { api } = yield* listeners(
        token,
        { policy, databaseUrl: "unused", scimDigest: "0".repeat(64) },
        0,
        0
      );
      const address = api.address();
      assert.ok(address !== null && !Predicate.isString(address));
      const client = boundAccessClient(address.port, token);
      const body = Buffer.from(
        JSON.stringify({
          redirectUri: "http://127.0.0.1:53682/callback",
          codeChallenge: secret(),
        })
      );
      return yield* Effect.promise(
        async (signal) =>
          await client.exchange(
            "/access/v1/admin/start",
            body,
            undefined,
            signal
          )
      );
    }).pipe(Effect.scoped, Effect.provide(postgres), privateSql)
  );
  assert.equal(response.status, 500);
  assert.equal(await response.text(), '{"error":"outcome_unknown"}');
});
