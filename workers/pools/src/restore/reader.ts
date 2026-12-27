import { Data, Effect } from "effect";
import { SqlClient } from "effect/sql";

// One name per question the reader has to pass. An operator sees which one
// failed, never whose login it was.
const conditions = [
  "database",
  "login",
  "attributes",
  "memberships",
  "holders",
  "owners",
  "rights",
  "functions",
  "settings",
] as const;

export class ReaderHold extends Data.TaggedError("ReaderHold")<{
  failed: readonly string[];
}> {
  line() {
    return `reader failed=${this.failed.join(",")}`;
  }
}

// READ ONLY constrains this transaction. Check the login independently,
// including inherited and column-level authority and worker-owned views.
//
// Without a superuser, PostgreSQL makes whoever creates a login its ADMIN, and
// only a superuser can revoke that. The row carries neither SET nor INHERIT
// and counts as granted by the first superuser, login 10. A superuser can hand
// the same row to anybody. So its holder must also administer the owner of
// everything the reader was ever granted, and a grant on anything but a
// database, schema or relation is refused: then the reader shows its holder
// nothing they could not reach. Another database shows only that the reader
// was granted something there. Its owner stands for what was created there.
// What comes with PostgreSQL has a number below 16384 and is refused, except
// for the schema public, 2200.
export const reader = (database: string) =>
  Effect.gen(function* checkReader() {
    const sql = yield* SqlClient.SqlClient;
    const [row] = yield* sql<
      Record<(typeof conditions)[number], boolean | null>
    >`SELECT
      current_database()=${database}
      AND current_setting('server_encoding')='UTF8'
      AND current_setting('server_version_num')::int BETWEEN 180000 AND 189999 AS database,
      session_user='pool_restore' AND current_user=session_user AND rolcanlogin
      AND rolvaliduntil > clock_timestamp()
      AND rolvaliduntil <= clock_timestamp() + interval '10 minutes' AS login,
      NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls) AS attributes,
      NOT EXISTS (SELECT FROM pg_auth_members WHERE member=r.oid) AS memberships,
      NOT EXISTS (SELECT FROM pg_auth_members WHERE roleid=r.oid
        AND NOT (grantor=10 AND admin_option AND NOT inherit_option AND NOT set_option)) AS holders,
      NOT EXISTS (SELECT FROM pg_auth_members holder
        CROSS JOIN (SELECT oid, datdba FROM pg_database WHERE datname=current_database()) here
        CROSS JOIN LATERAL (SELECT here.datdba AS owner
          -- One row for each object that names the reader in its rights.
          UNION SELECT CASE
            WHEN d.deptype<>'a' THEN NULL
            WHEN d.classid='pg_database'::regclass THEN
              (SELECT datdba FROM pg_database WHERE oid=d.objid)
            WHEN d.classid NOT IN ('pg_namespace'::regclass,'pg_class'::regclass) THEN NULL
            WHEN d.dbid<>here.oid AND d.objid<16384 AND d.objid<>2200 THEN NULL
            WHEN d.dbid<>here.oid THEN
              (SELECT datdba FROM pg_database WHERE oid=d.dbid)
            WHEN d.classid='pg_namespace'::regclass THEN
              (SELECT CASE nspowner WHEN 'pg_database_owner'::regrole THEN here.datdba
                ELSE nspowner END FROM pg_namespace WHERE oid=d.objid)
            ELSE (SELECT relowner FROM pg_class WHERE oid=d.objid)
          END FROM pg_shdepend d WHERE d.refclassid='pg_authid'::regclass
            AND d.refobjid=r.oid) given
        WHERE holder.roleid=r.oid AND given.owner IS DISTINCT FROM holder.member
        AND NOT EXISTS (SELECT FROM pg_auth_members a JOIN pg_roles o ON o.oid=a.roleid
          WHERE a.roleid=given.owner AND a.member=holder.member
          AND a.admin_option AND NOT o.rolsuper)) AS owners,
      NOT EXISTS (SELECT FROM pg_database WHERE datname=current_database() AND datdba=r.oid)
      AND NOT has_database_privilege(current_database(),'CREATE,TEMP')
      AND NOT EXISTS (SELECT FROM pg_namespace WHERE has_schema_privilege(oid,'CREATE') OR nspowner=r.oid)
      AND NOT EXISTS (SELECT FROM pg_class c WHERE c.relowner=r.oid OR
        -- PostgreSQL grants PUBLIC session-local SET through this view.
        (c.oid <> 'pg_catalog.pg_settings'::regclass AND c.relkind IN ('r','p','v','m','f') AND (
          has_table_privilege(c.oid,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')
          OR has_any_column_privilege(c.oid,'INSERT,UPDATE,REFERENCES')))
        OR (c.relkind='S' AND has_sequence_privilege(c.oid,'USAGE,UPDATE'))) AS rights,
      NOT EXISTS (SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND p.prosecdef
        AND has_function_privilege(p.oid,'EXECUTE')) AS functions,
      current_setting('transaction_read_only')='on'
      AND current_setting('transaction_isolation')='repeatable read'
      AND current_setting('row_security')='off' AS settings
      FROM pg_roles r WHERE rolname=current_user`;
    const failed = conditions.filter((name) => row?.[name] !== true);
    if (failed.length > 0) {
      return yield* Effect.fail(new ReaderHold({ failed }));
    }
  });
