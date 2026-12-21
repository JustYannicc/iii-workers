import { Effect } from "effect";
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

export const isolated = Effect.gen(function* checkIsolation() {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`SELECT pg_stat_clear_snapshot()`;
  const [row] = yield* sql<{ ok: boolean; now: number }>`SELECT
    NOT EXISTS (SELECT FROM pg_stat_activity WHERE datname=current_database()
      AND pid<>pg_backend_pid())
    AND NOT EXISTS (SELECT FROM pg_prepared_xacts WHERE database=current_database()) AS ok,
    floor(extract(epoch FROM clock_timestamp())*1000)::float8 AS now`;
  if (row?.ok !== true) {
    return yield* Effect.fail("database_not_isolated");
  }
  return row.now;
});
