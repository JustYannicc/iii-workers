// The regular pass over the usage records keeps failing on a real PostgreSQL
// until somebody repairs it. Then the same writer serves again by itself. Runs
// where live-database-restart.ts finds a server.
import "iii-effect/private";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";

import { PgClient } from "@effect/sql-pg";
import { Cause, Clock, Effect, Exit, Layer, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { waitFor } from "iii-effect";
import {
  acquire,
  createLeaseTable,
  fenced,
} from "iii-effect-adapters/generation";
import type { Generation } from "iii-effect-adapters/generation";
import { PrivateSqlError } from "iii-effect-adapters/private-sql";
import { bucketTime, quarter } from "ledger/contracts";
import { day, initialize, LedgerError } from "ledger/ingest";

import { usageMaintenance } from "../src/team/managed-recovery.ts";
import { openOutbox } from "../src/team/outbox.ts";
import { initializeUsageStorage } from "../src/team/usage-storage.ts";
import type { UsageTrouble } from "../src/team/usage-trouble.ts";
import { InvalidAttempt } from "../src/team/usage-turn.ts";
import { writerDatabase } from "../src/team/writer-database.ts";
import { disposableServer } from "./live-database-restart.ts";

const supervisorGuide = new URL(
  "../../../examples/pool-runtime/managed/supervisor.md",
  import.meta.url
);
const patient = { within: "50 seconds" } as const;
const directory = { directoryRevision: 1, directoryHistory: "a".repeat(64) };
const usage = {
  input: 7,
  output: 2,
  cacheRead: null,
  cacheWrite: null,
  firstTokenMs: null,
  generationMs: null,
  failed: false,
};

const session = (port: number, database: string) =>
  PgClient.layer({
    host: "127.0.0.1",
    database,
    username: "postgres",
    password: Redacted.make("unused"),
    port,
    connectTimeout: "3 seconds",
    maxConnections: 1,
  });

type Sql = SqlClient.SqlClient;
type Change = (sql: Sql, opening: number) => Effect.Effect<unknown, unknown>;
interface Kind {
  readonly name: string;
  readonly trouble: UsageTrouble;
  /** Damaged before the quarter after the first one closes. */
  readonly closes?: true;
  readonly harm: Change;
  readonly repair: Change;
}

const refuse: Change = (sql) =>
  sql`CREATE FUNCTION refuse() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE insufficient_privilege; END $$`.pipe(
    Effect.andThen(sql`CREATE TRIGGER refuse BEFORE DELETE ON gateway_outbox
      FOR EACH STATEMENT EXECUTE FUNCTION refuse()`)
  );
const kinds: readonly Kind[] = [
  {
    name: "cursor_moved",
    trouble: "usage_quarter",
    closes: true,
    harm: (sql) =>
      sql`UPDATE gateway_usage_progress SET next_bucket=next_bucket+${quarter}::bigint`,
    repair: (sql) =>
      sql`UPDATE gateway_usage_progress SET next_bucket=next_bucket-${quarter}::bigint`,
  },
  {
    name: "certificate_by_hand",
    trouble: "usage_quarter",
    closes: true,
    harm: (sql, opening) =>
      sql`INSERT INTO ledger_intervals(bucket,certificate,cells) VALUES (${opening + quarter}::bigint,'{}','[]')`,
    repair: (sql) => sql`DELETE FROM ledger_intervals WHERE certificate='{}'`,
  },
  {
    name: "unreadable_row",
    trouble: "usage_record",
    harm: (sql, opening) =>
      sql`INSERT INTO gateway_outbox(delivery,bucket,turn,ready) VALUES (${randomUUID()}::uuid,${opening}::bigint,'{"kind":"made up"}',true)`,
    repair: (sql) =>
      sql`DELETE FROM gateway_outbox WHERE turn->>'kind'='made up'`,
  },
  {
    name: "same_delivery_other_contents",
    trouble: "usage_record",
    harm: (sql) =>
      sql`INSERT INTO gateway_outbox(delivery,bucket,turn,ready)
        SELECT delivery,bucket,jsonb_set(turn,'{model}','"other"'),true FROM ledger_attempts LIMIT 1`,
    repair: (sql) =>
      sql`DELETE FROM gateway_outbox WHERE turn->>'model'='other'`,
  },
  {
    name: "missing_right",
    trouble: "usage_database",
    harm: refuse,
    repair: (sql) => sql`DROP TRIGGER refuse ON gateway_outbox`,
  },
  {
    // Longer than a statement waits for a lock.
    name: "locked_table",
    trouble: "usage_database",
    harm: (sql) =>
      sql`BEGIN`.pipe(
        Effect.andThen(sql`LOCK TABLE gateway_outbox IN ACCESS EXCLUSIVE MODE`)
      ),
    repair: (sql) => sql`COMMIT`,
  },
];

const describe = (cause: Cause.Cause<unknown>) =>
  cause.reasons
    .map((one) => {
      if (!Cause.isFailReason(one)) {
        return one._tag;
      }
      const { error } = one;
      if (error instanceof PrivateSqlError || error instanceof LedgerError) {
        return `${error._tag}(${error.reason})`;
      }
      return error instanceof InvalidAttempt ? error._tag : "another error";
    })
    .join("+");

interface Said {
  trouble: UsageTrouble | undefined;
}

// One writer's passes, and what each failed one said.
const serve = (token: Generation) =>
  Effect.gen(function* startWriter() {
    const writer = yield* openOutbox(token);
    const failures: { readonly why: string }[] = [];
    const heard = <A, E, R>(step: Effect.Effect<A, E, R>) =>
      Effect.onExit(step, (exit) =>
        Effect.sync(() => {
          if (Exit.isFailure(exit)) {
            failures.push({ why: describe(exit.cause) });
          }
        })
      );
    const now: Said = { trouble: undefined };
    const { ledger, tick } = usageMaintenance(
      {
        ...writer,
        flush: heard(writer.flush),
        certify: heard(writer.certify),
      },
      undefined,
      undefined,
      undefined,
      (trouble) => {
        now.trouble = trouble;
      }
    );
    yield* Effect.forkScoped(tick);
    return { failures, ledger, now, writer };
  });

type Writer = Effect.Success<ReturnType<typeof openOutbox>>;
const answer = (token: Generation, writer: Writer) =>
  Effect.gen(function* bookOne() {
    const id = randomUUID();
    const ticket = { id, provider: "lab", model: "tiny", peakStreams: 1 };
    yield* fenced(token, writer.begin(ticket, "blue", id, 0, directory));
    yield* fenced(token, writer.finish(id, "ok", usage, "terminal", id));
  });

const prove = (kind: Kind, port: number) =>
  Effect.gen(function* oneKind() {
    const admin = yield* SqlClient.SqlClient.pipe(
      Effect.provideContext(yield* Layer.build(session(port, "postgres")))
    );
    yield* waitFor(
      "the database answers",
      admin`SELECT 1`.pipe(Effect.isSuccess),
      patient
    );
    yield* admin`CREATE DATABASE ${admin(kind.name)}`;
    const direct = yield* SqlClient.SqlClient.pipe(
      Effect.provideContext(yield* Layer.build(session(port, kind.name)))
    );
    yield* direct`CREATE SCHEMA fixture`;
    yield* direct`CREATE TABLE fixture.shift (ms bigint)`;
    yield* direct`INSERT INTO fixture.shift VALUES (0)`;
    yield* direct`CREATE FUNCTION fixture.clock_timestamp() RETURNS timestamptz LANGUAGE sql VOLATILE AS
      'SELECT pg_catalog.clock_timestamp() + ms * interval ''1 millisecond'' FROM fixture.shift'`;
    yield* direct`ALTER DATABASE ${direct(kind.name)} SET search_path TO public, fixture, pg_catalog`;
    const real = yield* Clock.Clock;
    let shift = 0;
    const now = () => Date.now() + shift;
    const shifted: Clock.Clock = {
      currentTimeMillisUnsafe: now,
      currentTimeMillis: Effect.sync(now),
      currentTimeNanosUnsafe: () => BigInt(now()) * 1_000_000n,
      currentTimeNanos: Effect.sync(() => BigInt(now()) * 1_000_000n),
      monotonicTimeNanosUnsafe: () => real.monotonicTimeNanosUnsafe(),
      monotonicTimeNanos: real.monotonicTimeNanos,
      sleep: (duration) => real.sleep(duration),
    };
    const at = (millis: number) =>
      Effect.suspend(() => {
        shift = millis - Date.now();
        return direct`UPDATE fixture.shift SET ms=${shift}`;
      });

    yield* Effect.gen(function* repairIt() {
      const sql = yield* SqlClient.SqlClient;
      const opening = bucketTime(Date.now()) + quarter;
      yield* at(opening + 60_000);
      yield* createLeaseTable;
      yield* initialize;
      yield* initializeUsageStorage;
      const token = yield* acquire("example", randomUUID(), day);
      const first = yield* serve(token);
      yield* waitFor("healthy at first", () => first.ledger.healthy, patient);
      const booked = sql`SELECT delivery::text FROM ledger_attempts`;
      const count = (wanted: number) =>
        booked.pipe(
          Effect.orDie,
          Effect.map((rows) => rows.length === wanted)
        );
      yield* answer(token, first.writer);
      yield* waitFor("booked", count(1), patient);
      yield* kind.harm(direct, opening);
      if (kind.closes) {
        yield* at(opening + 2 * quarter + 1000);
      }
      yield* waitFor(
        "two failed passes",
        () => first.failures.length >= 2,
        patient
      );
      assert.equal(first.ledger.healthy, false);
      const why = first.failures.map((one) => one.why).join(", ");
      yield* waitFor(
        "it says what to repair",
        () => first.now.trouble === kind.trouble,
        patient
      );
      if (kind.name === "locked_table") {
        // The query of the supervisor guide names who holds the lock.
        const guide = yield* Effect.promise(
          async () => await readFile(supervisorGuide, "utf-8")
        );
        const query = /SELECT DISTINCT holder\.[^;]+/u.exec(guide)?.[0] ?? "";
        const [me] = yield* direct<{
          pid: number;
        }>`SELECT pg_backend_pid() AS pid`;
        yield* waitFor(
          "the guide's query finds the lock",
          admin.unsafe<{ pid: number }>(query).pipe(
            Effect.orDie,
            Effect.map((rows) => rows.some((row) => row.pid === me?.pid))
          ),
          patient
        );
      }
      yield* kind.repair(direct, opening);
      const repaired = performance.now();
      yield* waitFor("the same writer", () => first.ledger.healthy, patient);
      const ms = Math.round(performance.now() - repaired);
      assert.equal(first.now.trouble, undefined);
      // It also books what comes now, and closes each quarter once.
      yield* answer(token, first.writer);
      yield* waitFor("booked again", count(2), patient);
      if (!kind.closes) {
        yield* at(opening + 2 * quarter + 1000);
      }
      const closed = sql`SELECT ((next_bucket-${opening}::bigint)/${quarter}::bigint)::int AS next,
        (SELECT json_agg(((bucket-${opening}::bigint)/${quarter}::bigint)::int ORDER BY bucket)
          FROM ledger_intervals) AS sealed FROM gateway_usage_progress`;
      yield* waitFor(
        "the quarter closes",
        closed.pipe(
          Effect.orDie,
          Effect.map(([row]) => row?.next === 2)
        ),
        patient
      );
      assert.deepEqual(yield* closed, [{ next: 2, sealed: [1] }], kind.name);
      assert.equal((yield* booked).length, 2);
      console.log(
        `PASS ${kind.name}: serves ${ms} ms after the repair, was: ${why}`
      );
    }).pipe(
      Effect.scoped,
      Effect.provide(
        writerDatabase(
          Redacted.make(`postgres://postgres@127.0.0.1:${port}/${kind.name}`)
        )
      ),
      Effect.provideService(Clock.Clock, shifted)
    );
  }).pipe(Effect.scoped);

export const proveLedgerRepairs = async () => {
  const disposable = await disposableServer();
  if (!disposable) {
    return;
  }
  const { port, server } = disposable;
  try {
    await Effect.runPromise(
      Effect.forEach(kinds, (kind) => prove(kind, port), {
        concurrency: "unbounded",
        discard: true,
      })
    );
  } finally {
    await server.remove();
  }
};

if (import.meta.main) {
  await proveLedgerRepairs();
}
