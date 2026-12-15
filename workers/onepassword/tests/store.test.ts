// The store over a stand-in port: when it signs in again. A token 1Password refuses (revoked,
// expired) is not kept, and a token that changed since the client signed in is used next call.
import assert from "node:assert/strict";
import { setTimeout as pause } from "node:timers/promises";

import { Effect, Redacted, Result } from "effect";
import { test } from "vitest";

import { storeOver, StoreFailed } from "../src/store.ts";
import type { Port } from "../src/store.ts";

/** A port whose `vaults` fails as 1Password does for a refused token while `refused` holds. */
const portFor = (signIn: number, refused: { now: boolean }): Port => ({
  create: async () => await Promise.resolve(`i${signIn}`),
  items: async () => await Promise.resolve([]),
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

/** A port that refuses a write while another is in flight, as 1Password does for one vault. */
const conflictingPort = (outsideConflicts: { left: number }) => {
  let inFlight = 0;
  let made = 0;
  const write = async <A>(done: () => A): Promise<A> => {
    if (inFlight > 0 || outsideConflicts.left > 0) {
      outsideConflicts.left = Math.max(0, outsideConflicts.left - 1);
      throw new Error(
        "data conflict occurred on the server: performing a vault operation"
      );
    }
    inFlight += 1;
    try {
      await pause(20);
      return done();
    } finally {
      inFlight -= 1;
    }
  };
  const port: Port = {
    create: async () =>
      await write(() => {
        made += 1;
        return `i${made}`;
      }),
    read: async () => await Promise.resolve({ tags: [], value: undefined }),
    remove: async () => {
      await write(() => {});
    },
    items: async () => await Promise.resolve([]),
    vaults: async () => await Promise.resolve([]),
  };
  return port;
};

const createOne = async (store: ReturnType<typeof storeOver>, title: string) =>
  await Effect.runPromise(
    Effect.result(
      store.create({
        tags: [],
        title,
        value: Redacted.make("v"),
        vaultId: "v1",
      })
    )
  );

test("simultaneous writes are made one at a time, so 1Password sees no conflict", async () => {
  const port = conflictingPort({ left: 0 });
  const store = storeOver(async () => await Promise.resolve(port));
  const results = await Promise.all(
    ["A", "B", "C", "D"].map(async (title) => await createOne(store, title))
  );
  assert.deepEqual(
    results.map((result) => Result.isSuccess(result)),
    [true, true, true, true]
  );
});

test("a conflict from another writer is tried again, and given up after three tries", async () => {
  const twice = { left: 2 };
  const store = storeOver(
    async () => await Promise.resolve(conflictingPort(twice))
  );
  assert.ok(Result.isSuccess(await createOne(store, "A")));
  const always = { left: 99 };
  const stuck = storeOver(
    async () => await Promise.resolve(conflictingPort(always))
  );
  const failed = await createOne(stuck, "B");
  assert.ok(Result.isFailure(failed));
  assert.equal(failed.failure.kind, "conflict");
  assert.equal(always.left, 99 - 3, "three tries, no more");
});
