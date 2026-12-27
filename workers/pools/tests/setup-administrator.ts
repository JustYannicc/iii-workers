// Many vendors give no superuser. Set up, back up, check and restore a pool
// with an administrator who has only CREATEROLE and CREATEDB, on two real
// clusters, and refuse every other way into the restore login.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { acquire, release } from "iii-effect-adapters/generation";

import { accountAudit } from "../../gateway/src/proxy/account-audit.ts";
import { openOutbox } from "../../gateway/src/team/outbox.ts";
import {
  query,
  sqlRuntime,
  startCluster,
} from "../../gateway/tests/acceptance/managed/pg.ts";
import { enableFile, readerFile, restoreCommand } from "./restore-command.ts";
import { startSource } from "./restore-source.ts";
import { passwords, prepare } from "./setup-logins.ts";

const quarter = 900_000;
const administrator = "administrator";

// Everything a restore has to bring back besides the rows: owners, rights
// down to single columns, and the database's own settings.
const rights = `
  WITH spaces AS (SELECT * FROM pg_namespace
    WHERE nspname IN ('public','pool_access','pool_watch')),
  owned AS (
    SELECT 'database' AS item, datdba AS owner, datacl AS acl
      FROM pg_database WHERE datname=current_database()
    UNION ALL SELECT 'schema '||nspname, nspowner, nspacl FROM spaces
    UNION ALL SELECT c.relkind::text||' '||s.nspname||'.'||c.relname, c.relowner, c.relacl
      FROM pg_class c JOIN spaces s ON s.oid=c.relnamespace
    UNION ALL SELECT 'column '||s.nspname||'.'||c.relname||'.'||a.attname, c.relowner, a.attacl
      FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN spaces s ON s.oid=c.relnamespace
      WHERE a.attacl IS NOT NULL)
  SELECT item||' '||owner::regrole||' '||coalesce((SELECT string_agg(
      grantor::regrole||'>'||grantee::regrole||':'||privilege_type||':'||is_grantable, ' '
      ORDER BY grantor::regrole::text, grantee::regrole::text, privilege_type)
    FROM aclexplode(acl)), 'default') AS entry FROM owned
  UNION ALL SELECT 'setting '||setconfig::text FROM pg_db_role_setting
    WHERE setdatabase=(SELECT oid FROM pg_database WHERE datname=current_database())
  ORDER BY entry`;

// Only a superuser can keep a password out of the statement log.
const createAdministrator = (password: string) =>
  Effect.gen(function* createLogin() {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`SET log_statement='none'`;
    yield* sql`SET log_min_error_statement='panic'`;
    yield* sql.unsafe(
      `CREATE ROLE ${administrator} LOGIN CREATEROLE CREATEDB PASSWORD '${password}'`
    );
    yield* sql.unsafe(
      `GRANT SET ON PARAMETER log_statement, log_min_error_statement TO ${administrator}`
    );
  });

const start = async (
  pgBin: string,
  dir: string,
  password: string,
  readerPassword: string
) => {
  mkdirSync(dir, { mode: 0o700 });
  const cluster = await startCluster({
    pgBin,
    dataDir: path.join(dir, "pg"),
    logFile: path.join(dir, "pg.log"),
  });
  try {
    const root = async (text: string, database = "postgres") => {
      const runtime = sqlRuntime(cluster, database);
      try {
        return await query<{ entry: string }>(runtime, text);
      } finally {
        await runtime.dispose();
      }
    };
    const runtime = sqlRuntime(cluster, "postgres");
    try {
      await runtime.runPromise(
        SqlClient.SqlClient.use((sql) =>
          sql.withTransaction(createAdministrator(password))
        )
      );
    } finally {
      await runtime.dispose();
    }
    // Nothing to clean up: the whole cluster goes after the test.
    const db = await prepare(
      cluster.port,
      administrator,
      password,
      dir,
      new AsyncDisposableStack()
    );
    await db.run(
      administrator,
      Effect.gen(function* createReader() {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`SET log_statement='none'`;
        yield* sql.unsafe(
          `CREATE ROLE pool_restore NOLOGIN PASSWORD '${readerPassword}'`
        );
      })
    );
    const admin = async (text: string, database = "postgres") =>
      await db.query<{ entry: string }>(administrator, text, database);
    // The client programs a person uses, as the person would call them.
    const client = (program: string, args: string[], user = administrator) =>
      execFileSync(path.join(pgBin, program), args, {
        encoding: "utf-8",
        env: {
          PATH: process.env.PATH,
          PGHOST: "127.0.0.1",
          PGPORT: String(cluster.port),
          PGUSER: user,
          PGPASSWORD: user === administrator ? password : cluster.password,
        },
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 60_000,
      });
    return { admin, client, cluster, db, root };
  } catch (error) {
    cluster.stop();
    throw error;
  }
};
type Side = Awaited<ReturnType<typeof start>>;

