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
import { makeStore } from "../../gateway/src/routing/store.ts";
import { wireGrants } from "../../gateway/src/team/grant-wiring.ts";
import { adminJournal } from "../../gateway/src/team/managed-admin-audit.ts";
import { managedExclusions } from "../../gateway/src/team/managed-recovery.ts";
import { reportTakeover } from "../../gateway/src/team/usage-takeover.ts";
import { capture } from "../../watch/src/collector.ts";
import { setup } from "../../watch/src/monitor.ts";
import type { prepare } from "./setup-logins.ts";

const pool = "example";
const owner = randomUUID();
const key = Redacted.make(randomBytes(32).toString("hex"));

const writer = Effect.gen(function* startWriter() {
  yield* createLeaseTable;
  const token = yield* acquire(pool, owner, 300_000);
  const grants = yield* wireGrants(token, { accounts: [], drainMs: 5000 });
  yield* accountAudit(token);
  const routing = makeStore({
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
  { query, run }: Awaited<ReturnType<typeof prepare>>
) => {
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

  const observedAt = Date.now();
  const account = "fixture";
  const provider = "claude";
  await run(
    "pool_sampler",
    capture(
      ["base", "other"].map((model) => ({
        account,
        model,
        provider,
        aliases: [],
        restriction: null,
        billing: "quota" as const,
        connected: true,
        healthy: true,
        maxStreams: 2,
        observedAt,
        windows: ["five_hour", "seven_day"].map((suffix, i) => ({
          bucket: `fixture-${suffix}`,
          cadence: "fixed" as const,
          kind: "quota" as const,
          unit: "basis_points" as const,
          shared: false,
          limit: 10_000,
          remaining: 9000,
          observedAt,
          periodMs: i === 0 ? 18_000_000 : 604_800_000,
          resetAt: observedAt + 3_600_000,
        })),
      })),
      { streams: [], charges: [] },
      [{ provider, account, status: "connected" }],
      "regular"
    )
  );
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
  } finally {
    if (!active) {
      await db.run("pool_writer", release(token), database);
    }
  }
};
