// Use the writer's own sampler and journal handoff. Drive Watch once per
// observed capture and acknowledge deliveries locally.
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import path from "node:path";

import { Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { createLogger } from "evlog";
import { EvlogLogger, testLayer } from "iii-effect";
import { lookup } from "iii-effect-adapters/generation";
import { privateSql } from "iii-effect-adapters/private-sql";
import { initialize, readings } from "watch/collector";

import { aliases } from "../../../../watch/src/aliases.ts";
import { dispatchOne } from "../../../../watch/src/dispatch.ts";
import { checkMinute, setup } from "../../../../watch/src/monitor.ts";
import { settings } from "../../../../watch/src/settings.ts";
import type { Run } from "./context.ts";
import { query } from "./pg.ts";
import { ACCOUNTS, POOL } from "./pools.ts";
import { until } from "./processes.ts";

const target = {
  functionId: "slack::chat::post-message" as const,
  channel: "CTEST",
  owner: "Operations",
  signInUrl: "https://example.org/login",
  runbookUrl: "https://example.org/help",
  providers: ["codex"],
};

export const prepareSampling = async (run: Run) => {
  const file = (name: string, data: string | Buffer) => {
    const location = path.join(run.files.dir, name);
    writeFileSync(location, data, { mode: 0o600 });
    return location;
  };
  // The sampler and writer verify one another's login and database.
  const login = async (role: "pool_writer" | "pool_sampler") => {
    const url = new URL(run.cluster.url("pools"));
    url.username = role;
    url.password = randomBytes(32).toString("hex");
    await run.db.runPromise(
      SqlClient.SqlClient.use((sql) =>
        sql.withTransaction(
          sql`SELECT set_config('fixture.login', ${url.password}, true)`.pipe(
            Effect.andThen(
              sql.unsafe(
                `DO $$ BEGIN EXECUTE format('CREATE ROLE ${role} LOGIN PASSWORD %L', current_setting('fixture.login')); END $$`
              )
            )
          )
        )
      )
    );
    return file(role, url.href);
  };
  const writer = await login("pool_writer");
  const sampler = await login("pool_sampler");
  await query(run.db, "GRANT CREATE ON SCHEMA public TO pool_writer");
  const alias = file("alias", randomBytes(32));
  process.env.POOL_WATCH_ALIAS_FILE = alias;
  process.env.POOL_NAME = POOL;
  await run.db.runPromise(initialize);
  await query(run.db, "GRANT SELECT ON watch_alias_scope TO pool_sampler");
  await query(run.db, "GRANT SELECT, INSERT ON watch_readings TO pool_sampler");
  const inventory = file(
    "expected.json",
    JSON.stringify({
      schema: "pool-expected-inventory-v1",
      pool: POOL,
      validFrom: Date.now() - 1000,
      validUntil: Date.now() + 3_600_000,
      accounts: ACCOUNTS.map(({ account }) => ({
        account,
        provider: "codex",
        service: false,
        inactive: false,
        bucket: account,
        shared: false,
        models: [
          {
            model: account === "a1" ? "held-model" : "proof-model",
            restricted: false,
          },
        ],
      })),
    })
  );
  run.files.env.POOL_DATABASE_URL_FILE = writer;
  run.files.env.POOL_WATCH_ALIAS_FILE = alias;
  // The first writer creates the routing tables. Enable the sampler on
  // the successors so even their first observation must include the hold.
  return async () => {
    await query(
      run.db,
      "CREATE VIEW access_enrollment_status AS SELECT verified, cutoff FROM enrollment_status"
    );
    await query(
      run.db,
      "ALTER TABLE pool_leases ADD COLUMN lock_only boolean GENERATED ALWAYS AS (false) STORED"
    );
    await query(
      run.db,
      "GRANT SELECT, UPDATE(lock_only) ON pool_leases TO pool_sampler"
    );
    await query(run.db, "GRANT SELECT ON gateway_route_state TO pool_sampler");
    await query(
      run.db,
      "GRANT MAINTAIN ON gateway_policy_audit TO pool_sampler"
    );
    run.files.env.POOLS_SAMPLER_DATABASE_URL_FILE = sampler;
    run.files.env.POOLS_EXPECTED_INVENTORY_FILE = inventory;
  };
};

const checkReading = async (
  run: Run,
  since: number,
  generation: number,
  occurrence: string | undefined
) => {
  const names = await run.db.runPromise(aliases);
  const first = await until(
    "first-scheduled-reading",
    async () => {
      const rows = await run.db.runPromise(readings(since, Date.now()));
      return rows.find((row) => row.regular === true);
    },
    75_000,
    500
  );
  const held = first.routes.find(
    (row) => row.account === names.account("codex", "a1")
  );
  const other = first.routes.find(
    (row) => row.account === names.account("codex", "a2")
  );
  const expected = occurrence ?? held?.hold?.occurrence;
  run.check(
    "first scheduled sample overrides healthy input for the interrupted renewal alone",
    first.routes.length === 2 &&
      held?.hold?.kind === "needs_reconciliation" &&
      expected !== undefined &&
      held.hold.occurrence === expected &&
      !held.connected &&
      !held.healthy &&
      held.windows.length === 0 &&
      other?.healthy === true &&
      other.connected &&
      !other.hold,
    {
      generation,
      at: first.at,
      routes: first.routes.length,
      hold: held?.hold?.kind,
      peer: other?.healthy,
    }
  );
  return { expected, at: first.at };
};

export const observeRenewal = (run: Run) => {
  const messages: string[] = [];
  const receiver = testLayer({
    name: "watch",
    intercept: ({ payload }) => {
      const { text } = Schema.decodeUnknownSync(
        Schema.Struct({ text: Schema.String })
      )(payload);
      if (!text.includes("Service checks for week")) {
        messages.push(text);
      }
      return Effect.succeed({
        ok: true,
        channel: target.channel,
        ts: "1710000000.000001",
      });
    },
  });
  let occurrence: string | undefined;
  let observations = 0;
  return async (since: number) => {
    const lease = await run.lease();
    if (!lease || lease.expired) {
      throw new Error("Missing generation for Watch");
    }
    const token = await run.db.runPromise(lookup(POOL, lease.owner));
    const config = {
      token,
      healthFile: path.join(run.runDir, "watch-health.json"),
      policy: {
        annualLimit: null,
        weekStartsOn: 1,
        zone: "UTC",
        otherMonthlyUsd: 0,
        prices: [],
      },
      delivery: target,
    };
    await run.db.runPromise(setup(config));
    const capture = await checkReading(
      run,
      since,
      token.generation,
      occurrence
    );
    occurrence = capture.expected;
    const tick = checkMinute(config).pipe(
      privateSql,
      Effect.provideService(EvlogLogger, createLogger()),
      Effect.provide(
        Layer.merge(
          settings.of({ reserve: 0.2, failureRate: 0.05, retentionDays: 36 }),
          testLayer({ name: "watch" })
        )
      )
    );
    const send = dispatchOne(token, target).pipe(Effect.provide(receiver));
    await run.db.runPromise(tick);
    // A weekly digest can also be due. Poll again after acknowledgement.
    await run.db.runPromise(send);
    await run.db.runPromise(send);
    await run.db.runPromise(send);
    const names = await run.db.runPromise(aliases);
    observations += 1;
    const incidents = await query<{
      state: string;
      attempts: number;
      sent: boolean;
      receipt: boolean;
      matches: boolean;
      observed: boolean;
    }>(
      run.db,
      `
      SELECT i.state,o.attempts,o.status='sent' AND o.sent_at IS NOT NULL AS sent,
        i.thread_ts='1710000000.000001' AS receipt, i.signal_key=$1 AS matches,
        i.updated_at=$2 AND i.healthy_samples=0 AND s.last_at=$2 AND s.active_streak=$4
        AND (SELECT at_ms FROM watch_evaluation_clock WHERE provider='/capture')=$3 AS observed
      FROM watch_incidents i LEFT JOIN watch_signal_state s USING (provider,kind,signal_key)
      LEFT JOIN watch_outbox o ON i.incident_id=o.incident_id
        AND o.dedupe_key LIKE 'notice:%' WHERE i.kind='disconnected'`,
      [
        names.incident("codex", names.account("codex", "a1")),
        Math.floor(capture.at / 60_000) * 60_000,
        capture.at,
        observations,
      ]
    );
    const [one] = incidents;
    const saysWhatToDo =
      messages[0]?.includes(
        "Disconnect it with pools admin disconnect, then sign in again"
      ) === true;
    run.check(
      "one open incident, one notice that says what to do and one receipt across observations",
      incidents.length === 1 &&
        one?.state === "open" &&
        one.matches &&
        one.observed &&
        one.attempts === 1 &&
        one.sent &&
        one.receipt &&
        messages.length === 1 &&
        saysWhatToDo,
      { incidents, posts: messages.length, observations, saysWhatToDo }
    );
  };
};
