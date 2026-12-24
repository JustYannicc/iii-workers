// The page's data over an in-memory console client: read once, and again when the worker says so.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { AtomRegistry } from "effect/reactivity";
import { fakeConsole } from "iii-effect-ui/testing";
import { test } from "vitest";

import { board } from "../ui/src/state.ts";

test("the page shows what each repository is doing, and follows when that changes", async () => {
  let state = "waiting";
  const console = fakeConsole(() => ({
    label: "iii",
    problem: null,
    repositories: [
      { last_job: null, repository: "Ada/jobs", state, why: null },
    ],
  }));
  const registry = console.registry();
  registry.mount(board);
  const before = await Effect.runPromise(
    AtomRegistry.getResult(registry, board)
  );
  assert.equal(before.repositories[0]?.state, "waiting");
  state = "running";
  await console.fire("github-runner::on-status-changed");
  const after = await Effect.runPromise(
    AtomRegistry.getResult(registry, board, { suspendOnWaiting: true })
  );
  assert.equal(after.repositories[0]?.state, "running");
});
