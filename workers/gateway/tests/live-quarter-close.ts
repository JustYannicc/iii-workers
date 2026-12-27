// A real PostgreSQL crashes at each point of the COMMIT that closes a quarter.
// The writer finds out what was saved and goes on. Runs where
// live-database-restart.ts finds a server.
import "iii-effect/private";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { connect, createServer } from "node:net";

import { PgClient } from "@effect/sql-pg";
import { Clock, Effect, Exit, Fiber, Layer, Redacted, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { waitFor } from "iii-effect";
import {
  acquire,
  createLeaseTable,
  fenced,
  release,
} from "iii-effect-adapters/generation";
import { bucketTime, quarter } from "ledger/contracts";
import { day, initialize } from "ledger/ingest";

import { usageMaintenance } from "../src/team/managed-recovery.ts";
import { openOutbox } from "../src/team/outbox.ts";
import { initializeUsageStorage } from "../src/team/usage-storage.ts";
import { writerDatabase } from "../src/team/writer-database.ts";
import { disposableServer } from "./live-database-restart.ts";
import type { Server } from "./live-database-restart.ts";

/** `inside`: before COMMIT. `unsaved`: COMMIT was sent and is not saved yet.
 * `saved`: it was saved and the answer never arrives. `twice`: neither does
 * the answer to the look that follows. `late`: only the line breaks, and the
 * old session saves its COMMIT while the look already waits for it. */
type Point = "inside" | "unsaved" | "saved" | "twice" | "late";
// The triggers below wait for these locks inside and during the COMMIT.
const locks = { inside: 86, unsaved: 87, late: 87 } as const;

interface Line {
  /** How many of the next COMMIT answers about a close get lost. */
  lose: number;
  lost: number;
  readonly cut: Set<() => void>;
}

// PostgreSQL's notice arrives before the answer to the COMMIT it belongs to.
const relayTo = (port: number, line: Line) =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      const relay = createServer((client) => {
        const database = connect({ host: "127.0.0.1", port });
        let closing = false;
        const end = () => {
          client.destroy();
          database.destroy();
          line.cut.delete(end);
        };
        line.cut.add(end);
        for (const side of [client, database]) {
          side.on("error", end);
          side.on("close", end);
        }
        client.on("data", (bytes: Buffer) => {
          closing ||= bytes.includes("AS next, EXISTS");
          database.write(bytes);
        });
        database.on("data", (bytes: Buffer) => {
          closing ||= bytes.includes("quarter closes");
          if (!(closing && bytes.includes("COMMIT\0"))) {
            client.write(bytes);
            return;
          }
          closing = false;
          if (line.lose === 0) {
            client.write(bytes);
            return;
          }
          line.lose -= 1;
          line.lost += 1;
        });
      });
      relay.listen(0, "127.0.0.1");
      await once(relay, "listening");
      const { port: open } = Schema.decodeUnknownSync(
        Schema.Struct({ port: Schema.Int })
      )(relay.address());
      return { relay, port: open };
    }),
    ({ relay }) => Effect.sync(() => relay.close())
  );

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
const answering = SqlClient.SqlClient.use((sql) => sql`SELECT 1`).pipe(
  Effect.isSuccess
);

const prepare = Effect.gen(function* prepareDatabase() {
  const sql = yield* SqlClient.SqlClient;
  yield* waitFor("the database answers", sql`SELECT 1`.pipe(Effect.isSuccess));
  yield* sql`CREATE SCHEMA fixture`;
  yield* sql`CREATE TABLE fixture.shift (ms bigint)`;
  yield* sql`INSERT INTO fixture.shift VALUES (0)`;
  yield* sql`CREATE FUNCTION fixture.clock_timestamp() RETURNS timestamptz LANGUAGE sql VOLATILE AS
    'SELECT pg_catalog.clock_timestamp() + ms * interval ''1 millisecond'' FROM fixture.shift'`;
  yield* sql`ALTER DATABASE postgres SET search_path TO public, fixture, pg_catalog`;
});

