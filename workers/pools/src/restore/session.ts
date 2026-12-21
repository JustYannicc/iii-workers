import { Data, Effect, Schema, Struct } from "effect";
import { SqlClient } from "effect/sql";

// READ ONLY constrains this transaction. Check the login independently,
// including inherited and column-level authority and worker-owned views.
export const reader = (database: string) =>
  Effect.gen(function* checkReader() {
    const sql = yield* SqlClient.SqlClient;
    const [row] = yield* sql<{ ok: boolean }>`SELECT
      current_database()=${database} AND session_user='pool_restore'
      AND current_user=session_user AND rolcanlogin
      AND rolvaliduntil > clock_timestamp()
      AND rolvaliduntil <= clock_timestamp() + interval '10 minutes'
      AND NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)
      AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member=r.oid OR roleid=r.oid)
      AND NOT EXISTS (SELECT FROM pg_database WHERE datname=current_database() AND datdba=r.oid)
      AND NOT has_database_privilege(current_database(),'CREATE,TEMP')
      AND NOT EXISTS (SELECT FROM pg_namespace WHERE has_schema_privilege(oid,'CREATE') OR nspowner=r.oid)
      AND NOT EXISTS (SELECT FROM pg_class c WHERE c.relowner=r.oid OR
        -- PostgreSQL grants PUBLIC session-local SET through this view.
        (c.oid <> 'pg_catalog.pg_settings'::regclass AND c.relkind IN ('r','p','v','m','f') AND (
          has_table_privilege(c.oid,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')
          OR has_any_column_privilege(c.oid,'INSERT,UPDATE,REFERENCES')))
        OR (c.relkind='S' AND has_sequence_privilege(c.oid,'USAGE,UPDATE')))
      AND NOT EXISTS (SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND p.prosecdef
        AND has_function_privilege(p.oid,'EXECUTE'))
      AND current_setting('transaction_read_only')='on'
      AND current_setting('transaction_isolation')='repeatable read'
      AND current_setting('row_security')='off'
      AND current_setting('server_encoding')='UTF8'
      AND current_setting('server_version_num')::int BETWEEN 180000 AND 189999 AS ok
      FROM pg_roles r WHERE rolname=current_user`;
    if (row?.ok !== true) {
      return yield* Effect.fail("unsafe_reader_or_database");
    }
  });

const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const logins = {
  pool_owner: count,
  pool_writer: count,
  pool_access: count,
  pool_watch: count,
  pool_ledger: count,
  pool_tools: count,
  pool_sampler: count,
};
const observation = Schema.Struct({
  sessions: count,
  ...logins,
  prepared: count,
  now: count,
});
const observed = Schema.is(observation);

export class IsolationHold extends Data.TaggedError("IsolationHold")<{
  phase: "before" | "after";
  counts: typeof observation.Type;
}> {
  line() {
    const { sessions, prepared } = this.counts;
    const fields = [`isolation ${this.phase}`, `sessions=${sessions}`];
    let other = sessions;
    for (const role of Struct.keys(logins)) {
      fields.push(`${role}=${this.counts[role]}`);
      other -= this.counts[role];
    }
    fields.push(`other=${other}`, `prepared=${prepared}`);
    return fields.join(" ");
  }
}

// Count even backends without a visible login. Never fetch session details.
export const isolated = (phase: "before" | "after") =>
  Effect.gen(function* checkIsolation() {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`SELECT pg_stat_clear_snapshot()`;
    const [row] = yield* sql`SELECT
      count(*)::int AS sessions,
      count(*) FILTER (WHERE usename='pool_owner')::int AS pool_owner,
      count(*) FILTER (WHERE usename='pool_writer')::int AS pool_writer,
      count(*) FILTER (WHERE usename='pool_access')::int AS pool_access,
      count(*) FILTER (WHERE usename='pool_watch')::int AS pool_watch,
      count(*) FILTER (WHERE usename='pool_ledger')::int AS pool_ledger,
      count(*) FILTER (WHERE usename='pool_tools')::int AS pool_tools,
      count(*) FILTER (WHERE usename='pool_sampler')::int AS pool_sampler,
      (SELECT count(*)::int FROM pg_prepared_xacts WHERE database=current_database()) AS prepared,
      floor(extract(epoch FROM clock_timestamp())*1000)::float8 AS now
      FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()`;
    if (!observed(row)) {
      return yield* Effect.fail("database_read_failed");
    }
    if (row.sessions || row.prepared) {
      return yield* Effect.fail(new IsolationHold({ phase, counts: row }));
    }
    return row.now;
  });
