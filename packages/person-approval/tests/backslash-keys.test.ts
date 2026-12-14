// A payload whose object key cannot be read reliably on this runtime is refused; see iii-effect's
// key self-test. A spend with such arguments is refused before the person's receipt is spent on
// a runtime that fails it, and placed exactly as allowed on one that passes it: never with other
// arguments than the ones the person allowed.
import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import {
  CallFailed,
  call,
  defineFunction,
  implement,
  keysGuarded,
  serve,
  testLayer,
} from "iii-effect";
import { test } from "vitest";

import { NeedsPersonApproval, requirePersonApproval } from "../src/index.ts";
import { engineInfo, GateStandIn } from "../src/testing.ts";

const Notes = Schema.Record(Schema.String, Schema.String);
const Order = Schema.Struct({ item: Schema.String, notes: Notes });
const decodeOrder = Schema.decodeUnknownSync(Order);

const order = defineFunction({
  description: "Places an order with notes.",
  error: NeedsPersonApproval,
  id: "shop::order::place",
  input: Order,
  onBehalf: "spends",
  output: Schema.Struct({ placed: Schema.Boolean }),
});

const placed: (typeof Order.Type)[] = [];
const orderLive = implement(order, (input) =>
  Effect.gen(function* placeOrder() {
    yield* requirePersonApproval(order);
    placed.push(input);
    return { placed: true };
  })
);

const gate = new GateStandIn();
const fromSession = { metadata: { __harness_session: "s_1" } };

let ownKeys = 0;
/** The order with `key` in its notes, read as the key self-test reads its second object. */
const readAsTheSelfTest = (key: string) => {
  ownKeys += 1;
  const first = `first-${ownKeys}`;
  const before = JSON.stringify({
    item: "milk",
    notes: { [first]: "", "\\": "" },
  });
  JSON.parse(before);
  const sent = {
    item: "milk",
    notes: { [first]: "", [key]: "leave at the door" },
  };
  const text = JSON.stringify(sent);
  return { read: decodeOrder(JSON.parse(text)), sent };
};

const place = async (input: typeof Order.Type) =>
  await Effect.runPromise(
    Effect.result(call(order, input, fromSession)).pipe(
      Effect.provide(
        serve(orderLive, gate.consume, engineInfo(true)).pipe(
          Layer.provideMerge(testLayer({ caller: { worker: "harness" } }))
        )
      )
    )
  );

for (const key of ["\t", "\n", '"']) {
  test(`arguments with the key ${JSON.stringify(key)}: refused with the receipt unspent on a runtime that fails the key self-test, else placed exactly as allowed`, async () => {
    gate.clear();
    placed.length = 0;
    const { read, sent } = readAsTheSelfTest(key);
    gate.allow(order, sent, "s_1");
    const result = await place(read);
    if (keysGuarded() && JSON.stringify(read) !== JSON.stringify(sent)) {
      assert.ok(result._tag === "Failure", "placed");
      assert.ok(result.failure instanceof CallFailed, String(result.failure));
      assert.equal(result.failure.code, "invalid_input");
      assert.match(result.failure.message, /key not readable on this runtime/u);
      assert.deepEqual(placed, []);
      assert.equal(gate.size, 1, "the person's receipt was spent");
      return;
    }
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.deepEqual(placed, [sent], "placed with other arguments");
  });
}
