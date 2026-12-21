// Use a scratch engine configured with the disposable worker backend named
// by POOL_SECRETS_BACKEND and an empty disposable loopback PostgreSQL
// database with PROXY_TEST_PORT and PROXY_TEST_PASSWORD:
// pnpm exec node --env-file=.env workers/gateway/tests/proxy-live.ts
import "iii-effect/private";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";

import { Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { call, defineFunction, layer } from "iii-effect";

import { exitUnlessScratch } from "../../../scripts/scratch-engine.ts";
import { serveVault } from "../src/proxy/vault.ts";
import { proveAccountAudit, proxyDatabase } from "./proxy-audit-live.ts";
import { proveDrift } from "./proxy-drift.ts";

assert.notEqual(process.env.III_ALLOW_SHARED_ENGINE, "1");
exitUnlessScratch();
const dir = mkdtempSync("/tmp/vault-");
const socket = `${dir}/bridge`;
const account = `proof-${randomBytes(8).toString("hex")}`;
const key = randomBytes(32).toString("hex");
const serviceName = `pool-key.${account}`;
// Run on an isolated scratch engine without a pools worker. The name
// must match the exclusive grant the vault accepts.
const worker = "pools";
const expectedBackend = process.env.POOL_SECRETS_BACKEND;
assert.ok(expectedBackend !== undefined && expectedBackend !== "");
const name = `pool.${account}`;
const set = defineFunction({
  id: "secrets::set",
  description: "Store a disposable envelope.",
  input: Schema.Struct({
    name: Schema.String,
    consumers: Schema.Array(Schema.String),
    value: Schema.String,
  }),
  output: Schema.Struct({ consumers: Schema.Array(Schema.String) }),
});
const remove = defineFunction({
  id: "secrets::delete",
  description: "Remove the disposable record.",
  input: Schema.Struct({ name: Schema.String }),
  output: Schema.Struct({ deleted: Schema.Boolean }),
});
const ask = async (
  expected = "",
  value = "",
  token = key,
  operation = expected === "" ? "" : "account.enroll",
  ticket?: string
) => {
  const result = Promise.withResolvers<string>();
  const req = request(
    {
      socketPath: socket,
      path: "/vault",
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
    },
    (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => {
        chunks.push(chunk);
      });
      res.on("end", () => {
        result.resolve(
          res.statusCode === 200 ? Buffer.concat(chunks).toString() : "denied"
        );
      });
      res.on("error", result.reject);
    }
  );
  if (operation !== "") {
    req.setHeader("X-Pool-Operation", operation);
  }
  if (ticket !== undefined) {
    req.setHeader("X-Pool-Probe", ticket);
  }
  req.on("error", result.reject);
  req.end(JSON.stringify({ account, expected, value }));
  return await result.promise;
};
const program = Effect.gen(function* checkBridge() {
  const audit = yield* proveAccountAudit;
  yield* proveDrift(audit, `${dir}/drift`);
  const sql = yield* SqlClient.SqlClient;
  let current = true;
  const vault = yield* serveVault({
    ttlMs: 60_000,
    consumer: worker,
    stopping: () => false,
    run: (operation) => operation,
    expectedBackend,
    readiness: async (_signal, ticket) =>
      (await ask("", "", key, "", ticket)) === "empty" &&
      (await ask("", "", key, "", ticket)) === "denied",
    audit,
    accounts: [account],
    serviceAccounts: [account],
    key,
    socket,
    check: Effect.suspend(() => (current ? Effect.void : Effect.fail("lost"))),
    holds: () =>
      Effect.suspend(() => (current ? Effect.void : Effect.fail("lost"))),
  });
  yield* call(set, { consumers: [], name, value: "empty" });
  assert.equal(yield* Effect.promise(async () => await ask()), "denied");
  const service = randomBytes(32).toString("hex");
  yield* call(set, { consumers: [worker], name: serviceName, value: service });
  yield* call(set, { consumers: [worker], name, value: "empty" });
  yield* vault.verify;
  assert.ok(
    (yield* Effect.promise(async () => await ask("", "key"))) === service
  );
  yield* call(set, { consumers: [], name: serviceName, value: service });
  assert.equal(
    yield* Effect.promise(async () => await ask("", "key")),
    "denied"
  );
  yield* Effect.flip(vault.verify);
  yield* call(set, { consumers: [worker], name: serviceName, value: service });
  yield* Effect.promise(async () => {
    assert.equal(await ask(), "empty");
    assert.equal(await ask("", "", "other"), "denied");
    const first = randomBytes(64).toString("base64url");
    const second = randomBytes(64).toString("base64url");
    const deniedWrites = await Promise.all(
      ["", "refresh", "account.sign_in", "account.retire"].map(
        async (op) => await ask("empty", first, key, op)
      )
    );
    assert.ok(deniedWrites.every((answer) => answer === "denied"));
    const results = await Promise.all([
      ask("empty", first),
      ask("empty", second),
    ]);
    assert.deepEqual(results.toSorted(), ["denied", "swapped"]);
    assert.ok((await ask()) === (results[0] === "swapped" ? first : second));
    current = false;
    assert.equal(await ask(), "denied");
  });
  current = true;
  const old = yield* Effect.promise(async () => await ask());
  const retire = (verified: boolean, previous = old) =>
    serveVault({
      ttlMs: 60_000,
      consumer: worker,
      stopping: () => false,
      run: (operation) => operation,
      expectedBackend,
      readiness: async (_signal, ticket) =>
        (await ask("", "", key, "", ticket)) === "empty" &&
        (await ask("", "", key, "", ticket)) === "denied",
      audit,
      accounts: [account],
      inactiveAccounts: [account],
      key,
      socket: `${dir}/inactive`,
      check: Effect.void,
      holds: () => Effect.void,
      matchesSlots: async () => verified && (await ask()) === previous,
    });
  assert.equal(yield* Effect.isFailure(retire(false)), true);
  assert.ok((yield* Effect.promise(async () => await ask())) === old);
  yield* retire(true).pipe(Effect.scoped);
  assert.equal(yield* Effect.promise(async () => await ask()), "empty");
  yield* retire(true, "empty").pipe(Effect.scoped);
  const changes =
    yield* sql`SELECT operation FROM events_admin_outbox WHERE outcome='applied' AND operation <> 'account.sign_in' ORDER BY operation`;
  assert.deepEqual(changes, [
    { operation: "account.enroll" },
    { operation: "account.retire" },
  ]);
  assert.equal(
    JSON.stringify(yield* sql`SELECT * FROM events_admin_outbox`).includes(
      account
    ),
    false
  );
  yield* call(set, { consumers: [], name, value: "empty" });
  assert.equal(yield* Effect.promise(async () => await ask()), "denied");
}).pipe(
  Effect.ensuring(call(remove, { name }).pipe(Effect.orDie)),
  Effect.ensuring(call(remove, { name: serviceName }).pipe(Effect.orDie)),
  Effect.scoped,
  Effect.provide(
    Layer.merge(
      proxyDatabase,
      layer({
        name: worker,
        version: "0.0.0",
        description: "Scratch check of the socket and consumer grant.",
      })
    )
  )
);
try {
  await Effect.runPromise(program);
  console.log(
    "Grant, rotation race, lease loss, retirement and revocation passed."
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
