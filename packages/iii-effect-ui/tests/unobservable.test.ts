// A function that says `observable: false` among what a page observes: iii refuses it, so the page's
// own test fails there, and a page that runs all the same says so once and goes on without it.
import assert from "node:assert/strict";

import * as Effect from "effect/Effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";
import { test, vi } from "vitest";

import { changes, events, live, query } from "../src/index.ts";
import { fakeConsole } from "../src/testing.ts";

const contract = {
  description: "Words.",
  input: Schema.Struct({}),
  output: Schema.Struct({}),
} as const;
const list = defineFunction({ ...contract, id: "words::list" });
const add = defineFunction({ ...contract, id: "words::add" });
const paste = defineFunction({
  ...contract,
  id: "words::paste",
  observable: false,
});
const REFUSED = /^Error: words::paste says observable: false/u;

/** The package as a page loads it: a copy no test's stand-in has touched. */
const running = async () => {
  vi.resetModules();
  return await import("../src/index.ts");
};

test("in a test, whatever names a function nobody can observe fails where it is named", () => {
  assert.throws(() => query(list, {}, [add, paste]), REFUSED);
  assert.throws(() => live(() => Effect.void, [paste]), REFUSED);
  assert.throws(() => changes([paste]), REFUSED);
  assert.throws(() => events(paste), REFUSED);
  query(list, {}, [add], { outdatedBy: [paste] });
});

test("a page loaded before the test's stand-in fails it as well", async () => {
  const page = await running();
  page.query(list, {}, [paste]);
  await assert.rejects(import("../src/testing.ts"), REFUSED);
});

test("a page that runs says so once, and observes the rest", async ({
  onTestFinished,
}) => {
  const warned = vi.spyOn(console, "warn");
  onTestFinished(() => {
    warned.mockRestore();
  });
  const page = await running();
  const engine = fakeConsole(() => ({}));
  const registry = AtomRegistry.make({
    initialValues: [[page.consoleClient, engine.iii]],
  });
  const reads = [
    page.query(list, {}, [add, paste]),
    page.query(list, {}, [paste, add]),
  ];
  await Promise.all(
    reads.map(async (words) => {
      registry.mount(words);
      await Effect.runPromise(AtomRegistry.getResult(registry, words));
    })
  );
  assert.deepEqual(
    engine.observers.map(({ source }) => source),
    [add.id, add.id]
  );
  assert.deepEqual(warned.mock.calls, [
    ["[iii-ui] words::paste is observable: false, not observed"],
  ]);
});
