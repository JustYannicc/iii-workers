// The store over a stand-in port: when it signs in again. A token 1Password refuses (revoked,
// expired) is not kept, and a token that changed since the client signed in is used next call.
import assert from "node:assert/strict";

import { Effect, Result } from "effect";
import { test } from "vitest";

import { storeOver, StoreFailed } from "../src/store.ts";
import type { Port } from "../src/store.ts";

/** A port whose `vaults` fails as 1Password does for a refused token while `refused` holds. */
const portFor = (signIn: number, refused: { now: boolean }): Port => ({
  create: async () => await Promise.resolve(`i${signIn}`),
  read: async () => await Promise.resolve({ tags: [], value: undefined }),
  remove: async () => {
    await Promise.resolve();
  },
  vaults: async () => {
    if (refused.now) {
      throw new Error("invalid service account token");
    }
    return await Promise.resolve([{ id: `v${signIn}`, title: "Secrets" }]);
  },
});

const vaultsOf = async (store: ReturnType<typeof storeOver>) =>
  await Effect.runPromise(Effect.result(store.vaults));

test("a token 1Password refuses is not kept: the next call signs in again", async () => {
  const refused = { now: false };
  let signIns = 0;
  const store = storeOver(async () => {
    signIns += 1;
    return await Promise.resolve(portFor(signIns, refused));
  });
  assert.equal(Result.isSuccess(await vaultsOf(store)), true);
  assert.equal(Result.isSuccess(await vaultsOf(store)), true);
  assert.equal(signIns, 1, "a working client is reused");
  refused.now = true;
  const failed = await vaultsOf(store);
  assert.ok(Result.isFailure(failed));
  assert.ok(failed.failure instanceof StoreFailed);
  assert.equal(failed.failure.kind, "auth");
  refused.now = false;
  const again = await vaultsOf(store);
  assert.ok(Result.isSuccess(again));
  assert.equal(signIns, 2, "signed in again after the refusal");
  assert.deepEqual(again.success, [{ id: "v2", title: "Secrets" }]);
});

test("a token that changed since the client signed in is used on the next call", async () => {
  let signIns = 0;
  let changed = false;
  const store = storeOver(
    async () => {
      signIns += 1;
      changed = false;
      return await Promise.resolve(portFor(signIns, { now: false }));
    },
    () => "present",
    () => changed
  );
  await vaultsOf(store);
  await vaultsOf(store);
  assert.equal(signIns, 1);
  changed = true;
  const after = await vaultsOf(store);
  assert.ok(Result.isSuccess(after));
  assert.equal(signIns, 2);
  assert.deepEqual(after.success, [{ id: "v2", title: "Secrets" }]);
});
