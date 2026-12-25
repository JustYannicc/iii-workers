import assert from "node:assert/strict";

import { Schema } from "effect";
import { test } from "vitest";

import { defineFunction } from "../packages/iii-effect/src/contract.ts";
import { engineFieldFindings } from "./engine-field.ts";

const Rest = Schema.Record(Schema.String, Schema.Json);
const shelf = Schema.Struct({
  id: Schema.String.check(Schema.isPattern(/^\d+$/u)),
  name: Schema.optionalKey(Schema.String),
});
const open = Schema.StructWithRest(shelf, [Rest]);

const taking = (input: Schema.Codec<unknown, unknown>) =>
  engineFieldFindings([
    defineFunction({
      description: "Names a shelf.",
      id: "shop::name",
      input,
      output: Schema.Struct({}),
    }),
  ]);
/** An input that refuses what it does not know, but for these. */
const strict = (...known: readonly string[]) =>
  open.check(
    Schema.makeFilter((call) => {
      const other = Object.keys(call).find(
        (name) => !Object.hasOwn(shelf.fields, name) && !known.includes(name)
      );
      return other === undefined || `it takes no field ${other}`;
    })
  );
const NOTHING = { problems: [], untried: 0 };

test("a struct drops the engine's field, and an open input takes it", () => {
  assert.deepEqual(taking(shelf), NOTHING);
  assert.deepEqual(taking(open), NOTHING);
  assert.deepEqual(taking(strict("_caller_worker_id")), NOTHING);
});

test("an input that refuses the engine's field is named, with what it says and the fix", () => {
  const { problems, untried } = taking(strict());
  assert.equal(untried, 0);
  assert.equal(problems.length, 1);
  assert.match(
    problems[0] ?? "",
    /^shop::name refuses every call that comes through the engine.*it takes no field _caller_worker_id.*Fix: leave out that one name/u
  );
});

test("a union, one of whose forms is strict, is asked too", () => {
  const either = Schema.Union([strict(), Schema.Struct({ all: Schema.Null })]);
  assert.equal(taking(either).problems.length, 1);
});

test("an input that takes no call made from its schema is counted, not failed", () => {
  const never = open.check(
    Schema.makeFilter(() => "only on the shop's own birthday")
  );
  assert.deepEqual(taking(never), { problems: [], untried: 1 });
});

test("a refusal that names the field fails, though no call was found that the input takes", () => {
  const { problems } = taking(
    strict().check(Schema.makeFilter(() => "only on the shop's own birthday"))
  );
  assert.equal(problems.length, 1);
});
