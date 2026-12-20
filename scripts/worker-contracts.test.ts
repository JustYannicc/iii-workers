import assert from "node:assert/strict";

import { Schema } from "effect";
import { test } from "vitest";

import { defineFunction } from "../packages/iii-effect/src/contract.ts";
import { actsFor, definedIds, definedOutside } from "./worker-contracts.ts";

const write = (fields: {
  readonly internal?: boolean;
  readonly private?: boolean;
  readonly visibility?: readonly ("model" | "app")[];
}) =>
  actsFor({
    exported: "save",
    spec: defineFunction({
      description: "Saves.",
      id: "shop::save",
      input: Schema.Struct({ name: Schema.String }),
      output: Schema.Struct({ saved: Schema.Boolean }),
      ...fields,
    }),
  });

test("only an event is exempt: internal and app-only functions say whom they act for too", () => {
  assert.equal(write({ private: true }).event, true);
  assert.equal(write({ internal: true }).event, false);
  assert.equal(write({ visibility: ["app"] }).event, false);
  assert.equal(write({}).event, false);
});

test("ids given defineFunction are read as strings or same-file constants", () => {
  const source = `const SEND = "shop::send";
export const send = defineFunction({ id: SEND, input: Schema.Struct({ id: Schema.String }) });
export const list = defineFunction({ description: "x", id: "shop::list" });
const built = defineFunction({ id: \`shop::\${name}\` });
const plain = defineFunction({ id: \`shop::plain\` });
const typed = defineFunction<Input, Output>({ id: "shop::typed" });`;
  assert.deepEqual(definedIds(source), [
    "shop::send",
    "shop::list",
    "shop::plain",
    "shop::typed",
  ]);
});

test("a function the worker defines outside its exported contracts is named", () => {
  const files = [
    {
      file: "src/hidden.ts",
      source: `const hidden = defineFunction({ id: "shop::hidden" });
const other = defineFunction({ id: "engine::functions::list" });`,
    },
    {
      file: "src/contracts.ts",
      source: `defineFunction({ id: "shop::list" })`,
    },
  ];
  assert.deepEqual(definedOutside(files, "shop", new Set(["shop::list"])), [
    "shop::hidden is defined in src/hidden.ts, but src/contracts.ts does not export it, so the on-behalf rules never see it. Fix: export its contract from src/contracts.ts",
  ]);
  // A router provider's functions under provider::<id>:: are its own too.
  const provider = [
    {
      file: "src/index.ts",
      source: `defineFunction({ id: "provider::sherpa::speak" });
defineFunction({ id: "provider::edge::speak" });`,
    },
  ];
  assert.deepEqual(definedOutside(provider, "provider-sherpa", new Set()), [
    "provider::sherpa::speak is defined in src/index.ts, but src/contracts.ts does not export it, so the on-behalf rules never see it. Fix: export its contract from src/contracts.ts",
  ]);
});
