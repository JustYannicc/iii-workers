// Import only what the page has. The worker entry registers more detail in its own process.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { Effect, Schema } from "effect";
import { test } from "vitest";

import { ENVELOPE_KEY, FORMAT } from "../src/client-entry.ts";
import { CallFailed, defineFunction } from "../src/contract-entry.ts";
import { callFailure, decodeOutput, encodeInput } from "../src/wire-call.ts";

const KEY = "someone@example.com";
const value = { rows: { [KEY]: "private text", title: "title" } };
const Rows = Schema.Struct({
  rows: Schema.Record(
    Schema.String,
    Schema.String.check(
      Schema.makeFilter((text) => `give rows without title, ${KEY} or ${text}`)
    )
  ),
});
const spec = defineFunction({
  description: "Reads rows.",
  error: Schema.TaggedStruct("Refused", { details: Rows }),
  id: "test::read",
  input: Rows,
  inputNames: () => ["title"],
  output: Rows,
});

test("a page omits paths and masks even declared names in a check's words", () => {
  const failed = Effect.runSync(Effect.flip(encodeInput(spec, value)));
  assert.equal(failed.code, "invalid_input");
  assert.equal(
    failed.message,
    "invalid input for test::read: give … without …, … or …"
  );
});

test("the package never says it has no side effects: a worker's bundle would lose the places", () => {
  const manifest = readFileSync(
    new URL("../package.json", import.meta.url),
    "utf-8"
  );
  assert.doesNotMatch(manifest, /"sideEffects"/u);
});

test("a page keeps the library's expectation for a form", () => {
  const form = defineFunction({
    ...spec,
    input: Schema.Struct({ count: Schema.Int }),
  });
  const failed = Effect.runSync(Effect.flip(encodeInput(form, { count: 1.5 })));
  assert.equal(
    failed.message,
    "invalid input for test::read: Expected an integer"
  );
});

test("a page names no key or value when an answer does not fit", () => {
  const failed = Effect.runSync(Effect.flip(decodeOutput(spec, value)));
  assert.equal(failed.code, "invalid_output");
  assert.equal(
    failed.message,
    "The answer of test::read does not fit its contract"
  );
});

test("a page names no key or value when a declared failure does not fit", () => {
  const envelope = new CallFailed({
    code: "invocation_failed",
    functionId: spec.id,
    message: JSON.stringify({
      [ENVELOPE_KEY]: FORMAT,
      failure: { _tag: "Refused", details: value },
      origin: spec.id,
    }),
  });
  const failed = Effect.runSync(Effect.flip(callFailure(spec, envelope)));
  assert.ok(failed instanceof CallFailed);
  assert.equal(failed.code, "undecodable_failure");
  assert.equal(
    failed.message,
    "test::read failed with Refused, which this caller's contract cannot decode"
  );
});
