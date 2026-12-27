import assert from "node:assert/strict";

import * as Effect from "effect/Effect";
import type * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { fakeConsole } from "iii-effect-ui/testing";
import { test, vi } from "vitest";

import {
  CHECK_NOW,
  checkKeeper,
  keeperRead,
  keeperShown,
  vaultStatus,
  withVault,
} from "../ui/src/keeper.ts";
import type { KeeperAnswer } from "../ui/src/keeper.ts";
import { brokenRule } from "./sentence-rule.ts";

/** Waits until an atom's call has answered or failed. */
const settled = async (
  registry: AtomRegistry.AtomRegistry,
  atom: Atom.Atom<AsyncResult.AsyncResult<unknown, unknown>>
) =>
  await Effect.runPromise(
    Effect.exit(
      AtomRegistry.getResult(registry, atom, { suspendOnWaiting: true })
    )
  );

/** Every reason 1Password needs the person for; a reason the words lack fails the type check. */
const ATTENTION_REASONS = [
  "auth_failed",
  "permission_denied",
  "token_file_exposed",
  "token_missing",
  "vault_ambiguous",
  "vault_not_found",
  "vault_not_set",
] as const;

const SERVER: KeeperAnswer = {
  keeper: "server",
  kept_on_server: 3,
  state: "working",
};
const ONEPASSWORD_WORKING: KeeperAnswer = {
  keeper: "onepassword",
  kept_on_server: 2,
  kept_there: 1,
  state: "working",
};

test("the page reads where keys are kept asking nothing new, and Check now asks again with fresh", async () => {
  let answer = SERVER;
  const console = fakeConsole(() => answer);
  const registry = console.registry();
  const unmount = registry.mount(keeperShown);
  await settled(registry, keeperRead);
  assert.deepEqual(console.calls, [
    { functionId: "connect::keeper::status", payload: {} },
  ]);
  answer = ONEPASSWORD_WORKING;
  registry.set(checkKeeper, CHECK_NOW);
  await settled(registry, checkKeeper);
  assert.deepEqual(console.calls.at(-1), {
    functionId: "connect::keeper::status",
    payload: { fresh: true },
  });
  const shown = registry.get(keeperShown);
  assert.equal(shown._tag, "Success");
  assert.deepEqual(
    shown._tag === "Success" ? shown.value : null,
    ONEPASSWORD_WORKING,
    "the row shows what the check answered"
  );
  answer = { keeper: "server", state: "cant_check" };
  await console.fire("connect::tokens::on-store-changed", {});
  await settled(registry, keeperRead);
  const current = registry.get(keeperShown);
  assert.deepEqual(current._tag === "Success" ? current.value : null, answer);
  assert.equal(vaultStatus(answer), undefined);
  answer = SERVER;
  await console.fire("connect::keeper::on-settings-changed", {});
  // The second change within a second is read when that second is over.
  await vi.waitFor(
    () => {
      const changed = registry.get(keeperShown);
      assert.deepEqual(
        changed._tag === "Success" ? changed.value : null,
        SERVER
      );
    },
    { timeout: 5000 }
  );
  assert.deepEqual(console.calls.at(-1)?.payload, {});
  unmount();
});

test("a Check now that fails clears an earlier Working answer", async () => {
  let fail = false;
  const console = fakeConsole(() => {
    if (fail) {
      throw new Error("the bus dropped it");
    }
    return SERVER;
  });
  const registry = console.registry();
  const unmount = registry.mount(keeperShown);
  await settled(registry, keeperRead);
  fail = true;
  registry.set(checkKeeper, CHECK_NOW);
  await settled(registry, checkKeeper);
  const shown = registry.get(keeperShown);
  assert.equal(shown._tag, "Failure");
  unmount();
});

test("only a vault answer confirms access, even with saved records or a working server", () => {
  assert.equal(vaultStatus(SERVER), undefined);
  assert.equal(vaultStatus({ ...SERVER, kept_in_onepassword: 27 }), undefined);
  assert.equal(
    vaultStatus({ ...SERVER, state: "not_in_use" })?.state,
    "working"
  );
  assert.equal(vaultStatus(ONEPASSWORD_WORKING)?.state, "working");
  assert.equal(
    vaultStatus({
      ...SERVER,
      vault: { state: "needs_attention", reason: "auth_failed" },
    })?.state,
    "needs_attention"
  );
  assert.deepEqual(withVault([], SERVER), []);
  assert.deepEqual(withVault([], { keeper: "other", state: "cant_check" }), []);
  assert.deepEqual(
    withVault([], { keeper: "unknown", state: "cant_check" }),
    []
  );
});

const UNCHECKED: ReadonlySet<string> = new Set([
  "unreachable",
  "not_understood",
  "rate_limited",
  "connect_server_unreachable",
]);

test("the fallback explains every refusal in the same words as the installed app", () => {
  for (const reason of [
    ...ATTENTION_REASONS,
    "unreachable",
    "not_understood",
    "rate_limited",
    "connect_server_unreachable",
  ] as const) {
    const state = UNCHECKED.has(reason) ? "cant_check" : "needs_attention";
    const status = vaultStatus({ keeper: "onepassword", state, reason });
    assert.equal(status?.state, state);
    assert.equal(
      status.down,
      reason === "connect_server_unreachable" ? "own_server" : undefined
    );
    assert.ok(status.said !== undefined && status.said.length > 0);
    assert.equal(brokenRule(status.said), undefined);
  }
});
