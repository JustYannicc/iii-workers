// A managed pool's database in memory, set up by the real setup command's own steps, with one
// session that changes login between uses. Times come from one test clock, in the database too,
// so quarters and weeks can pass. PGlite cannot show lock waits between two connections.
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Duplex } from "node:stream";

import { PgClient } from "@effect/sql-pg";
import { PGlite } from "@electric-sql/pglite";
import { Clock, Effect, References } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { afterAll, onTestFinished } from "vitest";

// Loaded first: a release that cannot be loaded leaves no folder of this file behind.
import "./release.ts";

export const pool = "example";
const logins = [
  "pool_owner",
  "pool_writer",
  "pool_access",
  "pool_watch",
  "pool_ledger",
  "pool_tools",
  "pool_sampler",
] as const;
export type Login = (typeof logins)[number];

const folder = mkdtempSync(path.join(tmpdir(), "pool-stores-"));
afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});
export const file = (name: string) => path.join(folder, name);
writeFileSync(file("alias"), randomBytes(32), { mode: 0o600 });
process.env.POOL_NAME = pool;
process.env.POOL_WATCH_ALIAS_FILE = file("alias");

// AuthenticationOk and ReadyForQuery for the session that is already open.
const opened = Buffer.from([82, 0, 0, 0, 8, 0, 0, 0, 0, 90, 0, 0, 0, 5, 73]);
const terminate = 88;
const wire = (db: PGlite) => {
  let started = false;
  const stream = new Duplex({
    read() {
      /* A query's write supplies its answer. */
    },
    write(chunk: Buffer, _encoding, done) {
      if (!started) {
        started = true;
        stream.push(opened);
      } else if (chunk[0] !== terminate) {
        stream.push(Buffer.from(db.execProtocolRawSync(chunk)));
      }
      done();
    },
  });
  return stream;
};

const clock = Effect.runSync(Effect.scoped(TestClock.make()));
export const start = Date.parse("2026-03-02T09:00:00Z");

const template = async () => {
  const db = await PGlite.create();
  await db.exec(`
    ${logins.map((role) => `CREATE ROLE ${role} LOGIN;`).join("\n")}
    ALTER DATABASE postgres OWNER TO pool_owner;
    ALTER FUNCTION pg_catalog.clock_timestamp() RENAME TO real_clock_timestamp;
    ALTER FUNCTION pg_catalog.statement_timestamp() RENAME TO real_statement_timestamp;
    ${["clock", "statement"]
      .map(
        (name) => `CREATE FUNCTION pg_catalog.${name}_timestamp()
          RETURNS timestamptz LANGUAGE sql VOLATILE PARALLEL SAFE
          AS 'SELECT to_timestamp(current_setting(''fixture.millis'')::float8 / 1000)';`
      )
      .join("\n")}`);
  return db;
};
let prepared: Promise<PGlite> | undefined;
const blank = async () => {
  prepared ??= template();
  return await prepared;
};

const session = (db: PGlite, from: number) => {
  let now = from;
  const as = async <A, E>(
    login: Login | "postgres",
    effect: Effect.Effect<A, E, SqlClient.SqlClient>
  ) => {
    await db.exec(`SET SESSION AUTHORIZATION postgres; DISCARD TEMP;
      SET SESSION AUTHORIZATION ${login};
      SET search_path = "$user", public;
      SET fixture.millis = '${now}';`);
    await Effect.runPromise(clock.setTime(now));
    return await Effect.runPromise(
      effect.pipe(
        Effect.provideService(Clock.Clock, clock),
        Effect.provideService(References.CurrentLoggers, new Set()),
        Effect.provide(
          PgClient.layer({
            stream: () => wire(db),
            ssl: false,
            minConnections: 1,
            maxConnections: 1,
          })
        )
      )
    );
  };
  return {
    as,
    /** Moves the time the next login and the code under test see. */
    at: (time: number) => {
      now = time;
    },
    /** The same inside a session that goes on. */
    pass: (time: number) =>
      SqlClient.SqlClient.use((sql) => {
        now = time;
        return sql`SELECT set_config('fixture.millis',${String(time)},false)`;
      }).pipe(Effect.andThen(clock.setTime(time))),
    now: () => now,
    query: async <A>(text: string) => {
      await db.exec("SET SESSION AUTHORIZATION postgres");
      const { rows } = await db.query<A>(text);
      return rows;
    },
  };
};
export type Database = ReturnType<typeof session>;

// PGlite's clone answers the interface; the wire needs the class's synchronous call.
const copy = async (base: PGlite) => {
  const db = await base.clone();
  if (!(db instanceof PGlite)) {
    throw new TypeError("PGlite cloned something else");
  }
  return db;
};

/** A database arranged once and copied for each test that starts from it. */
export const arranged = (arrange: (db: Database) => Promise<void>) => {
  let ready: Promise<{ db: PGlite; now: number }> | undefined;
  const make = async () => {
    const db = await copy(await blank());
    const first = session(db, start);
    await arrange(first);
    await db.exec("SET SESSION AUTHORIZATION postgres");
    return { db, now: first.now() };
  };
  return async () => {
    ready ??= make();
    const { db: base, now } = await ready;
    const db = await copy(base);
    onTestFinished(async () => {
      await db.close();
    });
    return session(db, now);
  };
};
