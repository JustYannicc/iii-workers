// The state worker's contracts and its in-memory twin: the twin answers as iii 0.27.1's state
// worker does, and the contracts' JSON forms are the request and response the engine shows.
import assert from "node:assert/strict";
import { test } from "node:test";

import { jsonFormat } from "../src/contract.ts";
import { memoryState } from "../src/index.ts";
import {
  stateGet,
  stateKeys,
  stateSet,
  stateSwap,
  stateTake,
} from "../src/state.ts";

const answer = (
  state: ReturnType<typeof memoryState>,
  functionId: string,
  payload: unknown
) => state(functionId, payload)?.value;

const at = { key: "k", scope: "s" };

await test("state::set stores whatever is there and answers the new and the old value", () => {
  const state = memoryState();
  assert.deepEqual(answer(state, stateSet.id, { ...at, value: { a: 1 } }), {
    new_value: { a: 1 },
    old_value: null,
  });
  assert.deepEqual(answer(state, stateSet.id, { ...at, value: "b" }), {
    new_value: "b",
    old_value: { a: 1 },
  });
  assert.equal(answer(state, stateGet.id, at), "b");
});

await test("state::list_keys lists a scope's keys in the order they were first set, a null one too", () => {
  const state = memoryState();
  for (const [key, value] of [
    ["b", 1],
    ["a", null],
    ["c", 3],
    ["b", 2],
  ] as const) {
    answer(state, stateSet.id, { key, scope: "s", value });
  }
  answer(state, stateTake.id, { key: "c", scope: "s" });
  assert.deepEqual(answer(state, stateKeys.id, { scope: "s" }), {
    keys: ["b", "a"],
  });
  assert.deepEqual(answer(state, stateKeys.id, { scope: "empty" }), {
    keys: [],
  });
});

await test("compare-and-set treats a stored null as absent, with or without expected null", () => {
  const state = memoryState();
  answer(state, stateSet.id, { ...at, value: null });
  assert.deepEqual(answer(state, stateSwap.id, { ...at, value: 1 }), {
    swapped: true,
  });
  answer(state, stateSet.id, { ...at, value: null });
  assert.deepEqual(
    answer(state, stateSwap.id, { ...at, expected: null, value: 2 }),
    { swapped: true }
  );
  assert.deepEqual(answer(state, stateSwap.id, { ...at, value: 3 }), {
    current: 2,
    swapped: false,
  });
});

await test("the set and list_keys contracts take and return what the state worker's do", () => {
  assert.deepEqual(jsonFormat(stateSet.input), {
    additionalProperties: true,
    properties: {
      key: { type: "string" },
      scope: { type: "string" },
      value: {},
    },
    required: ["key", "scope", "value"],
    type: "object",
  });
  assert.deepEqual(jsonFormat(stateSet.output), {
    additionalProperties: true,
    properties: {
      new_value: {},
      old_value: { anyOf: [{}, { type: "null" }] },
    },
    required: ["new_value"],
    type: "object",
  });
  assert.deepEqual(jsonFormat(stateKeys.input), {
    additionalProperties: true,
    properties: { scope: { type: "string" } },
    required: ["scope"],
    type: "object",
  });
  assert.deepEqual(jsonFormat(stateKeys.output), {
    additionalProperties: true,
    properties: { keys: { items: { type: "string" }, type: "array" } },
    required: ["keys"],
    type: "object",
  });
});
