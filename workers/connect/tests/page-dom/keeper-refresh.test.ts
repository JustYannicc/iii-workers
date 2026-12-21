// @vitest-environment happy-dom
import assert from "node:assert/strict";

import * as Effect from "effect/Effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { fakeConsole } from "iii-effect-ui/testing";
import { test } from "vitest";

import { CHECK_NOW, checkKeeper, keeperShown } from "../../ui/src/keeper.ts";
import {
  checkInstalledVault,
  installations,
  installed,
} from "../../ui/src/state.ts";
import { answers, vault } from "../service-answers.ts";

const focusTab = async (registry: AtomRegistry.AtomRegistry) => {
  const started = Promise.withResolvers<undefined>();
  const unsubscribe = registry.subscribe(keeperShown, (read) => {
    if (read.waiting) {
      started.resolve(undefined);
    }
  });
  window.dispatchEvent(new Event("focus"));
  await started.promise;
  unsubscribe();
};

test("only button presses request fresh status across tab focus and Settings close", async ({
  onTestFinished,
}) => {
  const reply = answers([{ worker: vault.worker, needs: vault.needs }]);
  let count = 0;
  const client = fakeConsole((id, payload) => {
    if (id === "connect::keeper::status") {
      count += 1;
      return { keeper: "onepassword", state: "working", kept_there: count };
    }
    return reply(id, payload);
  });
  const registry = client.registry();
  onTestFinished(() => {
    registry.dispose();
  });
  registry.mount(installations);
  const read = async () => {
    const answer = await Effect.runPromise(
      AtomRegistry.getResult(registry, keeperShown, { suspendOnWaiting: true })
    );
    return answer.kept_there;
  };
  await Effect.runPromise(AtomRegistry.getResult(registry, installed));
  assert.equal(await read(), 1);
  registry.set(checkKeeper, CHECK_NOW);
  assert.equal(registry.get(installations).keeper?.kept_there, 1);
  assert.equal(await read(), 2);
  await focusTab(registry);
  assert.equal(await read(), 3);
  registry.set(checkInstalledVault, "settings");
  await Effect.runPromise(
    AtomRegistry.getResult(registry, checkInstalledVault, {
      suspendOnWaiting: true,
    })
  );
  await Effect.runPromise(
    AtomRegistry.getResult(registry, installed, { suspendOnWaiting: true })
  );
  assert.equal(registry.get(installations).keeper?.kept_there, 4);
  registry.set(checkKeeper, CHECK_NOW);
  assert.equal(await read(), 5);
  assert.deepEqual(
    client.calls
      .filter(({ functionId }) => functionId === "connect::keeper::status")
      .map(({ payload }) => payload),
    [{}, { fresh: true }, {}, {}, { fresh: true }]
  );
});

test("a normal refresh after a failed retry cannot override the app's reported status", async ({
  onTestFinished,
}) => {
  const reply = answers([vault]);
  let fail = false;
  let reconfigured = false;
  const client = fakeConsole((id, payload) => {
    if (reconfigured && id === "connect::keeper::status") {
      return {
        keeper: "onepassword",
        state: "needs_attention",
        reason: "vault_not_found",
      };
    }
    if (fail && id === "connect::keeper::status") {
      throw new Error("unavailable");
    }
    return reply(id, payload);
  });
  const registry = client.registry();
  onTestFinished(() => {
    registry.dispose();
  });
  registry.mount(installations);
  registry.mount(checkInstalledVault);
  await Effect.runPromise(AtomRegistry.getResult(registry, installed));
  const check = async (source?: "settings") => {
    registry.set(checkInstalledVault, source);
    const succeeded = await Effect.runPromise(
      AtomRegistry.getResult(registry, checkInstalledVault, {
        suspendOnWaiting: true,
      })
    );
    await Effect.runPromise(
      AtomRegistry.getResult(registry, installed, { suspendOnWaiting: true })
    );
    assert.equal(succeeded, !fail);
    return registry.get(installations).apps[0]?.status?.state;
  };
  assert.equal(await check(), "working");
  await focusTab(registry);
  await Effect.runPromise(
    AtomRegistry.getResult(registry, keeperShown, { suspendOnWaiting: true })
  );
  assert.equal(registry.get(installations).apps[0]?.status?.state, "working");
  fail = true;
  assert.equal(await check(), "needs_attention");
  assert.equal(await check("settings"), "needs_attention");
  fail = false;
  assert.equal(await check("settings"), "needs_attention");
  assert.equal(await check(), "working");
  reconfigured = true;
  assert.equal(await check("settings"), "needs_attention");
  assert.deepEqual(
    client.calls
      .filter(({ functionId }) => functionId === "connect::keeper::status")
      .map(({ payload }) => payload),
    [{ fresh: true }, {}, { fresh: true }, {}, {}, { fresh: true }, {}]
  );
});
