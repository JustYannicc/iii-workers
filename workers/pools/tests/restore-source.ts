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

import { store } from "../../access/src/store.ts";
import { accountAudit } from "../../gateway/src/proxy/account-audit.ts";
import { makeStore } from "../../gateway/src/routing/store.ts";
import { wireGrants } from "../../gateway/src/team/grant-wiring.ts";
import { adminJournal } from "../../gateway/src/team/managed-admin-audit.ts";
import { managedExclusions } from "../../gateway/src/team/managed-recovery.ts";
import { openOutbox } from "../../gateway/src/team/outbox.ts";
import { reportTakeover } from "../../gateway/src/team/usage-takeover.ts";
import { setup } from "../../watch/src/monitor.ts";
import type { prepare } from "./setup-logins.ts";

const pool = "example";
const owner = randomUUID();
const key = Redacted.make(randomBytes(32).toString("hex"));

const writer = Effect.gen(function* startWriter() {
  yield* createLeaseTable;
  const token = yield* acquire(pool, owner, 60_000);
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
  yield* openOutbox(token, true);
  yield* adminJournal(token)({
    actor: "fixture",
    action: "models.read",
    account: null,
    outcome: "ok",
  });
  yield* reportTakeover(token, new Set(), 5000);
  return token;
});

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
  await run(
    "pool_access",
    store(
      {
        issuer: "https://example.com",
        clientId: "example",
        deviceEndpoint: "device",
        tokenEndpoint: "token",
        jwksUri: "keys",
        verificationOrigin: "https://example.com",
        acr: "test",
        teams: [],
        admins: [],
        toolsOnly: [],
        entitlements: [],
        maxConcurrent: 1,
        staticPerMinute: 1,
      },
      check(token)
    ).initialize
  );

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

  await query(
    "pool_access",
    "INSERT INTO access_enrollment VALUES ('fixture',1,0) ON CONFLICT DO NOTHING"
  );
  await query(
    "pool_owner",
    `INSERT INTO watch_grant_attempts
    (attempt_id,pool,generation,account_id,grant_id,provider,state,created_at,updated_at,before_state,expected_state)
    VALUES ('hold','example',1,'test','test','test','prepared',1,1,'{}','{}')`
  );
  return async () => {
    await run("pool_writer", release(token));
  };
};