const openReader = async ({ admin, client }: Side) => {
  await admin("ALTER ROLE pool_restore NOLOGIN");
  for (const file of [readerFile, enableFile]) {
    client("psql", [
      "-X",
      "-v",
      "ON_ERROR_STOP=1",
      "-d",
      "managed",
      "-f",
      file,
    ]);
  }
};

// What the guide has an administrator look up once the pool runs.
const lookups = async ({ admin }: Side) => {
  const statements = [
    "SELECT count(*) FROM gateway_route_state",
    "SELECT count(*) FROM pool_leases",
    "SELECT count(*) FROM watch_readings",
    "SELECT count(*) FROM pool_watch.watch_incidents",
    "SELECT count(*) FROM pool_access.access_directory",
    "SELECT count(*) FROM pool_access.access_audit",
    "SELECT count(*) FROM pool_account_audit",
    "UPDATE pool_account_audit SET outcome=outcome WHERE false",
  ];
  await Promise.all(
    statements.map(async (statement) => await admin(statement, "managed"))
  );
};

const stoppedSource = async (dir: string, side: Side) => {
  const { admin, db } = side;
  const token = await startSource(dir, db);
  await db.run("pool_writer", openOutbox(token, true));
  await lookups(side);
  const [cursor] = await db.query<{ first: number }>(
    "pool_writer",
    "SELECT first_bucket::float8 AS first FROM gateway_usage_progress"
  );
  assert.ok(cursor);
  await db.run("pool_writer", release(token));
  // The lease ends within a millisecond, the fence counts whole ones.
  const [lease] = await db.query<{ ended: number }>(
    "pool_owner",
    "SELECT ceil(extract(epoch FROM expires_at)*1000)::float8 AS ended FROM pool_leases"
  );
  assert.ok(lease);
  const fencedAtMs = Math.max(Date.now(), lease.ended);
  const firstBucket = Math.floor(fencedAtMs / quarter) * quarter - quarter;
  await admin(
    `INSERT INTO ledger_intervals SELECT at_ms,jsonb_build_object('bucket',at_ms),'[]'
      FROM generate_series(${firstBucket}::bigint,${fencedAtMs - quarter},${quarter}) at_ms`,
    "managed"
  );
  return { fencedAtMs, firstBucket, restartFrom: cursor.first };
};

type Attempt = (failed?: string) => void;

