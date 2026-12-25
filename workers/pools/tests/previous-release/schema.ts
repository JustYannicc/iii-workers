// The database itself: every column, constraint, index, view, function and right of the pool's
// tables, after the previous release installed it and again after this one started on it.
import assert from "node:assert/strict";

import { baseline } from "./baseline.ts";
import type { Database } from "./database.ts";
import { installed, installedAnew, takeOver } from "./pool.ts";
import { current } from "./release.ts";

const describe = async (db: Database) => {
  const rows = await db.query<{ line: string }>(`
    WITH ours AS (
      SELECT c.oid, c.relkind, c.relowner, c.relacl, c.relrowsecurity,
        n.nspname || '.' || c.relname AS name
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
    )
    SELECT 'relation ' || name || ' ' || relkind::text || ' of ' || relowner::regrole
      || CASE WHEN relrowsecurity THEN ' with row security' ELSE '' END AS line
      FROM ours
    UNION ALL SELECT 'column ' || name || '.' || attname || ' ' || format_type(atttypid, atttypmod)
      || CASE WHEN attnotnull THEN ' not null' ELSE '' END || attgenerated::text || attidentity::text
      || coalesce(' default ' || pg_get_expr(adbin, adrelid), '')
      FROM ours JOIN pg_attribute ON attrelid = oid AND attnum > 0 AND NOT attisdropped
      LEFT JOIN pg_attrdef ON adrelid = attrelid AND adnum = attnum
      WHERE relkind IN ('r','v')
    UNION ALL SELECT 'constraint ' || name || ' ' || pg_get_constraintdef(k.oid)
      FROM ours JOIN pg_constraint k ON conrelid = ours.oid WHERE contype <> 'n'
    UNION ALL SELECT 'index ' || pg_get_indexdef(oid) FROM ours WHERE relkind = 'i'
    UNION ALL SELECT 'view ' || name || ' ' || pg_get_viewdef(oid) FROM ours WHERE relkind = 'v'
    UNION ALL SELECT 'trigger ' || name || ' ' || pg_get_triggerdef(t.oid)
      FROM ours JOIN pg_trigger t ON tgrelid = ours.oid WHERE NOT tgisinternal
    UNION ALL SELECT 'right on ' || name || ' ' || CASE a.grantee WHEN 0 THEN 'everyone' ELSE a.grantee::regrole::text END || ' ' || a.privilege_type
      FROM ours, aclexplode(relacl) a
    UNION ALL SELECT 'right on ' || name || '.' || attname || ' ' || CASE a.grantee WHEN 0 THEN 'everyone' ELSE a.grantee::regrole::text END || ' ' || a.privilege_type
      FROM ours JOIN pg_attribute ON attrelid = oid AND NOT attisdropped, aclexplode(attacl) a
    UNION ALL SELECT 'right on schema ' || nspname || ' ' ||
      CASE a.grantee WHEN 0 THEN 'everyone' ELSE a.grantee::regrole::text END || ' ' || a.privilege_type
      FROM pg_namespace, aclexplode(nspacl) a
      WHERE nspname !~ '^pg_' AND nspname <> 'information_schema'
    UNION ALL SELECT 'right on the database ' ||
      CASE a.grantee WHEN 0 THEN 'everyone' ELSE a.grantee::regrole::text END || ' ' || a.privilege_type
      FROM pg_database, aclexplode(datacl) a WHERE datname = current_database()
    UNION ALL SELECT 'function ' || pg_get_functiondef(p.oid) FROM pg_proc p
      JOIN pg_namespace n ON n.oid = pronamespace
      WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
    ORDER BY line`);
  return rows.map(({ line }) => line.replaceAll(/\s+/gu, " ").trim());
};

const changes = (before: ReadonlySet<string>, after: ReadonlySet<string>) => [
  ...[...after].flatMap((line) => (before.has(line) ? [] : [`added ${line}`])),
  ...[...before].flatMap((line) =>
    after.has(line) ? [] : [`removed ${line}`]
  ),
];

/** After an upgrade, and in a pool this release installs itself. */
export const sameSchema = async () => {
  const upgraded = await installed();
  const before = new Set(await describe(upgraded));
  assert.ok(before.size > 300);
  await takeOver(upgraded, current);
  const changed = new Set([
    ...changes(before, new Set(await describe(upgraded))),
    ...changes(before, new Set(await describe(await installedAnew()))),
  ]);
  assert.deepEqual(
    [...changed].toSorted(),
    baseline.schemaChanges.map(({ line }) => line).toSorted(),
    `The database schema differs from the previous release's in other ways than workers/pools/previous-release.json lists:\n${[...changed].join("\n")}\nIts readers and its restore check have to cope: docs/previous-release.md says how.`
  );
};
