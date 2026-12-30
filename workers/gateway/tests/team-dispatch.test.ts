// Disposable PostgreSQL proof of generation checks, quota, retries and the outbox.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { AccessVerificationError } from "access/client";
import { Effect, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import {
  acquire,
  check,
  createLeaseTable,
  release,
} from "iii-effect-adapters/generation";
import { privateSql } from "iii-effect-adapters/private-sql";
import type { Turn } from "ledger/contracts";
import type { Route } from "pool-routing";
import { test } from "vitest";

import { makeRouter } from "../src/routing/router.ts";
import { authorization } from "../src/team/dispatch.ts";
import { openOutbox } from "../src/team/outbox.ts";
import { parseInference } from "../src/team/request.ts";
import { postgres } from "./team-postgres.ts";

const observedAt = Date.now() - 1000;
const quota = (account: string): Route => ({
  account,
  provider: "lab",
  model: "canonical",
  aliases: ["alias"],
  billing: "quota",
  connected: true,
  healthy: true,
  observedAt,
  restriction: null,
  maxStreams: 3,
  windows: [
    {
      bucket: account,
      unit: "requests",
      limit: 10,
      remaining: 10,
      kind: "quota",
      periodMs: 3_600_000,
      resetAt: observedAt + 3_600_000,
      observedAt,
      shared: false,
    },
  ],
});

const proveDispatch = Effect.gen(function* exercise() {
  const sql = yield* SqlClient.SqlClient;
  yield* createLeaseTable;
  const pool = randomUUID();
  const token = yield* acquire(pool, randomUUID(), 60_000);
  const guard = check(token);
  const outbox = yield* openOutbox(token);
  const witnesses: unknown[] = [];
  const settlements: [string, string | undefined, string | undefined][] = [];
  let checks = 0;
  let drift: "credential" | "team" | "caller" | undefined;
  let evidence = true;
  const principal = {
    caller: randomUUID(),
    credential: randomUUID(),
    team: "scope",
    maxConcurrent: 1,
    entitlements: [],
    admin: false,
    expiresAt: Date.now() + 60_000,
  };
  let rejection: AccessVerificationError | undefined;
  let restored = true;
  let whileReserved:
    | "readiness"
    | "revoked"
    | "withdrawn"
    | "lease-read"
    | undefined;
  let inventory = [quota("first"), quota("second")];
  const router = makeRouter({
    check: guard,
    generation: token.generation,
    inventory: Effect.sync(() => inventory),
    pool,
    key: Redacted.make(randomUUID()),
    maxAgeMs: 60_000,
    maxQueue: 2,
    maxWaitMs: 5000,
    pinMs: 300_000,
  });
  yield* router.initialize;
  yield* router.recover;
  const requests: string[] = [];
  let throttle = false;
  const canary = randomUUID();
  const signal = AbortSignal.timeout(15_000);
  const run = Effect.runPromiseWith(
    yield* Effect.context<SqlClient.SqlClient>()
  );

  const authorize = authorization({
    fresh: () => true,
    // Every write here resolves, so a fault is a failure of the test.
    fault: (phase) => Effect.die(new Error(`Unresolved write: ${phase}`)),
    stopped: () => false,
    access: {
      verify: async () => {
        checks += 1;
        if (rejection) {
          throw rejection;
        }
        const binding = drift && checks === 3 ? { [drift]: randomUUID() } : {};
        const directory = evidence
          ? { directoryRevision: checks, directoryHistory: "a".repeat(64) }
          : {};
        return await Promise.resolve({
          ...principal,
          ...binding,
          ...directory,
        });
      },
    },
    proxy: {
      dispatch: async (ticket, path, body) => {
        await run(guard);
        assert.equal(path, "/v1/responses");
        assert.equal(ticket.model, "canonical");
        assert.ok(!Buffer.from(body).toString().includes(canary));
        requests.push(ticket.account);
        if (requests.length === 1 || throttle) {
          return new Response(null, {
            status: 429,
            headers: { "retry-after": throttle ? "300" : "120" },
          });
        }
        return Response.json({
          usage: { input_tokens: 10, output_tokens: 5 },
        });
      },
    },
    router,
    outbox: {
      begin: (...args) => {
        const [, team, caller, , directory] = args;
        witnesses.push({ team, caller, directory });
        assert.ok(!JSON.stringify(args).includes(principal.credential));
        return outbox.begin(...args);
      },
      refuse: outbox.refuse,
      finish: (...args) => {
        const [, status, , stage, owner] = args;
        settlements.push([status, stage, owner]);
        return outbox.finish(...args);
      },
    },
    restored: router.snapshot.pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.map(({ streams }) => {
        if (!streams.some((row) => row.count > 0)) {
          return restored;
        }
        if (whileReserved === "revoked") {
          rejection = new AccessVerificationError("denied");
        }
        if (whileReserved === "withdrawn") {
          inventory = inventory.map((slot) => ({ ...slot, aliases: [] }));
        }
        return restored && whileReserved !== "readiness";
      }),
      Effect.orElseSucceed(() => false)
    ),
    check: Effect.suspend(() =>
      whileReserved === "lease-read"
        ? check({ ...token, generation: token.generation + 1 })
        : guard
    ),
    reserve: { micros: 1_000_000, tokens: 1024, basisPoints: 10 },
    run: async (task, abort) => await run(privateSql(task), { signal: abort }),
  });
  const session = yield* Effect.promise(
    async () => await authorize(randomUUID(), signal)
  );
  assert.deepEqual(
    yield* Effect.promise(async () => await session.discover(signal)),
    [{ provider: "lab", model: "canonical" }]
  );
  const request = parseInference(
    "/v1/responses",
    Buffer.from(
      JSON.stringify({
        model: "alias",
        user: canary,
        metadata: { caller: canary },
      })
    ),
    false
  );
  assert.ok(request);
  const sent: Uint8Array[] = [];
  const submit = Effect.promise(
    async () =>
      await session.dispatch(request, {
        signal,
        write: async (bytes) => {
          await run(guard);
          sent.push(bytes);
        },
      })
  );
  assert.equal(yield* submit, undefined);
  assert.equal(requests.length, 2);
  assert.notEqual(requests[0], requests[1]);
  assert.equal(sent.length, 1);
  assert.deepEqual(settlements, [
    ["throttled", "reselecting", undefined],
    ["throttled", "retried", undefined],
    ["ok", "terminal", principal.caller],
  ]);
  assert.deepEqual(
    witnesses,
    [2, 4].map((directoryRevision) => ({
      team: principal.team,
      caller: principal.caller,
      directory: { directoryRevision, directoryHistory: "a".repeat(64) },
    }))
  );
  assert.equal(yield* outbox.flush, 2);
  const data = yield* sql<{
    turn: Turn;
  }>`SELECT turn FROM ledger_attempts WHERE turn->>'team'='scope' ORDER BY turn->>'status'`;
  assert.deepEqual(
    data.map(({ turn }) => [turn.model, turn.status, turn.final, turn.output]),
    [
      ["canonical", "ok", true, 5],
      ["canonical", "throttled", false, null],
    ]
  );
  for (const value of [
    principal.caller,
    principal.credential,
    canary,
    ...requests,
  ]) {
    assert.ok(!JSON.stringify(data).includes(value));
  }
  // Hold a real reservation, then refuse before any upstream bytes.
  // A refusal must preserve every prior charge and its original expiry.
  const prior = yield* router.snapshot;
  for (const reason of [
    "readiness",
    "revoked",
    "withdrawn",
    "lease-read",
  ] as const) {
    whileReserved = reason;
    const failure = yield* submit;
    assert.equal(
      failure?.status,
      { readiness: 503, revoked: 401, withdrawn: 404, "lease-read": 503 }[
        reason
      ]
    );
    whileReserved = undefined;
    rejection = undefined;
    inventory = inventory.map((slot) => ({ ...slot, aliases: ["alias"] }));
    assert.equal(requests.length, 2);
    assert.deepEqual(yield* router.snapshot, prior);
    const [row] = yield* sql<{
      turn: Turn;
    }>`SELECT turn FROM gateway_outbox WHERE ready`;
    assert.ok(row);
    assert.equal(row.turn.status, "failed");
    assert.equal(row.turn.final, true);
    assert.equal(row.turn.actualUsd, 0);
    assert.equal(row.turn.input, 0);
    assert.equal(row.turn.output, 0);
    assert.equal(row.turn.latencyMs, null);
    assert.equal(yield* outbox.flush, 1);
  }
  for (const field of ["credential", "team", "caller"] as const) {
    drift = field;
    checks = 1;
    evidence = false;
    assert.equal((yield* submit)?.status, 403);
    assert.equal(requests.length, 2);
    assert.deepEqual(witnesses.at(-1), {
      team: principal.team,
      caller: principal.caller,
      directory: undefined,
    });
    assert.equal(yield* outbox.flush, 1);
  }
  drift = undefined;
  restored = false;
  assert.equal((yield* submit)?.status, 503);
  assert.equal(requests.length, 2);
  assert.equal(yield* outbox.flush, 0);
  restored = true;
  throttle = true;
  // The account that rested first is back before the one that refused now.
  const both = yield* submit;
  assert.equal(both?.status, 429);
  assert.equal(both.code, "capacity");
  const { retryAfterSeconds: wait = 0 } = both;
  assert.ok(wait > 60 && wait <= 120, `${wait}`);
  assert.equal(requests.length, 3);
  assert.equal((yield* submit)?.status, 429);
  assert.equal(requests.length, 3);
  // The refusal was only noted. The next pass writes it.
  assert.equal(yield* outbox.writeRefusals, 1);
  assert.equal(yield* outbox.flush, 2);
  const [blocked] = yield* sql<{
    turn: Turn;
  }>`SELECT turn FROM ledger_attempts WHERE turn->>'status'='denied'`;
  assert.equal(blocked?.turn.model, "canonical");
  assert.equal(blocked?.turn.actualUsd, 0);
  rejection = new AccessVerificationError("denied");
  assert.equal((yield* submit)?.status, 401);
  rejection = new AccessVerificationError("forbidden");
  assert.equal((yield* submit)?.status, 403);
  rejection = new AccessVerificationError("rate_limited");
  assert.equal((yield* submit)?.status, 429);
  rejection = new AccessVerificationError("unavailable");
  assert.deepEqual(yield* submit, {
    status: 503,
    code: "unavailable",
    retryAfterSeconds: 1,
  });
  assert.equal(yield* outbox.flush, 0);
  assert.equal(requests.length, 3);
  rejection = undefined;
  for (const [status, , owner] of settlements) {
    if (status === "denied" || status === "throttled") {
      assert.equal(owner, undefined);
    }
  }
  yield* release(token);
  assert.equal((yield* submit)?.status, 503);
  assert.equal(requests.length, 3);
});

test("dispatch rechecks the binding, retries one throttle and delivers only bounded usage", async () => {
  await Effect.runPromise(proveDispatch.pipe(Effect.provide(postgres)));
});
