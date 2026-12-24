// Contracts and settings refuse schemas whose JSON form admits NaN and ±Infinity, and a contract
// refuses a `refuses` that is not on a write marked onBehalf.
import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import { test } from "vitest";

import { defineFunction, defineSettings } from "../src/index.ts";
import type { OnBehalf } from "../src/index.ts";
import { viewMetadata } from "../src/view.ts";

const Ok = Schema.Struct({ amount: Schema.Finite, count: Schema.Int });
// @effect-diagnostics-next-line schemaNumber:off -- Schema.Number is what defineFunction and defineSettings must refuse
const Bad = Schema.Struct({ amount: Schema.Number });
const advice =
  /admits NaN and ±Infinity at .*amount.*use Schema\.Finite, or Schema\.Int/u;

test("a contract with Schema.Number anywhere is refused, with what to use instead", () => {
  for (const place of ["input", "output", "error"] as const) {
    assert.throws(
      () =>
        defineFunction({
          description: "x",
          id: `test::${place}`,
          input: Ok,
          output: Ok,
          [place]:
            place === "error"
              ? Schema.Struct({
                  _tag: Schema.Literal("E"),
                  // @effect-diagnostics-next-line schemaNumber:off -- Schema.Number is what defineFunction and defineSettings must refuse
                  amount: Schema.Number,
                })
              : Bad,
        }),
      (thrown: unknown) =>
        thrown instanceof Error &&
        thrown.message.startsWith(`test::${place} ${place}:`) &&
        advice.test(thrown.message)
    );
  }
});

test("a contract with Schema.Finite and Schema.Int is accepted", () => {
  assert.doesNotThrow(() =>
    defineFunction({ description: "x", id: "test::ok", input: Ok, output: Ok })
  );
});

test("settings with Schema.Number are refused the same way", () => {
  assert.throws(
    () =>
      defineSettings({
        description: "x",
        schema: Schema.Struct({
          // @effect-diagnostics-next-line schemaNumber:off -- Schema.Number is what defineFunction and defineSettings must refuse
          amount: Schema.Number.pipe(
            Schema.withDecodingDefaultKey(Effect.succeed(1))
          ),
        }),
      }),
    (thrown: unknown) => thrown instanceof Error && advice.test(thrown.message)
  );
  assert.doesNotThrow(() =>
    defineSettings({
      description: "x",
      schema: Schema.Struct({
        amount: Schema.Finite.pipe(
          Schema.withDecodingDefaultKey(Effect.succeed(1))
        ),
      }),
    })
  );
});

const marked = (fields: {
  readonly onBehalf?: OnBehalf;
  readonly refuses?: string;
  readonly approvedBy?: string;
}) =>
  defineFunction({
    description: "x",
    id: "test::order",
    input: Ok,
    output: Ok,
    ...fields,
  });

test("refuses is kept beside every onBehalf mark, and stays off the registration", () => {
  for (const onBehalf of [
    "spends",
    "sends",
    "acts_physically",
    "administers",
    "sends_to_person",
    "nobody_else",
  ] as const) {
    const spec = marked({ onBehalf, refuses: "Ordering is not built yet" });
    assert.equal(spec.refuses, "Ordering is not built yet");
    // The engine sees what the function does in a person's name, not that its route is missing.
    assert.deepEqual(viewMetadata(spec, "test"), { on_behalf: onBehalf });
  }
  assert.equal(marked({ onBehalf: "nobody_else" }).onBehalf, "nobody_else");
});

test("approvedBy names the hub of a send, spend or physical act, and is kept", () => {
  for (const onBehalf of ["spends", "sends", "acts_physically"] as const) {
    assert.equal(
      marked({ approvedBy: "hub::send", onBehalf }).approvedBy,
      "hub::send"
    );
  }
  assert.equal(marked({ onBehalf: "sends" }).approvedBy, undefined);
});

test("approvedBy on any other mark, without a mark, or blank, is refused", () => {
  const other =
    /test::order: approvedBy is only for a write marked onBehalf "spends", "sends" or "acts_physically"/u;
  for (const onBehalf of [
    "administers",
    "sends_to_person",
    "nobody_else",
  ] as const) {
    assert.throws(
      () => marked({ approvedBy: "hub::send", onBehalf, refuses: "Not yet" }),
      other,
      onBehalf
    );
  }
  assert.throws(() => marked({ approvedBy: "hub::send" }), other);
  assert.throws(
    () => marked({ approvedBy: " ", onBehalf: "sends" }),
    /test::order: approvedBy needs the hub function's full id/u
  );
});

test("an administers write without refuses is refused: it always refuses for now", () => {
  assert.throws(
    () => marked({ onBehalf: "administers" }),
    /test::order: onBehalf "administers" always refuses for now; say why with refuses: "…" and serve it with person-approval's refusing/u
  );
  assert.equal(
    marked({ onBehalf: "administers", refuses: "No approval bounds it" })
      .onBehalf,
    "administers"
  );
});

test("refuses on a readOnly function, without a mark, or without a reason, is refused", () => {
  const refused =
    /test::order: refuses is only for a write, marked onBehalf as what it would be; never for one that is readOnly or unmarked/u;
  assert.throws(() => marked({ refuses: "Not built" }), refused);
  assert.throws(
    () =>
      defineFunction({
        description: "x",
        id: "test::order",
        input: Ok,
        onBehalf: "nobody_else",
        output: Ok,
        readOnly: true,
        refuses: "Not built",
      }),
    refused
  );
  assert.throws(
    () => marked({ onBehalf: "spends", refuses: "  " }),
    /test::order: refuses needs the reason/u
  );
});

test("returnsCredential is kept and goes on the registration; blank is refused", () => {
  const spec = defineFunction({
    description: "x",
    id: "test::codes",
    input: Ok,
    output: Ok,
    readOnly: true,
    returnsCredential: "An administrator handing codes to a locked-out user",
  });
  assert.equal(
    spec.returnsCredential,
    "An administrator handing codes to a locked-out user"
  );
  assert.deepEqual(viewMetadata(spec, "test"), {
    read_only: true,
    returns_credential: "An administrator handing codes to a locked-out user",
  });
  assert.throws(
    () =>
      defineFunction({
        description: "x",
        id: "test::codes",
        input: Ok,
        output: Ok,
        returnsCredential: " ",
      }),
    /test::codes: returnsCredential needs who the credential is for/u
  );
});

test("a flow's declaration goes on the registration", () => {
  const flow = { id: "orders", stages: [] };
  const spec = defineFunction({
    description: "x",
    flow,
    id: "orders::get",
    input: Ok,
    output: Ok,
    readOnly: true,
  });
  assert.deepEqual(viewMetadata(spec, "test"), { flow, read_only: true });
});