const watchCloses = Effect.gen(function* addTriggers() {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE FUNCTION fixture.inside() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN PERFORM pg_advisory_xact_lock_shared(86); RETURN NULL; END $$`;
  yield* sql`CREATE FUNCTION fixture.during() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE NOTICE 'quarter closes'; PERFORM pg_advisory_xact_lock_shared(87); RETURN NULL; END $$`;
  yield* sql`CREATE TRIGGER inside AFTER UPDATE ON gateway_usage_progress
    FOR EACH ROW EXECUTE FUNCTION fixture.inside()`;
  yield* sql`CREATE CONSTRAINT TRIGGER during AFTER UPDATE ON gateway_usage_progress
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fixture.during()`;
});

const crash = async (server: Server) => {
  await server.crash();
  await server.start();
};

const prove = (server: Server, port: number) =>
  Effect.gen(function* closeThroughCrashes() {
    const line: Line = { lose: 0, lost: 0, cut: new Set() };
    const { port: relayed } = yield* relayTo(port, line);
    // A second way in, past the relay, whose one session can hold a lock.
    const direct = yield* Layer.build(oneSession(port));
    yield* prepare.pipe(Effect.provideContext(direct));
    const real = yield* Clock.Clock;
    let shift = 0;
    const shifted: Clock.Clock = {
      currentTimeMillisUnsafe: () => Date.now() + shift,
      currentTimeMillis: Effect.sync(() => Date.now() + shift),
      currentTimeNanosUnsafe: () => BigInt(Date.now() + shift) * 1_000_000n,
      currentTimeNanos: Effect.sync(
        () => BigInt(Date.now() + shift) * 1_000_000n
      ),
      monotonicTimeNanosUnsafe: () => real.monotonicTimeNanosUnsafe(),
      monotonicTimeNanos: real.monotonicTimeNanos,
      sleep: (duration) => real.sleep(duration),
    };
    const at = (millis: number) =>
      Effect.gen(function* setTime() {
        const sql = yield* SqlClient.SqlClient;
        shift = millis - Date.now();
        yield* sql`UPDATE fixture.shift SET ms=${shift}`;
      }).pipe(Effect.provideContext(direct));

    const writing = Effect.gen(function* writeUsage() {
      const sql = yield* SqlClient.SqlClient;
      const opening = bucketTime(Date.now()) + quarter;
      yield* at(opening + 60_000);
      yield* createLeaseTable;
      yield* initialize;
      yield* initializeUsageStorage;
      yield* watchCloses;
      const token = yield* acquire("example", randomUUID(), day);
      const writer = yield* openOutbox(token);
      // How the passes ended: how many failed, and how many went well since.
      const passes = { failed: 0, since: 0 };
      const { drain, ledger, tick } = usageMaintenance({
        ...writer,
        certify: writer.certify.pipe(
          Effect.onExit((exit) =>
            Effect.sync(() => {
              if (Exit.isSuccess(exit)) {
                passes.since += 1;
              } else {
                passes.failed += 1;
                passes.since = 0;
              }
            })
          )
        ),
      });
      const ticking = yield* Effect.forkScoped(tick);
      yield* waitFor("Ledger is healthy", () => ledger.healthy);
      const answers = Effect.gen(function* answerThree() {
        for (let i = 0; i < 3; i += 1) {
          const id = randomUUID();
          const ticket = { id, provider: "lab", model: "tiny", peakStreams: 1 };
          yield* fenced(token, writer.begin(ticket, "blue", id, 0, directory));
          yield* fenced(token, writer.finish(id, "ok", usage, "terminal", id));
        }
      });
      const saved = sql`SELECT (SELECT ((next_bucket-${opening}::bigint)/${quarter}::bigint)::int
          FROM gateway_usage_progress) AS next,
        (SELECT json_agg(((bucket-${opening}::bigint)/${quarter}::bigint)::int ORDER BY bucket)
          FROM ledger_intervals) AS sealed`;

      const strike = (point: Point) =>
        Effect.gen(function* crashNow() {
          if (point === "saved" || point === "twice") {
            const before = line.lost;
            line.lose = 1;
            const close = waitFor(
              "the close loses its answer",
              () => line.lost > before,
              { within: "20 seconds" }
            );
            const crashed = Effect.promise(async () => {
              await crash(server);
            });
            if (point === "saved") {
              return close.pipe(Effect.andThen(crashed));
            }
            // The next look runs on a new connection.
            const look = waitFor(
              "the look loses its answer",
              () => line.lost > before + 1,
              { within: "20 seconds" }
            );
            return close.pipe(
              Effect.andThen(
                Effect.sync(() => {
                  line.lose = 1;
                })
              ),
              Effect.andThen(crashed),
              Effect.andThen(look),
              Effect.andThen(crashed)
            );
          }
          const key = locks[point];
          const other = yield* SqlClient.SqlClient.pipe(
            Effect.provideContext(direct)
          );
          yield* other`SELECT pg_advisory_lock(${key}::bigint)`;
          const waiting = (space: number) =>
            waitFor(
              `${point}: somebody waits for a lock of ${space}`,
              other`SELECT 1 FROM pg_locks WHERE locktype='advisory'
                AND classid=${space}::bigint AND NOT granted`.pipe(
                Effect.orDie,
                Effect.map((rows) => rows.length === 1)
              ),
              { within: "20 seconds" }
            );
          if (point !== "late") {
            return waiting(0).pipe(
              Effect.andThen(
                Effect.promise(async () => {
                  await crash(server);
                })
              )
            );
          }
          const breakLine = Effect.sync(() => {
            for (const end of line.cut) {
              end();
            }
          });
          // The next pass waits for the quarter's own lock, then we let go.
          const letGo = waiting(173_046).pipe(
            Effect.andThen(other`SELECT pg_advisory_unlock(${key}::bigint)`),
            Effect.orDie
          );
          return waiting(0).pipe(
            Effect.andThen(breakLine),
            Effect.andThen(letGo)
          );
        });

      const points = ["inside", "unsaved", "saved", "twice", "late"] as const;
      for (const [index, point] of points.entries()) {
        const own = index + 1;
        yield* at(opening + own * quarter + 60_000);
        yield* answers;
        const { failed } = passes;
        const struck = yield* strike(point);
        yield* at(opening + (own + 1) * quarter + 1000);
        yield* struck;
        const began = performance.now();
        yield* waitFor(
          `${point}: the pass failed`,
          () => passes.failed > failed
        );
        yield* waitFor(
          `${point}: Ledger is healthy again`,
          () => passes.since > 0 && ledger.healthy,
          { within: "20 seconds" }
        );
        const ms = Math.round(performance.now() - began);
        const quarters = Array.from({ length: own }, (_, i) => i + 1);
        assert.deepEqual(
          yield* saved,
          [{ next: own + 1, sealed: quarters }],
          point
        );
        console.log(`PASS quarter closed once, ${point}: healthy in ${ms} ms`);
      }

      // Without the regular passes a planned drain has to find it out, and
      // then still close the idle quarter after it.
      yield* Fiber.interrupt(ticking);
      const last = points.length + 1;
      yield* at(opening + last * quarter + 60_000);
      yield* answers;
      assert.equal(yield* writer.flush, 3);
      const struck = yield* strike("saved");
      yield* at(opening + (last + 1) * quarter + 1000);
      yield* Effect.all([Effect.flip(writer.certify), struck], {
        concurrency: 2,
      });
      yield* waitFor(
        "the database is back",
        answering.pipe(Effect.provideContext(direct))
      );
      yield* at(opening + (last + 2) * quarter + 60_000);
      yield* writer.beginDrain;
      yield* drain;
      const all = Array.from({ length: last + 1 }, (_, i) => i + 1);
      assert.deepEqual(yield* saved, [{ next: last + 2, sealed: all }]);
      yield* release(token);
      yield* openOutbox(yield* acquire("example", randomUUID(), day));
      console.log("PASS a planned drain ends and a successor starts");
    });
    yield* writing.pipe(
      Effect.scoped,
      Effect.provide(
        writerDatabase(
          Redacted.make(`postgres://postgres@127.0.0.1:${relayed}/postgres`)
        )
      ),
      Effect.provideService(Clock.Clock, shifted)
    );
  });

export const proveQuarterCloses = async () => {
  const disposable = await disposableServer();
  if (!disposable) {
    return;
  }
  const { port, server } = disposable;
  try {
    await Effect.runPromise(prove(server, port).pipe(Effect.scoped));
  } finally {
    await server.remove();
  }
};

if (import.meta.main) {
  await proveQuarterCloses();
}
