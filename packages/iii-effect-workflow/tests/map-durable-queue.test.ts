// DurableQueue on this engine, with Effect's SQL PersistedQueue store over iii-effect-adapters'
// SqlClient and the node:sqlite stand-in of iii's `database` worker (no engine). A run hands work
// to the queue and parks; a consumer in the next process completes it.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Layer, Schema } from "effect";
import { PersistedQueue } from "effect/persistence";
import { DurableQueue, Workflow } from "effect/workflow";
import { memoryState } from "iii-effect";
import type { MemoryState } from "iii-effect";
// The adapter and its test stand-in, from the package that owns them.
import * as Sql from "iii-effect-adapters/sql-client";
import { databaseInMemory } from "iii-effect-adapters/testing/database";

import {
  attention,
  boot,
  bump,
  count,
  execution,
  keysIn,
  ran,
  recordAt,
  until,
} from "./harness.ts";
import { field } from "./lost.ts";

const Shipping = DurableQueue.make({
  idempotencyKey: ({ order }) => order,
  name: "shipping",
  payload: { order: Schema.String },
  success: Schema.String,
});

const Ship = Workflow.make("Ship", {
  idempotencyKey: ({ id }) => id,
  payload: { id: Schema.String },
  success: Schema.String,
});
const ShipLive = Ship.toLayer(({ id }) =>
  DurableQueue.process(Shipping, { order: id }).pipe(
    Effect.map((label) => `${id} shipped as ${label}`)
  )
);

const Shipper = DurableQueue.worker(Shipping, ({ order }) =>
  bump("ship").pipe(Effect.as(`parcel-${order}`))
);

const queueStore = PersistedQueue.layer.pipe(
  Layer.provide(
    PersistedQueue.layerStoreSql({
      pollInterval: "10 millis",
      tableName: "queue",
    })
  ),
  Layer.provide(Sql.layer()),
  Layer.orDie
);

const settled = (state: MemoryState, executionId: string) => () =>
  field(recordAt(state, execution(executionId), "exec"), "result") !==
    undefined && keysIn(state, attention).length === 0;

await test("DurableQueue: a run offers its work and parks; a consumer in the next process completes it", async () => {
  ran.clear();
  const state = memoryState();
  const database = databaseInMemory();
  const rows = () =>
    database.main.prepare("SELECT state, attempts FROM queue").all();

  const first = await boot(ShipLive.pipe(Layer.provide(queueStore)), {
    standIns: database.layer,
    state,
  });
  const executionId = await first.run(
    Ship.execute({ id: "o1" }, { discard: true })
  );
  await until(
    "the run to park on the queue's deferred",
    settled(state, executionId)
  );
  assert.deepEqual(
    rows().map((row) => ({ ...row })),
    [{ attempts: 0, state: "pending" }]
  );
  await first.close();

  const second = await boot(
    Layer.mergeAll(ShipLive, Shipper).pipe(Layer.provide(queueStore)),
    { standIns: database.layer, state }
  );
  assert.equal(
    await second.run(Ship.execute({ id: "o1" })),
    "o1 shipped as parcel-o1"
  );
  assert.equal(count("ship"), 1);
  // The replay offered the same id again; the store kept one element.
  await until("the element to be completed", () =>
    rows().every((row) => row.state === "completed")
  );
  assert.equal(rows().length, 1);
  // The result is a deferred named after the queue and the step's idempotency key.
  assert.ok(
    keysIn(state, execution(executionId)).some((key) =>
      key.startsWith("def/DurableQueue/shipping/")
    )
  );
  await second.close();
});
