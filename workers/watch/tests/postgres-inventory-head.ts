import assert from "node:assert/strict";
import {
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Clock, Deferred, Effect, Fiber, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";

import { authorizedInventory } from "../src/inventory-head.ts";
import {
  bootstrapInventory,
  publishInventory,
} from "../src/inventory-publisher.ts";
import { inventorySource, scopeOf } from "../src/scheduled-inventory.ts";
import { meteredExample } from "./metered-example.ts";

const {
  expected,
  readings: { now, provider },
} = meteredExample();
const scope = { pool: "fixture", providers: [provider, "second"] };
const narrow = { pool: scope.pool, providers: [provider] };
const declared = {
  ...expected,
  aliases: ["a".repeat(64)],
  windows: expected.windows.map((w, i) => ({
    ...w,
    bucket: String(i).repeat(64),
  })),
};
const other = { ...declared, aliases: ["b".repeat(64)] };
const second = { ...declared, provider: "second" };
const file = (issuedAt: number, declarations: readonly unknown[]) =>
  Buffer.from(
    JSON.stringify({
      schema: "watch-inventory-v1",
      pool: scope.pool,
      issuedAt,
      expiresAt: issuedAt + 120_000,
      effectiveFrom: now - 4_000_000,
      effectiveUntil: now + 180_000_000,
      declarations,
    })
  );
const a = file(now, [declared]);
const twin = file(now, [other]);
const b = file(now + 1000, []);
const x = file(now + 2000, [declared]);
const y = file(now + 3000, [other]);
const z = file(now + 3500, [declared]);
const wide = file(now + 4000, [declared, second]);
const cut = file(now + 5000, [declared]);
const held = { first: null, second: null };

// A real PostgreSQL head and real files. Restores bypass the publisher,
// the way a backup, a copy or a second writer would. `connection` is a
// second, independent connection to the same database and schema.
export const verifyInventoryHead = <E>(
  connection: Layer.Layer<SqlClient.SqlClient, E>
) =>
  Effect.gen(function* inventoryHead() {
    const sql = yield* SqlClient.SqlClient;
    const elsewhere = yield* Layer.build(connection);
    const clock = yield* TestClock.make();
    const directory = mkdtempSync(path.join(tmpdir(), "watch-head-"));
    const configFile = path.join(directory, "watch.json");
    const side = `${configFile}.metered`;
    const restore = (bytes: Buffer) => {
      writeFileSync(`${side}.copy`, bytes, { flag: "wx", mode: 0o600 });
      renameSync(`${side}.copy`, side);
    };
    const at = <A, R>(time: number, effect: Effect.Effect<A, unknown, R>) =>
      clock
        .setTime(time)
        .pipe(
          Effect.andThen(effect.pipe(Effect.provideService(Clock.Clock, clock)))
        );
    const source = inventorySource(scope.providers, scope.pool, configFile, []);
    assert.ok(source);
    const read = (time: number) =>
      at(
        time,
        Effect.gen(function* readHead() {
          const input = scopeOf(yield* authorizedInventory(yield* source));
          return {
            first: input?.get(provider) ?? null,
            second: input?.get("second") ?? null,
          };
        })
      );
    const publish = (time: number, revision: number, bytes: Buffer) =>
      at(time, publishInventory(scope, configFile, { revision, bytes }));
    const revisions = sql<{
      revision: string;
    }>`SELECT revision::text AS revision FROM watch_inventory_publication`;
    // The publisher's statement waiting on a row lock in another backend.
    const publisherWaits = Effect.gen(function* lockWait() {
      for (let attempt = 0; attempt < 200_000; attempt += 1) {
        // Activity is a snapshot per transaction; take a fresh one each time.
        yield* sql`SELECT pg_stat_clear_snapshot()`;
        const [row] = yield* sql<{ waiting: number }>`SELECT count(*)::int
          AS waiting FROM pg_stat_activity WHERE datname = current_database()
          AND wait_event_type = 'Lock'
          AND query LIKE '%watch_inventory_publication%FOR UPDATE%'`;
        if ((row?.waiting ?? 0) > 0) {
          return true;
        }
      }
      return false;
    });

    yield* Effect.gen(function* steps() {
      // No head table: a valid file holds, also inside a transaction.
      restore(a);
      assert.deepEqual(yield* read(now + 1), held);
      const survived = yield* sql.withTransaction(
        Effect.gen(function* insideTransaction() {
          assert.deepEqual(yield* read(now + 1), held);
          const [row] = yield* sql<{ one: number }>`SELECT 1 AS one`;
          return row?.one;
        })
      );
      assert.equal(survived, 1);
      yield* bootstrapInventory(scope.pool);
      yield* bootstrapInventory(scope.pool);
      assert.deepEqual(yield* read(now + 1), held);

      assert.equal(yield* publish(now + 1, 1, a), "published");
      assert.deepEqual(yield* read(now + 2), { first: declared, second: null });
      // An equal re-publish leaves the head as it was.
      assert.equal(yield* publish(now + 3, 1, a), "published");
      assert.deepEqual(
        (yield* revisions).map((row) => row.revision),
        ["1"]
      );
      assert.deepEqual((yield* read(now + 4)).first, declared);

      // Same issue time with other bytes: refused, and holds when copied in.
      assert.equal(yield* publish(now + 5, 2, twin), "refused");
      assert.ok(readFileSync(side).equals(a));
      restore(twin);
      assert.deepEqual(yield* read(now + 6), held);
      restore(a);
      assert.deepEqual((yield* read(now + 7)).first, declared);

      // A newer withdrawal wins and restored older bytes hold.
      assert.equal(yield* publish(now + 1001, 2, b), "published");
      assert.deepEqual(yield* read(now + 1002), held);
      restore(a);
      assert.deepEqual(yield* read(now + 119_000), held);
      assert.equal(yield* publish(now + 1003, 1, a), "refused");
      assert.equal(yield* publish(now + 1004, 3, a), "refused");
      assert.ok(readFileSync(side).equals(a));

      // X is published and superseded by Y before anything reads it.
      assert.equal(yield* publish(now + 2001, 3, x), "published");
      assert.equal(yield* publish(now + 3001, 4, y), "published");
      assert.deepEqual((yield* read(now + 3002)).first, other);
      restore(x);
      assert.deepEqual(yield* read(now + 3003), held);
      restore(y);
      assert.deepEqual((yield* read(now + 3004)).first, other);

      // A failed lookup holds and nothing earlier comes back with the table.
      yield* sql`ALTER TABLE watch_inventory_publication RENAME TO watch_inventory_hidden`;
      assert.deepEqual(yield* read(now + 3005), held);
      yield* sql`ALTER TABLE watch_inventory_hidden RENAME TO watch_inventory_publication`;
      restore(a);
      assert.deepEqual(yield* read(now + 3006), held);
      restore(y);
      assert.deepEqual((yield* read(now + 3007)).first, other);

      // A publisher holding its lock past the reader's short wait holds the
      // read, also inside a transaction that goes on with its own setting.
      const locked = yield* Deferred.make<true>();
      const release = yield* Deferred.make<true>();
      const holder = yield* Effect.gen(function* holdLock() {
        const writer = yield* SqlClient.SqlClient;
        yield* writer.withTransaction(
          Effect.gen(function* lockRow() {
            yield* writer`SELECT pool FROM watch_inventory_publication
              WHERE pool = ${scope.pool} FOR UPDATE`;
            yield* Deferred.succeed(locked, true);
            yield* Deferred.await(release);
          })
        );
      }).pipe(Effect.provide(elsewhere), Effect.forkChild);
      yield* Deferred.await(locked);
      assert.deepEqual(yield* read(now + 3008), held);
      const usable = yield* sql.withTransaction(
        Effect.gen(function* lockedRead() {
          assert.deepEqual(yield* read(now + 3009), held);
          const [row] = yield* sql<{
            wait: string;
          }>`SELECT current_setting('lock_timeout') AS wait`;
          return row?.wait;
        })
      );
      assert.equal(usable, "0");
      yield* Deferred.succeed(release, true);
      yield* Fiber.join(holder);
      assert.deepEqual((yield* read(now + 3010)).first, other);

      // The reader's shared lock outlives its savepoint: a publication on
      // another connection waits until the reading transaction ends.
      const go = yield* Deferred.make<true>();
      const racing = yield* Deferred.await(go).pipe(
        Effect.andThen(
          publishInventory(scope, configFile, { revision: 5, bytes: z }).pipe(
            Effect.provideService(Clock.Clock, clock)
          )
        ),
        Effect.provide(elsewhere),
        Effect.forkChild
      );
      const during = yield* sql.withTransaction(
        Effect.gen(function* readThenWait() {
          const before = yield* read(now + 3600);
          const [setting] = yield* sql<{
            wait: string;
          }>`SELECT current_setting('lock_timeout') AS wait`;
          assert.equal(setting?.wait, "0");
          yield* Deferred.succeed(go, true);
          return { before, waited: yield* publisherWaits };
        })
      );
      assert.deepEqual(during.before.first, other);
      assert.equal(during.waited, true);
      assert.equal(yield* Fiber.join(racing), "published");
      assert.deepEqual((yield* read(now + 3601)).first, declared);

      // Scope [A,B] publishes X, then scope [A] publishes Y. A restored X
      // credits neither provider, B included.
      assert.equal(yield* publish(now + 4001, 6, wide), "published");
      assert.deepEqual(yield* read(now + 4002), { first: declared, second });
      assert.equal(
        yield* at(
          now + 5001,
          publishInventory(narrow, configFile, { revision: 7, bytes: cut })
        ),
        "published"
      );
      assert.deepEqual(yield* read(now + 5002), {
        first: declared,
        second: null,
      });
      restore(wide);
      assert.deepEqual(yield* read(now + 5003), held);
      restore(cut);
      assert.deepEqual(yield* read(now + 5004), {
        first: declared,
        second: null,
      });

      // An expired publication is invalid and leaves the head.
      assert.equal(yield* publish(now + 126_000, 8, cut), "invalid");
      assert.deepEqual(
        (yield* revisions).map((row) => row.revision),
        ["7"]
      );
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          rmSync(directory, { recursive: true, force: true });
        })
      )
    );
  }).pipe(Effect.scoped);
