// A complete installed pool: the database setup, one writer generation, Access and Watch, in the
// order of the install guide, all by one release.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import type { Generation } from "iii-effect-adapters/generation";

import type { Transaction } from "../../../access/src/keys.ts";
import type { Policy } from "../../../access/src/trust.ts";
import { baseline } from "./baseline.ts";
import { arranged, file, pool } from "./database.ts";
import type { Database } from "./database.ts";
import { nothingUnannounced } from "./documents.ts";
import { current, previous } from "./release.ts";
import type { Release } from "./release.ts";
import { openWriter } from "./writer.ts";

export const trust: Policy = {
  issuer: "https://example.org",
  clientId: "client",
  deviceEndpoint: "https://example.org/device",
  tokenEndpoint: "https://example.org/token",
  jwksUri: "https://example.org/jwks",
  verificationOrigin: "https://example.org",
  acr: "test",
  teams: [{ group: "group-a", team: "team-a" }],
  admins: ["group-admins"],
  toolsOnly: [],
  entitlements: [],
  maxConcurrent: 1,
  staticPerMinute: 10,
};
export const people = ["one", "two", "three"].map((name) => ({
  id: randomUUID(),
  externalId: `external-${name}`,
  userName: `person-${name}`,
  active: true,
}));

// What the identity provider's first sync leaves.
const enrol = ({ state }: Transaction) => {
  const members = people.map(({ id }) => id);
  state.users.push(...people);
  state.groups.push(
    { id: randomUUID(), externalId: "group-a", displayName: "a", members },
    {
      id: randomUUID(),
      externalId: "group-admins",
      displayName: "admins",
      members: members.slice(0, 1),
    }
  );
  state.revision += 1;
};

export const lease = async (db: Database, release: Release) =>
  await db.as(
    "pool_writer",
    release.generation.acquire(pool, randomUUID(), 24 * 86_400_000)
  );
export const giveUp = async (
  db: Database,
  release: Release,
  token: Generation
) => {
  await db.as("pool_writer", release.generation.release(token));
};
export const directory = (release: Release, token: Generation) =>
  release.access.store(trust, release.generation.check(token));

export const target = {
  channel: "CTEST",
  owner: "Operations",
  providers: ["codex", "claude"],
  functionId: "slack::chat::post-message" as const,
  signInUrl: "https://example.org/sign-in",
  runbookUrl: "https://example.org/runbook",
};
export const monitorOf = (token: Generation) => ({
  token,
  delivery: target,
  healthFile: file("health.json"),
  availabilityFile: file("availability.json"),
  policy: {
    zone: "UTC",
    prices: [
      {
        provider: "codex",
        equivalentAccount: "one",
        priceAsOf: 1,
        monthlyUsdPerAccount: 25,
        fixedMonthlyUsd: 0,
      },
    ],
    weekStartsOn: 1,
    annualLimit: null,
    otherMonthlyUsd: 0,
  },
});

const setup = async (db: Database, release: Release) => {
  // What `init` does, in the transaction the command opens around it.
  await db.as(
    "pool_owner",
    SqlClient.SqlClient.use((sql) =>
      sql.withTransaction(release.setup.initialize)
    )
  );
};

/** Starts every part once with this release, as an install or an upgrade does. */
const startAll = async (db: Database, release: Release) => {
  await setup(db, release);
  const writer = async () => {
    await db.as(
      "pool_writer",
      openWriter(release, ["free"], { tools: true }).pipe(
        Effect.tap(({ token }) =>
          release.takeover.reportTakeover(token, new Set(), 5000)
        ),
        Effect.tap(({ token }) =>
          release.adminAudit.adminJournal(token)({
            actor: "administrator",
            action: "models.read",
            account: null,
            outcome: "ok",
          })
        ),
        Effect.flatMap(({ close }) => close)
      )
    );
  };
  // Only a second writer creates what a takeover needs.
  await writer();
  await writer();
  const token = await lease(db, release);
  const access = directory(release, token);
  await db.as("pool_access", access.initialize);
  const { linkWorker } = release.permissions;
  await db.as("pool_access", linkWorker("grant-enrollment"));
  await db.as("pool_watch", linkWorker("link-enrollment"));
  await db.as("pool_writer", linkWorker("grant-sampling"));
  await db.as("pool_watch", release.monitor.setup(monitorOf(token)));
  await db.as(
    "pool_watch",
    release.inventoryPublisher.bootstrapInventory(pool)
  );
  await giveUp(db, release, token);
};

