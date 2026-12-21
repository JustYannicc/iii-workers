// One disposable PostgreSQL cluster per run: initdb in the run folder, loopback
// TCP only with a password minted for the run (SCRAM), no Unix socket, statement
// logging with bind parameters suppressed (Access counts its directory reads from
// that log). Removed after shutdown and the survivor check.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { PgClient } from "@effect/sql-pg";
import { Effect, ManagedRuntime, Redacted } from "effect";
import { SqlClient } from "effect/sql";

import { freePort } from "../../../../../scripts/engine-process.ts";

export interface ClusterOptions {
  readonly pgBin: string;
  readonly dataDir: string;
  readonly logFile: string;
}

export const startCluster = async (options: ClusterOptions) => {
  const { pgBin, dataDir, logFile } = options;
  const run = (bin: string, args: string[]) =>
    execFileSync(path.join(pgBin, bin), args, {
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 60_000,
      env: { PATH: process.env.PATH, LC_ALL: "C" },
    }).toString("utf-8");
  const port = await freePort([5432]);
  const password = randomBytes(24).toString("hex");
  const pwfile = `${dataDir}.pw`;
  writeFileSync(pwfile, password, { mode: 0o600 });
  try {
    run("initdb", [
      "-D",
      dataDir,
      "-U",
      "proof",
      "--auth=scram-sha-256",
      `--pwfile=${pwfile}`,
      "--locale=C",
      "-E",
      "utf-8",
    ]);
  } finally {
    rmSync(pwfile, { force: true });
  }
  writeFileSync(
    path.join(dataDir, "postgresql.auto.conf"),
    [
      "listen_addresses = '127.0.0.1'",
      "unix_socket_directories = ''",
      `port = ${port}`,
      "fsync = off",
      "log_line_prefix = '%m [%p] %d '",
      "log_statement = 'all'",
      "log_parameter_max_length = 0",
      "log_parameter_max_length_on_error = 0",
      "log_min_duration_statement = -1",
      "",
    ].join("\n")
  );

  const version = run("postgres", ["--version"]).trim();
  const url = (database: string) =>
    `postgresql://proof:${password}@127.0.0.1:${port}/${database}`;
  const stop = () => {
    if (existsSync(path.join(dataDir, "postmaster.pid"))) {
      run("pg_ctl", ["-D", dataDir, "-w", "-t", "30", "stop", "-m", "fast"]);
    }
  };
  try {
    run("pg_ctl", ["-D", dataDir, "-l", logFile, "-w", "-t", "30", "start"]);
  } catch (error) {
    stop();
    throw error;
  }
  return {
    version,
    url,
    stop,
    port,
    password,
    logFile,
    log: () => readFileSync(logFile, "utf-8"),
  };
};
export type Cluster = Awaited<ReturnType<typeof startCluster>>;

// The harness's own reader: plain sql-pg on the same loopback port, outside any worker.
export const sqlRuntime = (cluster: Cluster, database: string) =>
  ManagedRuntime.make(
    PgClient.layer({
      host: "127.0.0.1",
      port: cluster.port,
      username: "proof",
      password: Redacted.make(cluster.password),
      database,
      maxConnections: 2,
    })
  );
export type SqlRuntime = ReturnType<typeof sqlRuntime>;

export const query = async <A extends object>(
  runtime: SqlRuntime,
  text: string,
  params: readonly unknown[] = []
): Promise<readonly A[]> =>
  await runtime.runPromise(
    Effect.gen(function* read() {
      const sql = yield* SqlClient.SqlClient;
      return yield* sql.unsafe<A>(text, params);
    })
  );

// The stand-in for pg_dump, which the native bundle lacks: every user table's rows
// as JSON lines, for the canary scan.
export const dumpTables = async (runtime: SqlRuntime, file: string) => {
  const tables = await query<{ schema: string; name: string }>(
    runtime,
    `SELECT table_schema AS schema, table_name AS name FROM information_schema.tables
     WHERE table_schema NOT IN ('pg_catalog','information_schema') AND table_type='BASE TABLE'
     ORDER BY 1,2`
  );
  const lines: string[] = [];
  await Promise.all(
    tables.map(async ({ schema, name }) => {
      const rows = await query<{ row: unknown }>(
        runtime,
        `SELECT row_to_json(t)::text AS row FROM "${schema}"."${name}" t`
      );
      lines.push(`-- ${schema}.${name} ${rows.length}`);
      for (const { row } of rows) {
        lines.push(String(row));
      }
    })
  );
  writeFileSync(file, `${lines.join("\n")}\n`);
  return tables.length;
};

// One entry per
// non-empty column named like a team, member or group.
export const teamRows = async (runtime: SqlRuntime) => {
  const columns = await query<{ s: string; t: string; c: string }>(
    runtime,
    `SELECT table_schema AS s, table_name AS t, column_name AS c FROM information_schema.columns
     WHERE table_schema NOT IN ('pg_catalog','information_schema')
       AND (column_name ILIKE '%team%' OR column_name ILIKE '%member%' OR column_name ILIKE '%group%')`
  );
  const found: string[] = [];
  await Promise.all(
    columns.map(async ({ s, t, c }) => {
      const [row] = await query<{ n: string }>(
        runtime,
        `SELECT count(*)::text AS n FROM "${s}"."${t}" WHERE "${c}" IS NOT NULL`
      );
      if (Number(row?.n ?? 0) > 0) {
        found.push(`${s}.${t}.${c} has ${row?.n} rows`);
      }
    })
  );
  return { columns: columns.length, found };
};
