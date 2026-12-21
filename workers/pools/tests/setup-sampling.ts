import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { MessageChannel } from "node:worker_threads";

import { Clock, Effect, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import type { Generation } from "iii-effect-adapters/generation";

import {
  initializeQuota,
  quotaSession,
  quotaTick,
} from "../../gateway/src/team/scheduled-quota.ts";
import type {
  QuotaInput,
  QuotaSignal,
} from "../../gateway/src/team/scheduled-quota.ts";
import { pageStatus } from "../../watch/src/page-status.ts";
import { readPageStatus } from "../../watch/src/queries.ts";
import {
  confirmTarget,
  isChallenge,
  seesSampler,
} from "../src/quota-database.ts";
import type { Challenge } from "../src/quota-database.ts";
import { address } from "../src/setup/address.ts";
import type { prepare } from "./setup-logins.ts";

type Logins = Awaited<ReturnType<typeof prepare>>;

const slot = {
  account: "one",
  provider: "codex",
  inactive: false,
  service: false,
};
const model = "test";
const snapshot = (at: number) => ({
  capabilities: [
    { ...slot, status: "connected", method: "loopback", observedAt: at },
  ],
  inventory: [
    {
      ...slot,
      aliases: [],
      model,
      restriction: null,
      billing: "quota",
      connected: true,
      healthy: true,
      observedAt: at,
      maxStreams: 1,
      windows: ["primary", "secondary"].map((name) => ({
        bucket: `quota-${name}`,
        unit: "basis_points",
        kind: "quota",
        cadence: "fixed",
        limit: 10_000,
        remaining: 9000,
        periodMs: 3_600_000,
        resetAt: at + 3_600_000,
        observedAt: at,
        shared: false,
      })),
    },
  ],
});

// Use independent sessions, including a copy of the entire database with
// the same relation IDs, role grants, lease, routing state and alias scope.
const sameTarget = async (db: Logins, connection: string) => {
  const { port1, port2 } = new MessageChannel();
  try {
    return await db.run(
      "pool_writer",
      Effect.gen(function* checkLogin() {
        const writer = yield* SqlClient.SqlClient;
        port1.once("message", (request: Challenge) => {
          assert.ok(isChallenge(request));
          Effect.runFork(
            seesSampler(request).pipe(
              Effect.provideService(SqlClient.SqlClient, writer),
              Effect.tap((seen) =>
                Effect.sync(() => {
                  port1.postMessage(seen);
                })
              )
            )
          );
        });
        return yield* confirmTarget(port2).pipe(
          Effect.provide(quotaSession(connection), { local: true })
        );
      })
    );
  } finally {
    port1.close();
    port2.close();
  }
};

const checkIdentity = async (db: Logins, admin: string, connection: string) => {
  assert.equal(await sameTarget(db, connection), true);
  await db.query(
    admin,
    "CREATE DATABASE sampler_copy TEMPLATE managed OWNER pool_owner"
  );
  try {
    const other = new URL(connection);
    other.pathname = "/sampler_copy";
    assert.equal(await sameTarget(db, other.href), false);
  } finally {
    await db.query(admin, "DROP DATABASE sampler_copy WITH (FORCE)");
  }
};

const grants = [
  ["pool_owner", "CONNECT", "DATABASE managed"],
  ["pool_owner", "USAGE", "SCHEMA public"],
  ["pool_owner", "SELECT", "pool_leases"],
  ["pool_owner", "UPDATE(lock_only)", "pool_leases"],
  ["pool_writer", "SELECT", "gateway_route_state"],
  ["pool_writer", "MAINTAIN", "gateway_policy_audit"],
  ["pool_owner", "SELECT", "watch_alias_scope"],
  ["pool_owner", "SELECT", "watch_readings"],
  ["pool_owner", "INSERT", "watch_readings"],
] as const;

const exerciseSampler = async (
  db: Logins,
  input: QuotaInput,
  connection: string,
  mode: "restore" | "grants"
) => {
  let at = Date.now();
  const server = createServer((request, response) => {
    assert.equal(request.url, "/snapshot");
    request.resume();
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(snapshot(at)));
  });
  server.listen(input.proxySocket);
  await once(server, "listening");
  try {
    const attempt = async (available: boolean, policyDenied = false) => {
      // Let the last successful minute expire before checking the next grant.
      if (mode === "grants") {
        at += 120_000;
      }
      const signals: QuotaSignal[] = [];
      const clock = await Effect.runPromise(Effect.scoped(TestClock.make()));
      await Effect.runPromise(clock.setTime(at));
      const capture = initializeQuota(input.token).pipe(
        Effect.andThen(
          quotaTick(
            input,
            (state) => {
              signals.push(state);
            },
            Effect.succeed([])
          )
        ),
        Effect.provideService(Clock.Clock, clock),
        Effect.provide(quotaSession(connection))
      );
      const result = await Effect.runPromiseExit(capture);
      if (available) {
        assert.equal(result._tag, "Success");
        assert.deepEqual(signals, [
          "current",
          "quota_policy_authorized",
          "recorded",
        ]);
      } else {
        assert.ok(!signals.includes("recorded"));
      }
      assert.equal(
        signals.includes("quota_policy_permission_denied"),
        policyDenied
      );
      const report = await db.run(
        "pool_watch",
        readPageStatus().pipe(Effect.provideService(Clock.Clock, clock))
      );
      const rows = pageStatus(report).providers;
      assert.deepEqual(
        rows.map((row) => row.healthy),
        available ? [1] : []
      );
    };
    await attempt(true);
    if (mode === "restore") {
      return;
    }
    await Effect.runPromise(
      Effect.forEach(
        grants,
        ([role, grant, target]) =>
          Effect.promise(async () => {
            await db.query(
              role,
              `REVOKE ${grant} ON ${target} FROM pool_sampler`
            );
            try {
              await attempt(false, grant === "MAINTAIN");
            } finally {
              await db.query(
                role,
                `GRANT ${grant} ON ${target} TO pool_sampler`
              );
            }
            await attempt(true);
          }),
        { concurrency: 1, discard: true }
      )
    );
  } finally {
    server.closeAllConnections();
    server.close();
  }
};

