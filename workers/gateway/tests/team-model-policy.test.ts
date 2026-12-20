import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { AccessVerificationError } from "access/client";
import { Effect, Logger, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { initializeAdminAuditInTransaction } from "events/admin";
import { testLayer } from "iii-effect";
import {
  acquire,
  check,
  createLeaseTable,
  fenced,
} from "iii-effect-adapters/generation";
import { privateSql } from "iii-effect-adapters/private-sql";
import { layer as sqlLayer } from "iii-effect-adapters/sql-client";
import type { Route } from "pool-routing";
import { test } from "vitest";

import { makeRouter } from "../src/routing/router.ts";
import { modelPolicy } from "../src/team/model-policy.ts";
import { postgres } from "./team-postgres.ts";

const handle = randomUUID();
const actor = randomUUID();
const id = randomUUID();
const provider = "lab";
const model: string = randomUUID();
const request = (
  read: boolean,
  body: Record<string, string | number | boolean>
) => ({
  path: read ? "/pool/v1/models/policy" : "/pool/v1/models/set-enabled",
  handle,
  signal: new AbortController().signal,
  body,
});
const change = { provider, model, enabled: false, revision: 0 };
const principal = () => ({
  admin: true,
  caller: actor,
  credential: id,
  team: "team",
  maxConcurrent: 1,
  expiresAt: Date.now() + 60_000,
  entitlements: [],
});

test("an invalid admin or revision never reaches the router", async () => {
  let calls = 0;
  const reached = () => {
    calls += 1;
    return Effect.die("unexpected router call");
  };
  await Promise.all(
    (
      [
        ["denied", 401],
        ["rate_limited", 429],
        ["unavailable", 503],
        ["member", 403],
        ["expired", 403],
        ["invalid", 400],
      ] as const
    ).map(async ([kind, status]) => {
      const policy = modelPolicy(
        {
          verifySession: async () => {
            if (
              kind === "denied" ||
              kind === "rate_limited" ||
              kind === "unavailable"
            ) {
              throw new AccessVerificationError(kind);
            }
            const admin = principal();
            return await Promise.resolve({
              ...admin,
              admin: kind !== "member",
              expiresAt: kind === "expired" ? 1 : admin.expiresAt,
            });
          },
        },
        { catalog: reached, setEnabled: reached },
        async (task) =>
          await Effect.runPromise(
            task.pipe(
              Effect.provide(sqlLayer({ dialect: "postgres" })),
              Effect.provide(testLayer())
            )
          )
      );
      const answer = await policy(request(false, { ...change, revision: 0.5 }));
      assert.equal(answer.status, status);
      if (status === 429 || status === 503) {
        assert.equal(answer.retryAfterSeconds, 1);
      }
    })
  );
  assert.equal(calls, 0);
});

test("policy changes use the current admin and revision and expose no routing details or private events", async () => {
  const traffic: string[] = [];
  await Effect.runPromise(
    Effect.gen(function* exercise() {
      const sql = yield* SqlClient.SqlClient;
      yield* createLeaseTable;
      const token = yield* acquire(randomUUID(), randomUUID(), 60_000);
      yield* fenced(token, initializeAdminAuditInTransaction);
      const now = Date.now() - 1000;
      const route: Route = {
        provider,
        model,
        account: "private",
        aliases: ["alias"],
        billing: "quota",
        connected: true,
        healthy: true,
        maxStreams: 3,
        restriction: null,
        observedAt: now,
        windows: [
          {
            bucket: "calls",
            unit: "requests",
            kind: "quota",
            limit: 3,
            remaining: 3,
            shared: false,
            observedAt: now,
            periodMs: 60_000,
            resetAt: now + 60_000,
          },
        ],
      };
      const router = makeRouter({
        pool: token.pool,
        generation: token.generation,
        check: check(token),
        inventory: Effect.succeed([route]),
        key: Redacted.make(randomUUID()),
        maxAgeMs: 60_000,
        maxWaitMs: 5000,
        maxQueue: 2,
        pinMs: 300_000,
      });
      yield* router.initialize;
      yield* router.recover;
      const run = Effect.runPromiseWith(
        yield* Effect.context<SqlClient.SqlClient>()
      );
      const admin = principal();
      let checks = 0;
      let drift = false;
      const policy = modelPolicy(
        {
          verifySession: async () => {
            checks += 1;
            return await Promise.resolve({
              ...admin,
              caller: drift && checks === 3 ? randomUUID() : actor,
            });
          },
        },
        router,
        async (task, signal) => await run(task.pipe(privateSql), { signal })
      );
      const call = (
        read: boolean,
        body: Record<string, string | number | boolean>
      ) => Effect.promise(async () => await policy(request(read, body)));
      assert.deepEqual(yield* call(true, {}), {
        status: 200,
        body: { revision: 0, models: [{ provider, model, enabled: true }] },
      });
      assert.deepEqual(yield* call(false, { ...change, enabled: true }), {
        status: 200,
        body: { revision: 0 },
      });
      assert.deepEqual(yield* sql`SELECT * FROM gateway_policy_audit`, []);
      assert.deepEqual(yield* sql`SELECT * FROM events_admin_outbox`, []);
      checks = 0;
      drift = true;
      assert.equal((yield* call(false, change)).status, 403);
      assert.equal(checks, 3);
      drift = false;
      assert.deepEqual(yield* call(false, { ...change, model: "alias" }), {
        status: 400,
        body: { error: "model_unavailable" },
      });
      assert.deepEqual(
        yield* call(false, { ...change, actor: "ignored", account: "ignored" }),
        { status: 200, body: { revision: 1 } }
      );
      assert.equal((yield* call(false, change)).status, 409);
      assert.deepEqual(yield* sql`SELECT actor FROM gateway_policy_audit`, [
        { actor },
      ]);
      assert.deepEqual(
        yield* sql`SELECT operation,outcome FROM events_admin_outbox`,
        [{ operation: "model.disable", outcome: "applied" }]
      );
    }).pipe(
      Effect.provide(postgres),
      Effect.provide(
        testLayer({
          intercept: ({ functionId }, proceed) => {
            traffic.push(functionId);
            return proceed;
          },
          onEvent: (event) => {
            traffic.push(JSON.stringify(event));
          },
        })
      ),
      Effect.provide(
        Logger.layer([
          Logger.make(({ message }) => {
            traffic.push(JSON.stringify(message));
          }),
        ])
      )
    )
  );
  assert.deepEqual(traffic, []);
});

test("model changes preserve exact names and bound both fields in UTF-16 units", async () => {
  const received: (typeof change)[] = [];
  const policy = modelPolicy(
    { verifySession: async () => await Promise.resolve(principal()) },
    {
      catalog: () =>
        Effect.succeed({
          revision: 0,
          validUntil: Date.now() + 60_000,
          models: [{ provider: "*", model: "name with spaces", enabled: true }],
        }),
      setEnabled: (_verify, input) => {
        received.push(input);
        return Effect.succeed(1);
      },
    },
    async (task) =>
      await Effect.runPromise(
        task.pipe(
          Effect.provide(sqlLayer({ dialect: "postgres" })),
          Effect.provide(testLayer())
        )
      )
  );
  const astral = "😀";
  const invalid = [
    "",
    "a".repeat(257),
    "a".repeat(255) + astral,
    " lead",
    "trail ",
    "inner tab",
    "a\tb",
    "a\u0000b",
    "a\u007Fb",
    "a\u0080b",
    "a\u00A0b",
  ];
  const valid = [
    "x",
    "a".repeat(256),
    "a".repeat(254) + astral,
    "Case/V1:beta+🦉",
  ];
  const fields = ["provider", "model"] as const;
  const rejected = [
    { ...change, provider: "*" },
    ...fields.flatMap((field) =>
      invalid.map((value) => ({ ...change, [field]: value }))
    ),
  ];
  await Promise.all(
    rejected.map(async (input) => {
      assert.deepEqual(await policy(request(false, input)), {
        status: 400,
        body: { error: "invalid_request" },
      });
    })
  );
  assert.deepEqual(received, []);
  const accepted = [
    { ...change, model: "*" },
    ...fields.flatMap((field) =>
      valid.map((value) => ({ ...change, [field]: value }))
    ),
  ];
  await Promise.all(
    accepted.map(async (input) => {
      assert.deepEqual(await policy(request(false, input)), {
        status: 200,
        body: { revision: 1 },
      });
    })
  );
  assert.equal(received.length, accepted.length);
  for (const input of accepted) {
    assert.ok(
      received.some(
        ({ provider: source, model: version }) =>
          source === input.provider && version === input.model
      )
    );
  }
  assert.deepEqual(await policy(request(true, {})), {
    status: 200,
    body: {
      revision: 0,
      models: [{ provider: "*", model: "name with spaces", enabled: true }],
    },
  });
});
