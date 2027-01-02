import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import { test } from "vitest";

import { setFailureWireModeForTests } from "../src/failure-wire-mode.ts";
import {
  CallFailed,
  call,
  defineFunction,
  implement,
  serve,
  testLayer,
} from "../src/index.ts";
import type { FunctionSpec } from "../src/index.ts";
import { decodeOutput } from "../src/wire-call.ts";

const Row = Schema.Struct({
  count: Schema.Int,
  name: Schema.String.check(
    Schema.makeFilter((name) => name.length < 5 || `too long: ${name}`)
  ),
}).annotate({ identifier: "Row" });
const read = defineFunction({
  description: "Reads the rows.",
  id: "test::read",
  input: Schema.Struct({}),
  output: Schema.Struct({
    by_name: Schema.Record(Schema.String, Row),
    rows: Schema.Array(Row),
  }),
  readOnly: true,
});

// With a more permissive worker the same answer reaches the caller's decoder.
const loose = defineFunction({ ...read, output: Schema.Json });
const failure = async <A>(
  worker: FunctionSpec<Record<string, never>, A, never>,
  answer: A
) => {
  const result = await Effect.runPromise(
    Effect.result(call(read, {})).pipe(
      Effect.provide(
        serve(implement(worker, () => Effect.succeed(answer))).pipe(
          Layer.provideMerge(testLayer())
        )
      )
    )
  );
  assert.ok(result._tag === "Failure" && result.failure instanceof CallFailed);
  return result.failure;
};

const fine = { count: 1, name: "ok" };
const cases = [
  ...["private key", "rows", "name"].map((key) => ({
    answer: { by_name: { [key]: { ...fine, count: 1.5 } }, rows: [] },
    place: "by_name[…].count",
  })),
  {
    answer: { by_name: {}, rows: [fine, { ...fine, name: "private value" }] },
    place: "rows[1].name",
  },
];

for (const format of ["legacy", "redacted"] as const) {
  test(`${format}: both sides hide record keys, even names of fields, and a check's own words`, async ({
    onTestFinished,
  }) => {
    onTestFinished(setFailureWireModeForTests(format));
    await Promise.all(
      cases.map(async ({ answer, place }) => {
        const written = await failure(loose, answer);
        assert.equal(written.code, "invalid_output");
        assert.equal(written.functionId, read.id);
        assert.equal(
          written.message,
          `The answer of test::read does not fit its contract (at ${place})`
        );
        const unwritten = await failure(read, answer);
        assert.equal(unwritten.code, "answer_unwritten");
        assert.equal(
          unwritten.message,
          `test::read read what it was asked for, and its answer could not be written as its contract has it (at ${place}): it only reads, so it may be called again`
        );
      })
    );
  });
}

test("only structs that declare a field determine its children, unless a record can take the name", () => {
  const email = "someone@example.com";
  const first = Schema.Struct({ first: Row });
  const structs = Schema.Union([Schema.Struct({ second: Row }), first]);
  const withRecord = Schema.Union([first, Schema.Record(Schema.String, Row)]);
  for (const [schema, key, place] of [
    [structs, "first", "group.first.name"],
    [structs, email, "group[…][…]"],
    [withRecord, "first", "group[…][…]"],
    [withRecord, email, "group[…][…]"],
  ] as const) {
    const spec = defineFunction({
      ...read,
      output: Schema.Struct({ group: schema }).check(
        Schema.makeFilter(() => ({
          issue: "private reason",
          path: ["group", key, "name"],
        }))
      ),
    });
    const failed = Effect.runSync(
      Effect.flip(
        decodeOutput(spec, {
          group: { first: fine, [key]: fine },
        })
      )
    );
    assert.equal(
      failed.message,
      `The answer of test::read does not fit its contract (at ${place})`
    );
  }
});

test("branches agree on the first field but disagree on the next and hide the rest", () => {
  const spec = defineFunction({
    ...read,
    output: Schema.Union([
      Schema.Struct({ group: Schema.Struct({ first: Row }) }),
      Schema.Struct({ group: Schema.Record(Schema.String, Row) }),
    ]).check(
      Schema.makeFilter(() => ({
        issue: "private reason",
        path: ["group", "first", "name"],
      }))
    ),
  });
  const result = Effect.runSync(
    Effect.result(decodeOutput(spec, { group: { first: fine } }))
  );
  assert.ok(result._tag === "Failure");
  assert.equal(
    result.failure.message,
    "The answer of test::read does not fit its contract (at group[…][…])"
  );
});

test("a field that may be null is still named, and a record that may be null is not", () => {
  const spec = defineFunction({
    ...read,
    output: Schema.Struct({
      by_name: Schema.NullOr(Schema.Record(Schema.String, Row)),
      row: Schema.NullOr(Row),
    }),
  });
  const placed = [
    [{ by_name: null, row: { ...fine, count: 1.5 } }, "row.count"],
    [
      { by_name: { row: { ...fine, count: 1.5 } }, row: null },
      "by_name[…].count",
    ],
  ] as const;
  for (const [answer, place] of placed) {
    const result = Effect.runSync(Effect.result(decodeOutput(spec, answer)));
    assert.ok(result._tag === "Failure");
    assert.equal(
      result.failure.message,
      `The answer of test::read does not fit its contract (at ${place})`
    );
  }
});

test("an object with a record beside its own fields hides even a declared key", () => {
  const spec = defineFunction({
    ...read,
    output: Schema.StructWithRest(Schema.Struct({ count: Schema.Int }), [
      Schema.Record(Schema.String, Schema.Int),
    ]),
  });
  const result = Effect.runSync(
    Effect.result(decodeOutput(spec, { count: 1.5 }))
  );
  assert.ok(result._tag === "Failure");
  assert.equal(
    result.failure.message,
    "The answer of test::read does not fit its contract (at […])"
  );
});
