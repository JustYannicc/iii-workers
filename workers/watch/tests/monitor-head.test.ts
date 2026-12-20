import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";

import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { createLogger } from "evlog";
import { acquire } from "iii-effect-adapters/generation";
import { afterAll, onTestFinished, test } from "vitest";

import { startupGeneration } from "../src/runtime.ts";
import {
  directory,
  fire,
  healthFile,
  pool,
  publish,
  seedHistory,
  side,
  snapshots,
  task,
  tick,
} from "./support/monitor-history.ts";
import { pgliteClient, startPostgres } from "./support/pglite.ts";

// The history takes a while to build, so it is built once and each test
// checks minute 0 on its own copy of it.
const template = await startPostgres();
await Effect.runPromise(
  seedHistory.pipe(Effect.provide(pgliteClient(template)))
);
afterAll(async () => {
  await template.close();
  rmSync(directory, { recursive: true, force: true });
});

// A file copied in by anything but the publisher: a backup, a second writer.
const restore = (bytes: Buffer) => {
  writeFileSync(`${side}.copy`, bytes, { flag: "wx", mode: 0o600 });
  renameSync(`${side}.copy`, side);
};

type Files = Effect.Success<typeof snapshots>;
type Between = (
  files: Files
) => Effect.Effect<unknown, unknown, SqlClient.SqlClient>;
const Health = Schema.Struct({ healthy: Schema.Boolean });

// Checks minute 0. `before` runs ahead of the check; `between` runs inside
// it, after the first read of the file and before the second. Unconfigured,
// the monitor runs without a source, as a deployment without the key does.
const minuteZero = async (
  before: Between,
  between: Between,
  configured = true
) => {
  const db = await template.clone();
  onTestFinished(async () => {
    await db.close();
  });
  return await Effect.runPromise(
    Effect.gen(function* checkMinuteZero() {
      const sql = yield* SqlClient.SqlClient;
      const files = yield* snapshots;
      restore(files.snapshot(fire(0) - 1000));
      yield* before(files);
      const owner = randomUUID();
      yield* acquire(pool, owner, 120_000);
      const monitor = task(yield* startupGeneration(pool, owner));
      const read = monitor.inventory;
      assert.ok(read);
      let reads = 0;
      const inventory = Effect.suspend(() => {
        reads += 1;
        return (reads === 2 ? between(files) : Effect.void).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.orDie,
          Effect.andThen(read)
        );
      });
      const log = createLogger();
      yield* tick(
        { ...monitor, inventory: configured ? inventory : undefined },
        fire(0),
        log
      );
      const incidents = yield* sql<{
        kind: string;
        samples: number;
      }>`SELECT kind, healthy_samples AS samples FROM watch_incidents ORDER BY kind`;
      const [recoveries] = yield* sql<{
        n: number;
      }>`SELECT count(*)::int AS n FROM watch_outbox WHERE kind = 'recovery'`;
      const { healthy } = Schema.decodeUnknownSync(
        Schema.fromJsonString(Health)
      )(readFileSync(healthFile, "utf-8"));
      return {
        reads,
        samples: incidents.map((row) => `${row.kind}:${row.samples}`),
        recoveries: recoveries?.n,
        healthy,
        inventoryHead: log.getContext().inventoryHead ?? null,
      };
    }).pipe(Effect.provide(pgliteClient(db)))
  );
};

const nothing: Between = () => Effect.void;
const closed = {
  reads: 2,
  samples: ["capacity:3", "readings:3"],
  recoveries: 2,
  healthy: true,
  inventoryHead: null,
};
const held = (healthy: boolean) => ({
  reads: 2,
  samples: ["capacity:2", "readings:2"],
  recoveries: 0,
  healthy,
  inventoryHead: null,
});

test("the file the head names closes both incidents at the third healthy capture", async () => {
  assert.deepEqual(await minuteZero(nothing, nothing), closed);
});

test("a file restored after a newer publication holds the tick from its first read", async () => {
  const after = await minuteZero(
    (files) =>
      publish(fire(0) - 500, files.snapshot(fire(0) - 500, [])).pipe(
        Effect.andThen(
          Effect.sync(() => {
            restore(files.snapshot(fire(0) - 1000));
          })
        )
      ),
    nothing
  );
  assert.deepEqual(after, held(false));
});

test("a file restored between the two reads holds at the recheck", async () => {
  const after = await minuteZero(nothing, (files) =>
    publish(fire(0), files.snapshot(fire(0) - 500, [])).pipe(
      Effect.andThen(
        Effect.sync(() => {
          restore(files.snapshot(fire(0) - 1000));
        })
      )
    )
  );
  assert.deepEqual(after, held(true));
});

test("a newer publication between the reads credits when it declares the same", async () => {
  const after = await minuteZero(nothing, (files) =>
    publish(fire(0), files.snapshot(fire(0) - 500))
  );
  assert.deepEqual(after, closed);
});

test("a newer publication between the reads holds when it declares something else", async () => {
  const after = await minuteZero(nothing, (files) =>
    publish(fire(0), files.snapshot(fire(0) - 500, [files.replacement]))
  );
  assert.deepEqual(after, held(true));
});

test("a head lookup that fails at the recheck holds", async () => {
  const after = await minuteZero(nothing, () =>
    Effect.gen(function* hideHead() {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`ALTER TABLE watch_inventory_publication RENAME TO watch_inventory_hidden`;
    })
  );
  assert.deepEqual(after, { ...held(true), inventoryHead: "invalid" });
});

test("without meteredProviders neither the file nor the head is read", async () => {
  const after = await minuteZero(
    (files) =>
      publish(fire(0) - 500, files.snapshot(fire(0) - 500, [])).pipe(
        Effect.andThen(
          Effect.sync(() => {
            restore(files.snapshot(fire(0) - 1000));
          })
        ),
        Effect.andThen(
          Effect.gen(function* dropHead() {
            const sql = yield* SqlClient.SqlClient;
            yield* sql`DROP TABLE watch_inventory_publication`;
          })
        )
      ),
    nothing,
    false
  );
  assert.deepEqual(after, { ...closed, reads: 0 });
});
