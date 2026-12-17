import assert from "node:assert/strict";

import { Effect } from "effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { fakeConsole } from "iii-effect-ui/testing";
import { test } from "vitest";

import { poolMode } from "../src/pool-contracts.ts";
import { mode } from "../ui/src/state.ts";

test("checking the gateway mode never asks for personal data, even for an unknown mode", async (context) => {
  const host = fakeConsole(() => ({ mode: "team" }));
  const invalid = fakeConsole(() => ({ mode: "other" }));
  const live = host.registry();
  const broken = invalid.registry();
  context.onTestFinished(() => {
    live.dispose();
    broken.dispose();
  });
  live.mount(mode);
  broken.mount(mode);
  assert.deepEqual(
    await Effect.runPromise(AtomRegistry.getResult(live, mode)),
    { mode: "team" }
  );
  await assert.rejects(Effect.runPromise(AtomRegistry.getResult(broken, mode)));
  for (const client of [host, invalid]) {
    assert.deepEqual(client.calls, [{ functionId: poolMode.id, payload: {} }]);
  }
});
