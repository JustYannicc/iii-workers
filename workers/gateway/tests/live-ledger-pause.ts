// A real PostgreSQL restarts under the regular passes over the usage records.
// Once it answers again the pool must not wait out its five seconds. Runs where
// live-database-restart.ts finds a server.
import "iii-effect/private";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { PgClient } from "@effect/sql-pg";
import { Effect, Layer, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { waitFor } from "iii-effect";
import {
  acquire,
  createLeaseTable,
  fenced,
} from "iii-effect-adapters/generation";
import { day, initialize } from "ledger/ingest";

import { usageMaintenance } from "../src/team/managed-recovery.ts";
import { openOutbox } from "../src/team/outbox.ts";
import { initializeUsageStorage } from "../src/team/usage-storage.ts";
import { writerDatabase } from "../src/team/writer-database.ts";
import { disposableServer } from "./live-database-restart.ts";
import type { Server } from "./live-database-restart.ts";

// Well below the five seconds and above what a busy machine adds: a question
// asked while the server still starts can take a second to be given up, and the
// next one comes 250 ms later.
const soon = 3000;
const patient = { within: "20 seconds" } as const;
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

// Another way in, which holds locks and sees when the database is back.
const oneSession = (port: number) =>
  PgClient.layer({
    host: "127.0.0.1",
    database: "postgres",
    username: "postgres",
    password: Redacted.make("unused"),
    port,
    connectTimeout: "3 seconds",
    maxConnections: 1,
  });

const prove = (server: Server, port: number) =>
  Effect.gen(function* serveAgain() {
    const sql = yield* SqlClient.SqlClient;
    const other = yield* Layer.build(oneSession(port));
    const direct = yield* SqlClient.SqlClient.pipe(
      Effect.provideContext(other)
    );
    const answering = direct`SELECT 1`.pipe(Effect.isSuccess);
    yield* waitFor("the database answers", answering, patient);
    yield* createLeaseTable;
    yield* initialize;
    yield* initializeUsageStorage;
    const token = yield* acquire("example", randomUUID(), day);
    const writer = yield* openOutbox(token);
    const passes: number[] = [];
    const { ledger, tick } = usageMaintenance({
      ...writer,
      flush: Effect.suspend(() => {
        passes.push(performance.now());
        return writer.flush;
      }),
    });
    yield* Effect.forkScoped(tick);
    const healthy = waitFor("Ledger is healthy", () => ledger.healthy, patient);
    const unhealthy = waitFor("a pass failed", () => !ledger.healthy, patient);
    yield* healthy;
    const late: string[] = [];
    const servesSoon = (name: string, began: number) =>
      Effect.gen(function* measure() {
        yield* healthy;
        const ms = Math.round(performance.now() - began);
        if (ms >= soon) {
          late.push(name);
        }
        const started = passes.flatMap((at) =>
          at >= began ? [Math.round(at - began)] : []
        );
        console.log(
          `${ms < soon ? "PASS" : "LATE"} ${name}: healthy after ${ms} ms, passes began at ${started.join(", ") || "none"}`
        );
      });

    for (const [name, stop] of [
      ["ordinary restart", server.stop],
      ["crash with recovery", server.crash],
    ] as const) {
      yield* Effect.promise(stop);
      yield* unhealthy;
      yield* Effect.promise(server.start);
      yield* waitFor("the database is back", answering, patient);
      yield* servesSoon(name, performance.now());
    }

    // The writer's session ends while Ledger writes, and the database stays.
    // So nobody who asks afterwards finds it away.
    yield* direct`CREATE FUNCTION hold() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN PERFORM pg_advisory_xact_lock_shared(88); RETURN NULL; END $$`;
    yield* direct`CREATE TRIGGER hold AFTER INSERT ON ledger_attempts
      FOR EACH ROW EXECUTE FUNCTION hold()`;
    yield* direct`SELECT pg_advisory_lock(88)`;
    const id = randomUUID();
    const ticket = { id, provider: "lab", model: "tiny", peakStreams: 1 };
    yield* fenced(token, writer.begin(ticket, "blue", id, 0, directory));
    yield* fenced(token, writer.finish(id, "ok", usage, "terminal", id));
    yield* waitFor(
      "Ledger writes",
      direct`SELECT 1 FROM pg_locks WHERE locktype='advisory' AND NOT granted`.pipe(
        Effect.orDie,
        Effect.map((rows) => rows.length === 1)
      ),
      patient
    );
    yield* direct`SELECT pg_terminate_backend(pid) FROM pg_locks
      WHERE locktype='advisory' AND NOT granted`;
    const ended = performance.now();
    yield* direct`SELECT pg_advisory_unlock(88)`;
    yield* waitFor(
      "the answer is delivered",
      direct`SELECT 1 FROM gateway_outbox`.pipe(
        Effect.orDie,
        Effect.map((rows) => rows.length === 0)
      ),
      patient
    );
    yield* servesSoon("a session that ended inside Ledger's insert", ended);
    assert.deepEqual(
      yield* sql`SELECT delivery::text FROM ledger_attempts`,
      [{ delivery: id }],
      "delivered once"
    );

    // PostgreSQL is there and refuses each pass. That is no outage.
    yield* direct`CREATE FUNCTION refuse() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE insufficient_privilege; END $$`;
    yield* direct`CREATE TRIGGER refuse BEFORE DELETE ON gateway_outbox
      FOR EACH STATEMENT EXECUTE FUNCTION refuse()`;
    yield* unhealthy;
    const before = passes.length;
    yield* waitFor(
      "two more passes",
      () => passes.length >= before + 2,
      patient
    );
    const [first = 0, second = 0] = passes.slice(-2);
    const pause = Math.round(second - first);
    assert.ok(pause >= 4900, `a refused pass waits, saw ${pause} ms`);
    console.log(`PASS a refused pass keeps its pause: ${pause} ms`);
    assert.deepEqual(late, [], `the pool serves again within ${soon} ms`);
  });

export const proveLedgerPause = async () => {
  const disposable = await disposableServer();
  if (!disposable) {
    return;
  }
  const { port, server } = disposable;
  try {
    await Effect.runPromise(
      prove(server, port).pipe(
        Effect.scoped,
        Effect.provide(
          writerDatabase(
            Redacted.make(`postgres://postgres@127.0.0.1:${port}/postgres`)
          )
        )
      )
    );
  } finally {
    await server.remove();
  }
};

if (import.meta.main) {
  await proveLedgerPause();
}
