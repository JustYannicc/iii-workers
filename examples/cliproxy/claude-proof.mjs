import "iii-effect/private";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { text } from "node:stream/consumers";

import { Effect, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { select } from "pool-routing";

import { proxyClient } from "../src/proxy/client.ts";
import { fallbackProof } from "../src/routing/claude-fallback.ts";
import { socketDoor } from "../src/team/managed.ts";
import { proxyDatabase } from "./proxy-audit-live.ts";
import { responseOf } from "./relay-fixtures.ts";
import { accessKey, owner } from "./team-managed-owner.ts";
import { configFor, directory, vaultFixture } from "./team-vault-fixture.ts";

const root = process.argv[2];
const key = readFileSync(root + "/key", "utf8");
const marker = randomBytes(32).toString("hex");
const sonnet = "claude-sonnet-4-6";
const opus = "claude-opus-4-6";
const send = (socketPath, model, stream = false) =>
  Effect.promise(async (signal) => {
    const req = request({
      socketPath,
      method: "POST",
      path: "/v1/messages",
      signal,
      headers: {
        authorization: "Bearer " + accessKey(),
        "content-type": "application/json",
        "x-pool-claude-fallback": [marker, marker],
      },
    });
    const pending = responseOf(req);
    req.end(
      JSON.stringify({
        model,
        messages: [{ role: "user", content: "hello" }],
        max_tokens: 16,
        stream,
        prompt_cache_key: "session",
      })
    );
    const res = await pending;
    return {
      status: res.statusCode,
      headers: res.rawHeaders,
      body: await text(res),
    };
  });

const proof = Effect.gen(function* () {
  const dir = yield* directory;
  const sql = yield* SqlClient.SqlClient;
  assert.deepEqual(
    yield* sql`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`,
    []
  );
  const config = {
    ...configFor(dir),
    ttlMs: 30000,
    renewMs: 5000,
    pauseMs: 10000,
    proxySocket: root + "/proxy",
    credentials: Redacted.make(key),
    slots: [
      { account: "one", provider: "claude", service: false, inactive: false },
    ],
  };
  const proxy = proxyClient(config.proxySocket, key, config.slots);
  const rows = yield* Effect.promise(
    async () => await proxy.inventory(AbortSignal.timeout(5000))
  );
  const r = rows.find((row) => row.model === sonnet);
  assert.ok(r?.healthy && r.windows.length === 6);
  const fingerprint = Redacted.value(fallbackProof(r));
  const clean = (value) => {
    const data = JSON.stringify(value, (_, field) =>
      typeof field === "bigint" ? field.toString() : field
    ).toLowerCase();
    for (const part of [marker, fingerprint, "x-pool-claude-fallback"])
      assert.ok(!data.includes(part));
  };
  const active = yield* owner(config, yield* vaultFixture, 1);
  const socket = dir + "/models";
  const failed = yield* socketDoor(socket, async () => true).open(active.door);
  const call = (model, stream) =>
    Effect.raceFirst(send(socket, model, stream), failed);
  for (let i = 0; i < 10; i++) {
    assert.equal(
      select({
        routes: [r],
        now: Date.now(),
        maxAgeMs: 60000,
        estimate: { basis_points: 1 },
        snapshot: { streams: [], charges: [] },
      }),
      undefined
    );
    const result = yield* call(i % 2 ? "alias" : sonnet, i === 9);
    clean(result);
    assert.equal(result.status, 200);
    assert.ok(result.body.includes(i === 9 ? "message_stop" : "hello"));
    const blocked = yield* call(opus, false);
    clean(blocked);
    assert.equal(blocked.status, 429);
  }
  const state = yield* sql`SELECT body FROM gateway_route_state`;
  clean(state);
  const { active: holds, pins, settled } = JSON.parse(state[0].body);
  assert.deepEqual(holds, []);
  assert.deepEqual(pins, []);
  assert.deepEqual(settled.map((w) => w.bucket).sort(), [
    "one-five_hour",
    "one-seven_day",
    "one-seven_day_cowork",
    "one-seven_day_oauth_apps",
    "one-seven_day_sonnet",
  ]);
  assert.ok(settled.every((w) => w.amount === 10));
  yield* active.scheduler.adjust(1000);
  yield* sql`SELECT delivery FROM gateway_outbox`.pipe(
    Effect.repeat({ while: (rows) => rows.length > 0 })
  );
  const attempts = yield* sql`SELECT * FROM ledger_attempts`;
  clean(attempts);
  assert.equal(attempts.filter((a) => a.turn.status === "ok").length, 10);
  console.log(
    "ordinary selector 0/10, managed Sonnet 10/10 including alias and stream, Opus 0/10, five exact debits, no pins, ten successful Ledger deliveries"
  );
  writeFileSync(root + "/hidden", "1");
  const hidden = yield* call(sonnet, false);
  clean(hidden);
  assert.equal(hidden.status, 429);
  console.log("separate unobserved provider change returned 429");
});
await Effect.runPromise(
  proof.pipe(
    Effect.scoped,
    Effect.provide(proxyDatabase),
    Effect.timeout(30000)
  )
);
