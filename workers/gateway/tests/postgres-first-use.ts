// PG_BIN=/absolute/path/to/bin pnpm exec node workers/gateway/tests/postgres-first-use.ts
// Independent clients with distinct backend processes, all on a disposable cluster.
import "iii-effect/private";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { Effect, Redacted } from "effect";
import {
  acquire,
  check,
  createLeaseTable,
  release,
} from "iii-effect-adapters/generation";
import { migrateGrantStore } from "watch/grants";

import { makeStore } from "../src/routing/store.ts";
import { adminJournal } from "../src/team/managed-admin-audit.ts";
import { openOutbox } from "../src/team/outbox.ts";
import { reportTakeover } from "../src/team/usage-takeover.ts";
import { InvalidAttempt } from "../src/team/usage-turn.ts";
import { query, sqlRuntime, startCluster } from "./acceptance/managed/pg.ts";
import type { Cluster } from "./acceptance/managed/pg.ts";
import { checkNamespace, provisionUsage } from "./postgres-provision.ts";

const rounds = Number(process.env.FIRST_USE_ROUNDS ?? 200);
const actions = [
  "keys.list",
  "keys.revoke",
  "sign-in.start",
  "sign-in.complete",
  "sign-in.status",
  "models.read",
  "models.set-enabled",
] as const;
const allSucceed = async (calls: readonly Promise<unknown>[]) => {
  for (const result of await Promise.allSettled(calls)) {
    if (result.status === "rejected") {
      throw result.reason;
    }
  }
};