// Each row gives somebody more than PostgreSQL's own ADMIN for the creator,
// or gives exactly that to somebody who does not administer the pool.
const refusals = async ({ admin, root }: Side, attempt: Attempt) => {
  await admin("CREATE ROLE stranger LOGIN");
  await root("CREATE SCHEMA hidden", "managed");
  const adminOnly = "WITH ADMIN TRUE, INHERIT FALSE, SET FALSE";
  const owners = "pool_owner, pool_writer, pool_access, pool_watch";
  const cases = [
    [
      admin,
      "GRANT pool_restore TO CURRENT_USER WITH INHERIT FALSE, SET TRUE",
      "holders",
      "REVOKE pool_restore FROM CURRENT_USER",
    ],
    [
      admin,
      "GRANT pool_restore TO CURRENT_USER WITH INHERIT TRUE, SET FALSE",
      "holders",
      "REVOKE pool_restore FROM CURRENT_USER",
    ],
    // The creator's own row, widened by a superuser.
    [
      root,
      `GRANT pool_restore TO ${administrator} WITH SET TRUE`,
      "holders",
      `GRANT pool_restore TO ${administrator} WITH SET FALSE`,
    ],
    [
      root,
      `GRANT pool_restore TO ${administrator} WITH INHERIT TRUE`,
      "holders",
      `GRANT pool_restore TO ${administrator} WITH INHERIT FALSE`,
    ],
    [
      admin,
      `GRANT pool_restore TO stranger ${adminOnly}`,
      "holders,owners",
      "REVOKE pool_restore FROM stranger",
    ],
    [
      root,
      `GRANT pool_restore TO stranger ${adminOnly}`,
      "owners",
      "REVOKE pool_restore FROM stranger",
    ],
    [
      admin,
      "GRANT stranger TO pool_restore",
      "memberships",
      "REVOKE stranger FROM pool_restore",
    ],
    [
      root,
      "ALTER ROLE pool_access SUPERUSER",
      "owners",
      "ALTER ROLE pool_access NOSUPERUSER",
    ],
    [
      root,
      "GRANT SELECT ON pg_authid TO pool_restore",
      "owners",
      "REVOKE SELECT ON pg_authid FROM pool_restore",
    ],
    [
      root,
      "GRANT SELECT(rolname) ON pg_authid TO pool_restore",
      "owners",
      "REVOKE SELECT(rolname) ON pg_authid FROM pool_restore",
    ],
    // PUBLIC can read this one except for its connection strings.
    [
      root,
      "GRANT SELECT ON pg_subscription TO pool_restore",
      "owners",
      "REVOKE SELECT ON pg_subscription FROM pool_restore",
    ],
    [
      root,
      "GRANT EXECUTE ON FUNCTION pg_read_file(text) TO pool_restore",
      "owners",
      "REVOKE EXECUTE ON FUNCTION pg_read_file(text) FROM pool_restore",
    ],
    [
      root,
      "GRANT USAGE ON SCHEMA hidden TO pool_restore",
      "owners",
      "REVOKE USAGE ON SCHEMA hidden FROM pool_restore",
    ],
    [
      admin,
      "ALTER ROLE pool_restore CREATEDB",
      "attributes",
      "ALTER ROLE pool_restore NOCREATEDB",
    ],
    [
      admin,
      "GRANT INSERT ON pool_leases TO pool_restore",
      "rights",
      "REVOKE INSERT ON pool_leases FROM pool_restore",
    ],
  ] as const;
  await Effect.runPromise(
    Effect.forEach(
      cases,
      ([as, change, failed, undo]) =>
        Effect.promise(async () => {
          await as(change, "managed");
          attempt(failed);
          await as(undo, "managed");
        }),
      { concurrency: 1, discard: true }
    )
  );
  // Somebody else's database on the same server.
  await root("CREATE DATABASE other");
  await root("CREATE TABLE secret(id int)", "other");
  await root("GRANT SELECT ON secret TO pool_restore", "other");
  attempt("owners");
  await root("DROP DATABASE other");
  // The pool owner's database, but not the pool owner's table or schema.
  await root("CREATE DATABASE other OWNER pool_owner");
  await root("GRANT USAGE ON SCHEMA public TO pool_restore", "other");
  attempt();
  await root("GRANT SELECT ON pg_authid TO pool_restore", "other");
  attempt("owners");
  await root("REVOKE SELECT ON pg_authid FROM pool_restore", "other");
  await root("GRANT CREATE ON SCHEMA pg_catalog TO pool_restore", "other");
  attempt("owners");
  await root("DROP DATABASE other");
  // The same row is fine for a second administrator of every owner, and
  // stops being fine with the first owner taken away.
  await root(`GRANT pool_restore TO stranger ${adminOnly}`);
  await admin(`GRANT ${owners} TO stranger ${adminOnly}`);
  attempt();
  await admin("REVOKE pool_watch FROM stranger");
  attempt("owners");
  await root("REVOKE pool_restore FROM stranger");
  await root("DROP SCHEMA hidden", "managed");
};

// ADMIN alone cannot end a session. The rights last one transaction and
// leave no membership behind.
const endReader = async ({ admin, db }: Side, password: string) => {
  passwords.set("pool_restore", password);
  const terminate =
    "SELECT pg_terminate_backend(pid, 5000) AS ended FROM pg_stat_activity WHERE usename='pool_restore'";
  const refused = Effect.flip(
    SqlClient.SqlClient.use((sql) => sql.unsafe(terminate))
  );
  const end = SqlClient.SqlClient.use((sql) =>
    sql.withTransaction(
      Effect.gen(function* endSessions() {
        yield* sql`GRANT pool_restore TO CURRENT_USER WITH INHERIT TRUE, SET FALSE`;
        const sessions = yield* sql.unsafe(terminate);
        yield* sql`REVOKE pool_restore FROM CURRENT_USER`;
        return sessions;
      })
    )
  );
  const session = SqlClient.SqlClient.use((sql) =>
    sql.withTransaction(
      Effect.gen(function* leftover() {
        yield* sql`SELECT 1`;
        yield* Effect.promise(async () => {
          await admin("ALTER ROLE pool_restore NOLOGIN");
          const error = await db.run(administrator, refused);
          assert.equal(error.reason._tag, "AuthorizationError");
          assert.deepEqual(await db.run(administrator, end), [{ ended: true }]);
        });
        yield* sql`SELECT 1`;
      })
    )
  );
  await assert.rejects(db.run("pool_restore", session, "managed"));
  // The session ended, and so did the rights to end it.
  assert.deepEqual(
    await admin(`SELECT member::regrole||' '||admin_option||' '||inherit_option||' '||set_option AS entry
      FROM pg_auth_members WHERE roleid='pool_restore'::regrole`),
    [{ entry: `${administrator} true false false` }]
  );
  passwords.delete("pool_restore");
};

