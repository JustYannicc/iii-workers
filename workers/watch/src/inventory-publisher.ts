import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { open, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { Clock, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { check } from "iii-effect-adapters/generation";
import type { Generation } from "iii-effect-adapters/generation";
import { privateSql } from "iii-effect-adapters/private-sql";

import { WatchUnavailable } from "./failure.ts";
import { head, initializeInventoryHead } from "./inventory-head.ts";
import type { HeadRow } from "./inventory-head.ts";
import { parseInventory } from "./scheduled-inventory.ts";

const limit = 1024 * 1024;
const unavailable = () =>
  new WatchUnavailable({ message: "Inventory publication unavailable" });
const Pool = Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9._-]{1,128}$/u));
const Scope = Schema.Struct({
  pool: Pool,
  providers: Schema.Array(
    Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9._:-]{1,96}$/u))
  ).check(Schema.isMinLength(1), Schema.isMaxLength(64), Schema.isUnique()),
});

export interface InventoryScope {
  readonly pool: string;
  readonly providers: readonly string[];
}
const valid = (scope: InventoryScope) =>
  Schema.is(Scope)(scope) && !scope.providers.includes("pool");

export interface HeadProposal {
  readonly revision: number;
  readonly issuedAt: number;
  readonly digest: string;
}

// An equal proposal repeats the pool's head. Anything else must be newer in
// both revision and issue time, or it is refused.
export const nextHead = (rows: readonly HeadRow[], proposal: HeadProposal) => {
  const [row] = rows;
  if (rows.length !== 1 || row === undefined) {
    return "refuse" as const;
  }
  if (
    row.revision === String(proposal.revision) &&
    row.issued === String(proposal.issuedAt) &&
    row.digest === proposal.digest
  ) {
    return "same" as const;
  }
  const newer =
    Number(row.revision) < proposal.revision &&
    Number(row.issued) < proposal.issuedAt;
  return newer ? ("advance" as const) : ("refuse" as const);
};

// The bytes appear only while the head still names them and they are
// still within their lifetime.
export const exposure = (
  rows: readonly HeadRow[],
  proposal: HeadProposal,
  unexpired: boolean
) => {
  if (nextHead(rows, proposal) !== "same") {
    return "superseded" as const;
  }
  return unexpired ? ("expose" as const) : ("expired" as const);
};

// Explicit one-time setup for a pool, idempotent. Neither the reader nor the
// publisher creates the row, and this never resets a head that exists.
export const bootstrapInventory = (pool: string) =>
  Effect.gen(function* initializeHead() {
    if (!Schema.is(Pool)(pool)) {
      return yield* unavailable();
    }
    const sql = yield* SqlClient.SqlClient;
    yield* sql.withTransaction(
      Effect.gen(function* createHead() {
        yield* initializeInventoryHead;
        yield* sql`INSERT INTO watch_inventory_publication (pool)
          VALUES (${pool}) ON CONFLICT DO NOTHING`;
      })
    );
  }).pipe(privateSql);

export interface Publication {
  readonly revision: number;
  readonly bytes: Uint8Array;
  // The producer's lease, checked in both transactions when given.
  readonly fence?: Generation | undefined;
}

// The caller owns the pool's current scope and an authenticated, increasing
// revision. A provider the file leaves out is not declared by this head.
export const publishInventory = (
  scope: InventoryScope,
  configFile: string,
  publication: Publication
) =>
  Effect.gen(function* publish() {
    const { revision, fence } = publication;
    if (
      !valid(scope) ||
      !path.isAbsolute(configFile) ||
      !Number.isSafeInteger(revision) ||
      revision <= 0 ||
      publication.bytes.length > limit
    ) {
      return "invalid" as const;
    }
    const { pool, providers } = structuredClone(scope);
    const bytes = Buffer.from(publication.bytes);
    const input = parseInventory(
      providers,
      pool,
      bytes,
      yield* Clock.currentTimeMillis
    );
    if (!("declarations" in input)) {
      return "invalid" as const;
    }
    // Resolve the published name before anything commits.
    const file = yield* Effect.try({
      try: () =>
        path.join(
          realpathSync(path.dirname(configFile)),
          `${path.basename(configFile)}.metered`
        ),
      catch: unavailable,
    });
    const { issuedAt, digest, expiresAt } = input;
    const proposal: HeadProposal = { revision, issuedAt, digest };
    const fenced = fence === undefined ? Effect.void : check(fence);
    const unexpired = Effect.gen(function* stillValid() {
      const now = yield* Clock.currentTimeMillis;
      return issuedAt <= now && now < expiresAt;
    });
    const sql = yield* SqlClient.SqlClient;
    const accepted = yield* sql.withTransaction(
      Effect.gen(function* advance() {
        yield* fenced;
        const next = nextHead(yield* head(pool, true), proposal);
        if (next === "refuse" || !(yield* unexpired)) {
          return false;
        }
        if (next === "advance") {
          yield* sql`UPDATE watch_inventory_publication SET revision = ${revision},
            issued = ${issuedAt}, digest = ${digest} WHERE pool = ${pool}`;
        }
        return true;
      })
    );
    if (!accepted) {
      return "refused" as const;
    }
    // The head commits before the bytes appear. Until the rename the old
    // file no longer matches it, so a failed projection only holds.
    const pending = `${file}.${randomUUID()}`;
    const stage = Effect.tryPromise({
      try: async () => {
        await writeFile(pending, bytes, {
          flag: "wx",
          mode: 0o600,
          flush: true,
        });
      },
      catch: unavailable,
    });
    const replace = Effect.tryPromise({
      try: async () => {
        await rename(pending, file);
        const directory = await open(path.dirname(file), "r");
        try {
          await directory.sync();
        } finally {
          await directory.close();
        }
      },
      catch: unavailable,
    });
    const cleanup = Effect.tryPromise({
      try: async () => {
        await rm(pending, { force: true });
      },
      catch: unavailable,
    }).pipe(Effect.ignore);
    return yield* Effect.gen(function* project() {
      yield* stage;
      return yield* sql.withTransaction(
        Effect.gen(function* expose() {
          yield* fenced;
          const outcome = exposure(
            yield* head(pool, true),
            proposal,
            yield* unexpired
          );
          if (outcome !== "expose") {
            return outcome;
          }
          yield* replace;
          return "published" as const;
        })
      );
    }).pipe(Effect.ensuring(cleanup));
  }).pipe(privateSql);