/** A pool the previous release installed, with three people in one team. */
export const installed = arranged(async (db) => {
  await startAll(db, previous);
  const token = await lease(db, previous);
  await db.as("pool_access", directory(previous, token).transact(enrol));
  await giveUp(db, previous, token);
});

/** A pool this release installs itself. */
export const installedAnew = arranged(async (db) => {
  await startAll(db, current);
});

/** Every column that held a value while the previous release worked with it. */
const readBack = new Set<string>();
const noteColumns = async (db: Database) => {
  const columns = await db.query<{ table: string; column: string }>(`SELECT
    n.nspname || '.' || c.relname AS table, a.attname AS column
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
    WHERE c.relkind = 'r' AND n.nspname IN ('public','pool_access','pool_watch')`);
  const tables = Map.groupBy(columns, ({ table }) => table);
  const filled = await db.query<{ columns: string }>(
    [...tables]
      .map(([table, entries]) => {
        const names = entries.map(
          ({ column }) =>
            `CASE WHEN count(${column}) > 0 THEN '${table}.${column}' END`
        );
        return `SELECT concat_ws(' ', ${names.join(",")}) AS columns FROM ${table}`;
      })
      .join(" UNION ALL ")
  );
  for (const row of filled) {
    for (const column of row.columns.split(" ")) {
      readBack.add(column);
    }
  }
};

const holders = new WeakMap<Database, Release>();
/**
 * The pool changes hands. An upgrade starts every part of this release on the data that is
 * there; going back starts nothing but the programs, on whatever this release left.
 */
export const takeOver = async (db: Database, release: Release) => {
  if ((holders.get(db) ?? previous) === release) {
    return;
  }
  holders.set(db, release);
  db.at(db.now() + 60_000);
  if (release === current) {
    await startAll(db, release);
  } else {
    await nothingUnannounced(db);
    await noteColumns(db);
  }
};

/** The release's own check before a restore: every table, owner, column and stored time. */
export const checkForRestore = async (db: Database, release: Release) => {
  const expected = [...release.layout.layout.keys()].filter(
    (name) => !name.endsWith("_seq")
  );
  const outcome = await db.as(
    "postgres",
    release.inventory
      .inventory(
        true,
        {
          pool,
          firstBucket: 0,
          intervalDays: 181,
          restartFrom: 0,
          toolWeeks: true,
        },
        db.now()
      )
      .pipe(
        Effect.map((digests) => Object.keys(digests).length),
        Effect.catch((error) => Effect.succeed(error))
      )
  );
  // It knows every table and column by name, so a new one the previous release copes with
  // everywhere else still stops this check. Its bounds on stored times are run by themselves.
  const changed =
    release === previous &&
    baseline.schemaChanges.some(({ line }) =>
      /^(?:added|removed) (?:relation|column) /u.test(line)
    ) &&
    (outcome === "unclassified_schema" ||
      outcome === "unexpected_table_or_permissions");
  if (changed) {
    const bounds = expected.flatMap((name) => {
      const observed = release.layout.layout.get(name)?.observed;
      return observed === undefined
        ? []
        : [
            `SELECT '${name}' AS name, max(${observed})::float8 AS last FROM ${name} AS t`,
          ];
    });
    const late = await db.query<{ name: string; last: number | null }>(
      `SELECT * FROM (${bounds.join(" UNION ALL ")}) AS times
       WHERE last > ${db.now()}`
    );
    assert.deepEqual(late, []);
  } else {
    assert.equal(outcome, expected.length);
  }
  if (release === previous) {
    await nothingUnannounced(db);
    await noteColumns(db);
  }
};

/** Every column of this release's layout was among them, or is excused by name. */
export const everyColumnRead = () => {
  const columns = [...current.layout.layout].flatMap(([table, spec]) =>
    table.endsWith("_seq")
      ? []
      : spec.columns
          .split(" ")
          .map((column) => `${table}.${column.split(":")[0]}`)
  );
  assert.deepEqual(
    columns.filter((column) => !readBack.has(column)).toSorted(),
    baseline.columnsNotCovered.flatMap((entry) => entry.columns).toSorted(),
    "The previous release never saw a value in these columns, or an excused one is covered now. Let a scenario write them through this release's own code (docs/previous-release.md). Run the whole file: the columns are gathered from all its tests."
  );
};