const restore = ({ client }: Side, dump: string) => {
  const entries = client("pg_restore", ["--list", "--create", dump]).split(
    "\n"
  );
  // The database, the schemas and their rights come first: without a
  // superuser a table's new owner needs CREATE in its schema.
  const list = (name: string, first: boolean) => {
    const file = path.join(path.dirname(dump), name);
    writeFileSync(
      file,
      entries.filter((line) => line.includes(" - ") === first).join("\n")
    );
    return ["-L", file, dump];
  };
  client("pg_restore", [
    "--exit-on-error",
    "--create",
    "-d",
    "postgres",
    ...list("first.list", true),
  ]);
  client("pg_restore", [
    "--exit-on-error",
    "-d",
    "managed",
    ...list("rest.list", false),
  ]);
};

const drill = async (dir: string, source: Side, target: Side, pass: string) => {
  const work = path.join(dir, "source");
  const command = restoreCommand(work, pass);
  const point = await stoppedSource(work, source);
  command.policy(point.firstBucket, point.restartFrom);
  const at = (side: Side) => ({
    port: side.cluster.port,
    database: "managed",
    fencedAtMs: point.fencedAtMs,
  });
  await openReader(source);
  const capture = (failed?: string) => {
    rmSync(command.file("EVIDENCE"), { force: true });
    command.run(
      "capture",
      at(source),
      failed === undefined
        ? undefined
        : `unsafe_reader_or_database\nreader failed=${failed}`
    );
  };
  await refusals(source, capture);
  capture();
  await endReader(source, pass);
  const dump = path.join(work, "managed.dump");
  source.client("pg_dump", ["-Fc", "-f", dump, "managed"]);
  const expected = await source.root(rights, "managed");
  const same = async (step: string) => {
    assert.deepEqual(await target.root(rights, "managed"), expected, step);
  };

  await target.admin("DROP DATABASE managed");
  target.client("pg_restore", ["--create", "-d", "postgres", dump], "proof");
  await same("restored by a superuser");
  await target.admin("DROP DATABASE managed");
  restore(target, dump);
  await same("restored by the administrator");
  // A repeated restore deletes nothing. It fails without a change while the
  // database is there. The one set aside may stay during the check.
  assert.throws(() => {
    restore(target, dump);
  }, /database "managed" already exists/u);
  await same("refused to restore over it");
  await target.admin("ALTER DATABASE managed RENAME TO managed_set_aside");
  restore(target, dump);
  await same("restored a second time");
  console.log("Owners and rights are the same with and without a superuser.");

  await openReader(target);
  command.run("check", at(target));
  // startSource left the pool's name and alias key in the environment.
  execFileSync(
    process.execPath,
    [path.join(import.meta.dirname, "../src/setup/database.ts"), "init"],
    {
      env: {
        POOL_NAME: process.env.POOL_NAME,
        POOL_WATCH_ALIAS_FILE: process.env.POOL_WATCH_ALIAS_FILE,
        POOL_DATABASE_URL_FILE: path.join(dir, "target", "pool_owner"),
      },
      timeout: 30_000,
    }
  );
  await same("after init");
  command.run("check", at(target));
  await target.admin("ALTER ROLE pool_restore NOLOGIN");
  await target.db.run(
    "pool_writer",
    Effect.gen(function* serveAgain() {
      const token = yield* acquire("example", randomUUID(), 60_000);
      yield* accountAudit(token);
      yield* openOutbox(token, true);
      yield* release(token);
    })
  );
  await lookups(target);
  console.log("The restored pool serves again.");
};

export const checkAdministrator = async (pgBin: string, parent: string) => {
  const dir = path.join(parent, "administrator");
  mkdirSync(dir, { mode: 0o700 });
  const password = randomBytes(24).toString("hex");
  const readerPassword = randomBytes(24).toString("hex");
  const source = await start(
    pgBin,
    path.join(dir, "source"),
    password,
    readerPassword
  );
  try {
    const target = await start(
      pgBin,
      path.join(dir, "target"),
      password,
      readerPassword
    );
    try {
      await drill(dir, source, target, readerPassword);
      for (const { cluster } of [source, target]) {
        const log = cluster.log();
        for (const secret of [
          password,
          readerPassword,
          ...passwords.values(),
        ]) {
          assert.equal(log.includes(secret), false);
        }
      }
    } finally {
      target.cluster.stop();
    }
  } finally {
    source.cluster.stop();
  }
};
