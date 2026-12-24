// The records of a state scope that say whose they are: one account's go, and one written since it
// was read, as when the name is another account's by now, stays.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { memoryState, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import { ownedIn } from "../src/index.ts";
import type { Owner } from "../src/index.ts";

const ownerOf = (id: string) => ({
  account: "work",
  account_id: id,
  connected_at: "2026-12-01T00:00:00.000Z",
});
const at = (key: string) => ({ key, scope: "walks" });

const world = () => {
  const state = memoryState();
  const put = (
    key: string,
    value: { readonly owner?: Owner; readonly page: number }
  ) => {
    state("state::set", { ...at(key), value });
  };
  put("work", { owner: ownerOf("gone"), page: 1 });
  put("home", { owner: ownerOf("other"), page: 1 });
  put("nobody", { page: 1 });
  let beforeSwap: (() => void) | undefined;
  const run = async <A, E>(program: Effect.Effect<A, E, IIIWorker>) =>
    await Effect.runPromise(
      program.pipe(
        Effect.provide(
          testLayer({
            intercept: (made, proceed) =>
              Effect.suspend(() => {
                if (made.functionId === "state::compare-and-set") {
                  beforeSwap?.();
                }
                return proceed;
              }),
            state,
          })
        )
      )
    );
  return {
    keys: () => state("state::list_keys", { scope: "walks" })?.value,
    put,
    run,
    whenSwapping: (then: () => void) => {
      beforeSwap = then;
    },
  };
};

test("one account's record goes, and another's and nobody's stay", async () => {
  const w = world();
  await w.run(ownedIn("walks").forget(ownerOf("gone")));
  assert.deepEqual(w.keys(), { keys: ["home", "nobody"] });
});

test("a record written since it was read stays", async () => {
  const w = world();
  w.whenSwapping(() => {
    w.put("work", { owner: ownerOf("new"), page: 1 });
  });
  await w.run(ownedIn("walks").forget(ownerOf("gone")));
  const owners = await w.run(ownedIn("walks").owners);
  assert.deepEqual(owners.map(({ account_id }) => account_id).toSorted(), [
    "new",
    "other",
  ]);
});
