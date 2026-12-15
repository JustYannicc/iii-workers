// What a discovered service's answer keeps is what is copied out of it, and nothing else: fields
// not declared, values not of their declared type and inherited properties are dropped, and a
// field named __proto__ is a field like any other.
import assert from "node:assert/strict";

import { Predicate } from "effect";
import { test } from "vitest";

import { copiedOut } from "../src/answer-kept.ts";
import type { Kept } from "../src/answer-kept.ts";

// A computed key: in an object literal, a bare __proto__ sets the prototype and is no field.
const NOTE: Kept = {
  fields: { ["__proto__"]: "string", count: "number", note: "string" },
};

test("only the declared fields of their declared types are copied", () => {
  const copy = copiedOut(NOTE, {
    count: Number.POSITIVE_INFINITY,
    extra: "dropped",
    note: 7,
  });
  assert.deepEqual(copy?.value, {});
});

test("a field named __proto__ is copied as a field, not as the copy's prototype", () => {
  const answer: unknown = JSON.parse('{"__proto__": "kept", "note": "too"}');
  const copy = copiedOut(NOTE, answer);
  const value = copy?.value;
  assert.ok(Predicate.isObject(value));
  assert.ok(Object.hasOwn(value, "__proto__"));
  assert.equal(Object.getPrototypeOf(value), Object.prototype);
  assert.equal(JSON.stringify(value), '{"__proto__":"kept","note":"too"}');
});

test("an inherited property is never copied", () => {
  const answer: unknown = Object.create({ note: "inherited" });
  assert.deepEqual(copiedOut(NOTE, answer)?.value, {});
});

test("an answer not of the declared kind at its top is nothing", () => {
  assert.equal(copiedOut(NOTE, ["a list"]), undefined);
  assert.equal(copiedOut({ list: "string" }, { an: "object" }), undefined);
});
