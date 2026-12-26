// `droppedByWrites` names each write that drops a field it does not know, and has nothing to say where every
// one of a worker's writes refuses it.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import type { WireSchema } from "iii-effect/contract";
import { test } from "vitest";

import { takesOnly } from "../src/line.ts";
import { droppedByWrites } from "../src/testing.ts";

const Named = Schema.Struct({ name: Schema.String });
const write = (id: string, input: WireSchema<typeof Named.Type>) =>
  defineFunction({
    description: "",
    id,
    input,
    onBehalf: "nobody_else",
    output: Schema.Struct({}),
  });
const closed = write("test::closed", takesOnly(Named));
const open = write("test::open", Named);
const reads = defineFunction({
  description: "",
  id: "test::reads",
  input: Named,
  output: Schema.Struct({}),
  readOnly: true,
});
const call = { name: "Ada" };

test("writes that refuse such a field pass, and reads and other exports are left out", () => {
  assert.deepEqual(
    droppedByWrites({
      calls: { "test::closed": call },
      exported: [Named, closed, reads, "test::words"],
    }),
    []
  );
});

test("one that drops it is named, unless it says why it takes more", () => {
  const calls = { "test::closed": call, "test::open": call };
  assert.deepEqual(droppedByWrites({ calls, exported: [closed, open] }), [
    "test::open takes a field it does not know without a word: input: takesOnly(…)",
  ]);
  const why = "The engine adds fields of its own.";
  assert.deepEqual(
    droppedByWrites({
      calls,
      exported: [closed, open],
      takesMore: { "test::open": why },
    }),
    []
  );
  assert.deepEqual(
    droppedByWrites({
      calls,
      exported: [closed, open],
      takesMore: { "test::closed": why, "test::open": why },
    }),
    ["test::closed refuses such a field: take it off takesMore"]
  );
});

test("a write without a call, a call it does not take and one of no write are named", () => {
  assert.deepEqual(
    droppedByWrites({
      calls: { "test::gone": call, "test::open": { name: 1 } },
      exported: [closed, open],
    }),
    [
      "test::closed has no call to try: give one in calls",
      "test::open does not take the call given for it",
      "test::gone is no write of these contracts",
    ]
  );
});