const prove = async (cluster: Cluster) => {
  const clients = actions.map(() => sqlRuntime(cluster, "postgres"));
  const [db, other] = clients;
  assert.ok(other);
  assert.ok(db);
  const run = async (text: string) => await query(db, text);
  const counts = new Map<string, number>();
  const race = async (name: string, work: () => Promise<void>) => {
    try {
      await work();
    } catch (error) {
      if (!counts.has(name)) {
        console.error(name, error);
      }
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  };
  try {
    const pids = await Promise.all(
      clients.map(async (client) => {
        const [row] = await query<{ pid: number }>(
          client,
          "SELECT pg_backend_pid() AS pid"
        );
        assert.ok(row);
        return row.pid;
      })
    );
    assert.equal(new Set(pids).size, actions.length);
    const keys = await query<{ name: string; key: number }>(
      db,
      `SELECT name, pg_catalog.hashtext(name) AS key FROM unnest(ARRAY[
    'pool_leases','pool_admin_audit','ledger_rates','gateway_usage_takeovers','gateway_route_state','watch_grant_attempts']) AS name`
    );
    console.log(cluster.version, keys);
    assert.equal(new Set(keys.map((row) => row.key)).size, 6);
    const round = async () => {
      await run("DROP TABLE IF EXISTS pool_leases");
      await race("leases", async () => {
        await allSucceed(
          clients.map(async (client) => {
            await client.runPromise(createLeaseTable);
          })
        );
      });
      const token = await db.runPromise(acquire("example", "owner", 600_000));
      const key = Redacted.make(randomUUID());
      const routes = async (fresh: boolean) => {
        await run(
          fresh
            ? "DROP TABLE IF EXISTS gateway_route_state,gateway_policy_audit"
            : "DROP TABLE gateway_policy_audit"
        );
        await race(fresh ? "routing" : "policy", async () => {
          await allSucceed(
            clients.map(async (client) => {
              await client.runPromise(
                makeStore({
                  ...token,
                  check: check(token),
                  key,
                  inventory: Effect.succeed([]),
                  inactiveAccounts: [],
                  maxQueue: 5,
                  maxWaitMs: 1000,
                  pinMs: 1000,
                  maxAgeMs: 60_000,
                }).initialize
              );
            })
          );
        });
      };
      await routes(true);
      await routes(false);
      const journals = async (shared: boolean) => {
        await run("DROP TABLE IF EXISTS pool_admin_audit");
        await race(shared ? "journal" : "journals", async () => {
          const write = adminJournal(token);
          await allSucceed(
            clients.map(async (client, index) => {
              const action = actions[index];
              assert.ok(action);
              await client.runPromise(
                (shared ? write : adminJournal(token))({
                  actor: "member",
                  action,
                  account: null,
                  outcome: "refused",
                })
              );
            })
          );
          const rows = await query<{ action: string }>(
            db,
            "SELECT action FROM pool_admin_audit WHERE outcome='refused'"
          );
          assert.deepEqual(
            rows.map((row) => row.action).toSorted(),
            actions.toSorted()
          );
        });
      };
      await journals(true);
      await journals(false);
      const usage = async (resetLedger: boolean) => {
        await run("DROP TABLE IF EXISTS gateway_usage_writer,gateway_outbox");
        if (resetLedger) {
          await run(
            "DROP TABLE IF EXISTS ledger_rates,ledger_attempts,ledger_intervals,ledger_tool_weeks"
          );
        }
        await race(resetLedger ? "ledger" : "writer", async () => {
          const results = await Promise.allSettled(
            clients.map(
              async (client) => await client.runPromise(openOutbox(token))
            )
          );
          assert.equal(
            results.filter((result) => result.status === "fulfilled").length,
            1
          );
          for (const result of results) {
            if (result.status === "rejected") {
              assert.ok(result.reason instanceof InvalidAttempt);
            }
          }
        });
      };
      await usage(true);
      await usage(false);
      const provision = async (table: boolean) => {
        await race(table ? "outbox" : "index", async () => {
          await provisionUsage(db, other, token, table);
        });
      };
      await provision(true);
      await provision(false);
      await run("DROP TABLE IF EXISTS gateway_usage_takeovers");
      await race("takeovers", async () => {
        const tokens = await Promise.all(
          clients.map(async (client, index) => {
            const pool = `example-${index}`;
            await client.runPromise(
              release(await client.runPromise(acquire(pool, "old", 600_000)))
            );
            return await client.runPromise(acquire(pool, "new", 600_000));
          })
        );
        await allSucceed(
          clients.map(async (client, index) => {
            const current = tokens[index];
            assert.ok(current);
            await client.runPromise(reportTakeover(current, new Set(), 10_000));
          })
        );
        const rows = await run("SELECT pool FROM gateway_usage_takeovers");
        assert.equal(rows.length, clients.length);
      });
      await run(
        "DROP TABLE IF EXISTS watch_grant_attempts, watch_grant_decisions, watch_grant_feed"
      );
      await race("watch", async () => {
        await allSucceed(
          clients.map(async (client) => {
            await client.runPromise(migrateGrantStore);
          })
        );
      });
    };
    await Effect.runPromise(
      Effect.promise(round).pipe(Effect.repeat({ times: rounds - 1 }))
    );
    await checkNamespace(db);
    const log = cluster.log();
    const creates = log.match(
      /LOG: .*CREATE TABLE IF NOT EXISTS pool_admin_audit/gu
    )?.length;
    const errors = log.match(/ERROR: .*/gu) ?? [];
    console.log({
      rounds,
      creates,
      failures: Object.fromEntries(counts),
      sqlErrors: errors.length,
      first: errors[0],
    });
    assert.equal(counts.size, 0);
    assert.equal(errors.length, 0);
    // One DDL statement for the shared journal, one per independent journal.
    assert.equal(creates, rounds * (1 + clients.length));
  } finally {
    await Promise.all(
      clients.map(async (client) => {
        await client.dispose();
      })
    );
  }
};
const pgBin = process.env.PG_BIN;
assert.ok(
  pgBin !== undefined &&
    path.isAbsolute(pgBin) &&
    Number.isSafeInteger(rounds) &&
    rounds > 0
);
const dir = await mkdtemp(path.join(tmpdir(), "first-use-"));
const cluster = await startCluster({
  pgBin,
  dataDir: path.join(dir, "data"),
  logFile: path.join(dir, "postgres.log"),
});
try {
  await prove(cluster);
} finally {
  cluster.stop();
  await rm(dir, { recursive: true });
}
