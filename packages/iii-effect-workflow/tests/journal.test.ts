// The journal is a seam: a store of the author's replaces iii's state. Here a Map, with no state
// worker behind the test layer at all, runs the order workflow to completion.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Option, Schema } from "effect";
import { DurableDeferred } from "effect/workflow";
import { memoryState } from "iii-effect";

import type { Journal } from "../src/index.ts";
import { boot, count, ran } from "./harness.ts";
import { Approval, Order, OrderLive } from "./workflows.ts";

const at = (slot: { scope: string; key: string }) =>
  `${slot.scope}\n${slot.key}`;
const encoded = <A>(codec: Schema.Codec<A, Schema.Json>, value: A) =>
  JSON.stringify(Schema.encodeSync(codec)(value));
const decoded = <A>(codec: Schema.Codec<A, Schema.Json>, text: string) =>
  Schema.decodeUnknownSync(codec)(JSON.parse(text));

// The five operations over one Map; single-threaded, so every operation is atomic.
const mapJournal = (rows: Map<string, string>): Journal => ({
  create: (table, slot, value) =>
    Effect.sync(() => {
      const existing = rows.get(at(slot));
      if (existing !== undefined) {
        return Option.some(decoded(table.codec, existing));
      }
      rows.set(at(slot), encoded(table.codec, value));
      return Option.none();
    }),
  get: (table, slot) =>
    Effect.sync(() =>
      Option.fromNullishOr(rows.get(at(slot))).pipe(
        Option.map((text) => decoded(table.codec, text))
      )
    ),
  list: (table, scope) =>
    Effect.sync(() =>
      [...rows.entries()]
        .filter(([key]) => key.startsWith(`${scope}\n`))
        .flatMap(([, text]) =>
          Option.toArray(
            Schema.decodeUnknownOption(table.codec)(JSON.parse(text))
          )
        )
    ),
  remove: (slot) =>
    Effect.sync(() => {
      rows.delete(at(slot));
    }),
  swap: (table, slot, expected, value) =>
    Effect.sync(() => {
      if (rows.get(at(slot)) !== encoded(table.codec, expected)) {
        return false;
      }
      rows.set(at(slot), encoded(table.codec, value));
      return true;
    }),
});

await test("a journal of the author's replaces iii's state", async () => {
  ran.clear();
  const rows = new Map<string, string>();
  const noState = memoryState();
  const worker = await boot(OrderLive, {
    engine: { journal: () => Effect.succeed(mapJournal(rows)) },
    // Every state call fails: nothing may reach it.
    state: (functionId, payload) =>
      functionId.startsWith("state::")
        ? undefined
        : noState(functionId, payload),
  });
  const executionId = await worker.run(
    Order.execute({ id: "m1" }, { discard: true })
  );
  const token = DurableDeferred.tokenFromExecutionId(Approval, {
    executionId,
    workflow: Order,
  });
  await worker.run(DurableDeferred.succeed(Approval, { token, value: "map" }));
  assert.equal(
    await worker.run(Order.execute({ id: "m1" })),
    "m1: charged 42, approved by map"
  );
  assert.equal(count("charge"), 1);
  assert.ok(rows.has(`workflow.test/${executionId}\nexec`));
  await worker.close();
});
