import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import path from "node:path";

import { PgClient } from "@effect/sql-pg";
import { Effect, Redacted } from "effect";
import { SqlClient } from "effect/sql";

const roles = [
  "pool_owner",
  "pool_writer",
  "pool_access",
  "pool_watch",
  "pool_ledger",
  "pool_tools",
  "pool_sampler",
];
export const passwords = new Map(
  roles.map((name) => [name, randomBytes(24).toString("hex")])
);

export const prepare = async (
  port: number,
  username: string,
  password: string,
  dir: string,
  cleanup: AsyncDisposableStack
) => {
  const connect = (role: string, database: string) =>
    PgClient.layer({
      host: "127.0.0.1",
      port,
      username: role,
      password: Redacted.make(passwords.get(role) ?? password),
      database: role === username ? "postgres" : database,
      maxConnections: 1,
    });
  const run = async <A, E>(
    role: string,
    effect: Effect.Effect<A, E, SqlClient.SqlClient>,
    database = "managed"
  ) =>
    await Effect.runPromise(
      effect.pipe(Effect.provide(connect(role, database)))
    );
  const query = async <A extends object = object>(role: string, text: string) =>
    await run(
      role,
      SqlClient.SqlClient.use((sql) => sql.unsafe<A>(text))
    );
  const created: string[] = [];
  cleanup.defer(async () => {
    await Promise.all(
      created.map(async (role) => await query(username, `DROP ROLE ${role}`))
    );
  });
  await run(
    username,
    Effect.gen(function* prepareLogins() {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`SET log_statement = 'none'`;
      yield* sql`SET log_min_error_statement = 'panic'`;
      for (const [role, pass] of passwords) {
        yield* sql.unsafe(`CREATE ROLE ${role} LOGIN PASSWORD '${pass}'`);
        created.push(role);
        writeFileSync(
          path.join(dir, role),
          `postgresql://${role}:${pass}@127.0.0.1:${port}/managed`,
          { mode: 0o600 }
        );
      }
      yield* sql`CREATE DATABASE managed OWNER pool_owner`;
      cleanup.defer(async () => {
        await query(username, "DROP DATABASE managed WITH (FORCE)");
      });
    })
  );
  return { query, run };
};