const sampler = (token: Generation, dir: string, key: Redacted.Redacted) => {
  const databaseFile = path.join(dir, "pool_sampler");
  const connection = Redacted.value(address(databaseFile));
  const file = path.join(dir, "inventory");
  const now = Date.now();
  writeFileSync(
    file,
    JSON.stringify({
      schema: "pool-expected-inventory-v1",
      pool: token.pool,
      validFrom: now - 1000,
      validUntil: now + 3_600_000,
      accounts: [
        {
          ...slot,
          bucket: "quota",
          shared: false,
          models: [{ model, restricted: false }],
        },
      ],
    }),
    { mode: 0o600 }
  );
  const input: QuotaInput = {
    token,
    pool: token.pool,
    databaseFile,
    file,
    slots: [slot],
    key: Redacted.value(key),
    credentials: randomBytes(32).toString("hex"),
    maxAgeMs: 120_000,
    maxWaitMs: 5000,
    maxQueue: 1,
    pinMs: 5000,
    proxySocket: path.join(dir, "proxy.sock"),
  };
  return { input, connection };
};

// Sign and restore a real scheduled capture using the same restricted
// sampler login, inventory file and loopback proxy as the grants check.
export const captureForRestore = async (
  db: Logins,
  token: Generation,
  dir: string,
  key: Redacted.Redacted
) => {
  const { input, connection } = sampler(token, dir, key);
  await exerciseSampler(db, input, connection, "restore");
};

export const checkSampling = async (
  db: Logins,
  admin: string,
  token: Generation,
  dir: string,
  key: Redacted.Redacted
) => {
  const { input, connection } = sampler(token, dir, key);
  await checkIdentity(db, admin, connection);
  await exerciseSampler(db, input, connection, "grants");
  await Promise.all(
    [
      "DELETE FROM ledger_attempts WHERE false",
      "INSERT INTO ledger_attempts SELECT * FROM ledger_attempts WHERE false",
      "UPDATE gateway_route_state SET body=body WHERE false",
      "DELETE FROM gateway_policy_audit WHERE false",
      "UPDATE watch_grant_attempts SET state=state WHERE false",
      "DELETE FROM watch_grant_feed WHERE false",
      "DELETE FROM watch_readings WHERE false",
      "UPDATE watch_alias_scope SET pin=pin WHERE false",
    ].map(async (statement) => {
      await assert.rejects(db.query("pool_sampler", statement));
    })
  );
  console.log(
    "Sampler target, restricted writes and individual grants checked."
  );
};
