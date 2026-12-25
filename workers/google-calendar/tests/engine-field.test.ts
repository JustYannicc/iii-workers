// The field the engine adds to every payload is not one the caller sent: a call that has it is taken,
// and any other field its contract does not have is refused as before.
import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import { call, defineFunction, implement, serve, testLayer } from "iii-effect";
import { describeContract } from "person-approval/contract";
import { test } from "vitest";

import { FieldNotTaken } from "../src/common.ts";
import { describing, takesAll } from "../src/takes.ts";

const Call = Schema.Record(Schema.String, Schema.Json);
const about = {
  description: "Tries what a call may hold.",
  error: FieldNotTaken,
  id: "google-calendar::tried",
  output: Schema.Struct({ id: Schema.String }),
  readOnly: true,
} as const;
const tried = defineFunction({
  ...about,
  input: Schema.Struct({
    guests: Schema.optionalKey(
      Schema.Array(Schema.Struct({ name: Schema.String }))
    ),
    id: Schema.String,
  }),
});
const describeTried = describeContract(tried);
const worker = serve(
  implement(tried, (input) =>
    takesAll(tried, input).pipe(Effect.as({ id: input.id }))
  ),
  describing(describeTried, ({ id }) => ({ says: () => `Try ${id}` }))
);

/** What the engine puts at the top of every payload. */
const ENGINES = { _caller_worker_id: "w1" };
const NESTED = [{ ...ENGINES, name: "Ada" }];

const refusedFor = async (fields: typeof Call.Type) => {
  const result = await Effect.runPromise(
    Effect.result(
      // Sent whatever fields it is given, as the engine hands them over.
      call(defineFunction({ ...about, input: Call }), {
        ...ENGINES,
        id: "a",
        ...fields,
      })
    ).pipe(Effect.provide(worker), Effect.provide(testLayer()))
  );
  if (result._tag === "Success") {
    return [];
  }
  assert.ok(result.failure instanceof FieldNotTaken, String(result.failure));
  return result.failure.fields;
};

test("a call is taken with the engine's field at its top, and refused for any other", async () => {
  assert.deepEqual(await refusedFor({}), []);
  assert.deepEqual(await refusedFor({ colour: "red" }), ["colour"]);
  assert.deepEqual(await refusedFor({ _note: "kept" }), [
    "a field of another name",
  ]);
  assert.deepEqual(await refusedFor({ guests: NESTED }), [
    "a field of another name",
  ]);
});

const lineOf = async (fields: typeof Call.Type) => {
  const { summary } = await Effect.runPromise(
    call(
      defineFunction({
        description: describeTried.description,
        id: describeTried.id,
        input: Schema.Struct({ arguments: Call }),
        output: describeTried.output,
        readOnly: true,
      }),
      { arguments: { ...ENGINES, id: "a", ...fields } }
    ).pipe(Effect.provide(worker), Effect.provide(testLayer()))
  );
  return summary;
};

test("the line of a held call says the same of its arguments", async () => {
  assert.match(await lineOf({}), /^Try a/u);
  assert.match(
    await lineOf({ colour: "red" }),
    /\(colour\): it will be refused/u
  );
  assert.match(await lineOf({ guests: NESTED }), /it will be refused/u);
});
