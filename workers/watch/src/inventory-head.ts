import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { EvlogLogger } from "iii-effect";
import { privateSql } from "iii-effect-adapters/private-sql";

import type { InventoryInput } from "./scheduled-inventory.ts";

// One row per pool, advanced only by the publisher. The digest names the
// exact bytes of one publication, so the file alone says what it declares.
export interface HeadRow {
  readonly revision: string;
  readonly issued: string;
  readonly digest: string;
}

const published = /^[1-9][0-9]*$/u;
// Long enough for the publisher's rename and directory sync, short enough
// to leave the monitor's lease alone. A wait that runs out holds the tick.
const readerWait = "2s";

export const initializeInventoryHead = Effect.gen(function* createHead() {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS watch_inventory_publication (
    pool TEXT PRIMARY KEY,
    revision BIGINT NOT NULL DEFAULT 0 CHECK (revision >= 0),
    issued BIGINT NOT NULL DEFAULT -1,
    digest TEXT NOT NULL DEFAULT ''
  )`;
});

// The publisher waits for its exclusive lock. A reader waits at most
// `readerWait`, set for this lookup only and put back once it returns.
export const head = (pool: string, write: boolean) =>
  Effect.gen(function* lockHead() {
    const sql = yield* SqlClient.SqlClient;
    const select = sql<HeadRow>`SELECT revision::text AS revision,
      issued::text AS issued, digest FROM watch_inventory_publication
      WHERE pool = ${pool} ${write ? sql`FOR UPDATE` : sql`FOR SHARE`}`;
    if (write) {
      return yield* select;
    }
    const [saved] = yield* sql<{
      wait: string;
    }>`SELECT current_setting('lock_timeout') AS wait`;
    yield* sql`SELECT set_config('lock_timeout', ${readerWait}, true)`;
    const rows = yield* select;
    yield* sql`SELECT set_config('lock_timeout', ${saved?.wait ?? "0"}, true)`;
    return rows;
  });

// A provider counts only while the pool's head names exactly this file.
// An untimed input, a missing row, a failed lookup or any other file holds.
export const authorize = (
  input: InventoryInput | undefined,
  rows: readonly HeadRow[] | null
): InventoryInput | undefined => {
  if (!input) {
    return input;
  }
  if (!("declarations" in input)) {
    return new Map([...input.keys()].map((provider) => [provider, null]));
  }
  const [row] = rows ?? [];
  const current =
    rows?.length === 1 &&
    row !== undefined &&
    published.test(row.revision) &&
    row.issued === String(input.issuedAt) &&
    row.digest === input.digest;
  if (current) {
    return input;
  }
  const declarations = new Map(
    [...input.declarations.keys()].map((provider) => [provider, null])
  );
  return { ...input, declarations };
};

// A recheck may find a newer publication. It counts for a provider only
// where it declares what the first read did, which the forecast used.
export const agreeing = (
  first: InventoryInput | undefined,
  fresh: InventoryInput | undefined
): InventoryInput | undefined => {
  if (
    !first ||
    !fresh ||
    !("declarations" in first) ||
    !("declarations" in fresh)
  ) {
    return authorize(fresh, null);
  }
  const declarations = new Map(
    [...fresh.declarations].map(([provider, declaration]) => [
      provider,
      JSON.stringify(first.declarations.get(provider) ?? null) ===
      JSON.stringify(declaration)
        ? declaration
        : null,
    ])
  );
  return { ...fresh, declarations };
};

// Never remember an earlier result. A savepoint keeps a failed lookup from
// aborting the caller's transaction, and the failure holds every provider.
// The tick runs inside privateSql, which drops Effect's loggers, so the
// reason goes on the invocation's wide event instead.
export const authorizedInventory = (input: InventoryInput | undefined) =>
  Effect.gen(function* verifyInventory() {
    if (!input || !("declarations" in input)) {
      return authorize(input, null);
    }
    if (input.declarations.size === 0) {
      return input;
    }
    const sql = yield* SqlClient.SqlClient;
    const log = yield* EvlogLogger;
    const rows = yield* sql.withTransaction(head(input.pool, false)).pipe(
      privateSql,
      Effect.tapError((failure) =>
        Effect.sync(() => {
          log.set({ inventoryHead: failure.reason });
        })
      ),
      Effect.orElseSucceed(() => null)
    );
    return authorize(input, rows);
  });
