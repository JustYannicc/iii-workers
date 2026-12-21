import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import path from "node:path";

import { Effect, Redacted } from "effect";
import {
  acquire,
  check,
  createLeaseTable,
  release,
} from "iii-effect-adapters/generation";
import type { Generation } from "iii-effect-adapters/generation";

import { readDaily } from "../../access/src/daily.ts";
import { store } from "../../access/src/store.ts";
import { accountAudit } from "../../gateway/src/proxy/account-audit.ts";
import { makeRouter } from "../../gateway/src/routing/router.ts";
import { wireGrants } from "../../gateway/src/team/grant-wiring.ts";
import { adminJournal } from "../../gateway/src/team/managed-admin-audit.ts";
import { managedExclusions } from "../../gateway/src/team/managed-recovery.ts";
import { reportTakeover } from "../../gateway/src/team/usage-takeover.ts";
import { setup } from "../../watch/src/monitor.ts";
import { savePolicy } from "../../watch/src/policy.ts";
import { readProject, readGauges } from "../../watch/src/queries.ts";
import { restoreEnrollment } from "./restore-enrollment.ts";
import type { prepare } from "./setup-logins.ts";
import { captureForRestore } from "./setup-sampling.ts";

const pool = "example";
const owner = randomUUID();
const key = Redacted.make(randomBytes(32).toString("hex"));

const writer = Effect.gen(function* startWriter() {
  yield* createLeaseTable;
  const token = yield* acquire(pool, owner, 300_000);
  const grants = yield* wireGrants(token, { accounts: [], drainMs: 5000 });
  yield* accountAudit(token);
  const routing = makeRouter({
    pool,
    generation: token.generation,
    grantExclusions: yield* managedExclusions(token, token, grants.feed),
    check: check(token),
    key,
    inventory: Effect.succeed([]),
    maxQueue: 1,
    maxWaitMs: 5000,
    pinMs: 5000,
    maxAgeMs: 5000,
  });
  yield* routing.initialize;
  yield* grants.recover;
  yield* routing.recover;
  yield* adminJournal(token)({
    actor: "fixture",
    action: "models.read",
    account: null,
    outcome: "ok",
  });
  yield* reportTakeover(token, new Set(), 5000);
  return token;
});

const policy = {
  issuer: "https://example.com",
  clientId: "example",
  deviceEndpoint: "device",
  tokenEndpoint: "token",
  jwksUri: "keys",
  verificationOrigin: "https://example.com",
  acr: "test",
  teams: [{ group: "fixture", team: "fixture" }],
  admins: [],
  toolsOnly: [],
  entitlements: [],
  maxConcurrent: 1,
  staticPerMinute: 1,
};

export const startSource = async (
  dir: string,
  db: Awaited<ReturnType<typeof prepare>>
) => {
  const { query, run } = db;
  const alias = path.join(dir, "alias");
  writeFileSync(alias, randomBytes(32), { mode: 0o600 });
  process.env.POOL_WATCH_ALIAS_FILE = alias;
  process.env.POOL_NAME = pool;
  const command = (role: string, action: string) => {
    const result = spawnSync(
      process.execPath,
      [path.join(import.meta.dirname, "../src/setup/database.ts"), action],
      {
        env: {
          POOL_NAME: pool,
          POOL_DATABASE_URL_FILE: path.join(dir, role),
          POOL_WATCH_ALIAS_FILE: alias,
        },
        encoding: "utf-8",
        timeout: 30_000,
      }
    );
    assert.equal(result.status, 0, action);
  };
  command("pool_owner", "init");
  command("pool_owner", "migrate-grants");
  const original = await run("pool_writer", writer);
  await run("pool_writer", release(original));
  const token = await run("pool_writer", writer);
  await run("pool_access", store(policy, check(token)).initialize);

  command("pool_access", "grant-enrollment");
  command("pool_watch", "link-enrollment");
  command("pool_writer", "grant-sampling");
  await run(
    "pool_watch",
    setup({
      token,
      delivery: null,
      healthFile: path.join(dir, "health"),
      policy: {
        zone: "UTC",
        prices: [],
        weekStartsOn: 1,
        annualLimit: null,
        otherMonthlyUsd: null,
      },
    })
  );

  await captureForRestore(db, token, dir, key);
  await run(
    "pool_watch",
    savePolicy({
      zone: "UTC",
      prices: [],
      weekStartsOn: 1,
      reserve: 0.2,
      failureRate: 0.05,
      annualLimit: null,
      otherMonthlyUsd: null,
    })
  );
  const projection = await run("pool_watch", readProject({ teamSizes: [] }));
  assert.deepEqual(projection, {
    enrollment: "empty",
    asOf: null,
    enrolled: null,
    stages: [],
  });
  assert.deepEqual(await run("pool_watch", readGauges), {
    enrollment: "empty",
    providers: [],
  });
  await query("pool_watch", "DELETE FROM watch_policy");
  await query(
    "pool_owner",
    `INSERT INTO watch_grant_attempts
    (attempt_id,pool,generation,account_id,grant_id,provider,state,created_at,updated_at,before_state,expected_state)
    VALUES ('hold','example',1,'test','test','test','prepared',1,1,'{}','{}')`
  );
  return token;
};

// Exercise the old document through actual initialization on both sides of
// a signed restore. An unverified history can still protect revocations.
export const legacyEnrollment = async (
  db: Awaited<ReturnType<typeof prepare>>,
  database: "managed" | "restored",
  dir: string,
  active?: Generation
) => {
  if (database === "managed") {
    await db.query(
      "pool_access",
      "UPDATE access_directory SET document=(document::jsonb-'enrollmentDigest')::text"
    );
  }
  const token =
    active ??
    (await db.run(
      "pool_writer",
      acquire(pool, randomUUID(), 60_000),
      database
    ));
  try {
    await db.run(
      "pool_access",
      store(policy, check(token)).initialize,
      database
    );
    assert.deepEqual(
      await db.query(
        "pool_access",
        "SELECT document::jsonb->>'enrollmentDigest' AS marker FROM access_directory",
        database
      ),
      [{ marker: "unverified" }]
    );
    const error = await db.run(
      "pool_access",
      Effect.flip(readDaily({ windows: [{ from: 0, to: 86_400_000 }] }, token)),
      database
    );
    assert.equal(error.reason, "incomplete_history");
    if (database === "managed") {
      assert.deepEqual(
        await db.query("pool_watch", "SELECT * FROM access_enrollment"),
        []
      );
    }
    if (database === "restored") {
      await restoreEnrollment(db, dir, token, policy);
    }
  } finally {
    if (!active) {
      await db.run("pool_writer", release(token), database);
    }
  }
};
