import assert from "node:assert/strict";

import { Effect } from "effect";
import { AtomRegistry } from "effect/reactivity";
import { fakeConsole } from "iii-effect-ui/testing";
import { test } from "vitest";

import { items, removeOrphan } from "../src/contracts.ts";
import { inventory, removeOne } from "../ui/src/state.ts";

test("the page sends only the selected id and reads again without observing removal", async () => {
  const row = {
    createdAt: 1,
    updatedAt: 2,
    id: "a",
    title: "Sample",
    referenced: false,
  };
  let removed = false;
  const console = fakeConsole((id, payload) => {
    if (id === items.id) {
      return { items: removed ? [] : [row] };
    }
    assert.equal(id, removeOrphan.id);
    assert.deepEqual(payload, { id: "a" });
    removed = true;
    return { count: 1, ids: ["a"] };
  });
  const registry = console.registry();
  registry.mount(inventory);
  registry.mount(removeOne);
  const read = async () =>
    await Effect.runPromise(AtomRegistry.getResult(registry, inventory));
  assert.deepEqual(await read(), { items: [row] });
  registry.set(removeOne, "a");
  assert.deepEqual(
    await Effect.runPromise(AtomRegistry.getResult(registry, removeOne)),
    { count: 1, ids: ["a"] }
  );
  assert.deepEqual(await read(), { items: [] });
});
