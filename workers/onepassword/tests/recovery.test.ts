import assert from "node:assert/strict";

import { RateLimitExceededError } from "@1password/sdk";
import { Effect, Fiber, Result } from "effect";
import { TestClock } from "effect/testing";
import { test } from "vitest";

import { StoreFailed, storeOver } from "../src/store.ts";
import type { Port } from "../src/store.ts";

const vaults = async (store: ReturnType<typeof storeOver>) =>
  await Effect.runPromise(Effect.result(store.vaults));

test.each(["token_missing", "token_file_exposed"] as const)(
  "a local %s during sign-in recovery preserves backoff",
  async (kind) => {
    let now = 0;
    let attempts = 0;
    const store = storeOver(
      async () => {
        attempts += 1;
        await Promise.resolve();
        if (attempts === 2) {
          throw new StoreFailed({ kind });
        }
        throw new RateLimitExceededError("limited");
      },
      () => "present",
      undefined,
      undefined,
      () => now
    );
    await vaults(store);
    now = 60_000;
    const failed = await vaults(store);
    assert.ok(Result.isFailure(failed));
    assert.equal(failed.failure.kind, kind);
    await vaults(store);
    assert.equal(attempts, 3);
    now = 179_999;
    await vaults(store);
    assert.equal(attempts, 3);
    now += 1;
    await vaults(store);
    assert.equal(attempts, 4);
  }
);

test("a stalled recovery read cannot block all later reads or clear a newer probe", async () => {
  let now = 0;
  let calls = 0;
  const first = Promise.withResolvers<undefined>();
  const started = Promise.withResolvers<undefined>();
  const next = Promise.withResolvers<undefined>();
  const probing = Promise.withResolvers<undefined>();
  const port: Port = {
    create: async () => await Promise.resolve("item"),
    items: async () => await Promise.resolve([]),
    read: async () => await Promise.resolve({ tags: [], value: undefined }),
    remove: async () => {
      await Promise.resolve();
    },
    vaults: async () => {
      calls += 1;
      if (calls === 1) {
        throw new RateLimitExceededError("limited");
      }
      if (calls === 2) {
        started.resolve(undefined);
        await first.promise;
      } else if (calls === 3) {
        probing.resolve(undefined);
        await next.promise;
      }
      return [];
    },
  };
  const store = storeOver(
    async () => await Promise.resolve(port),
    undefined,
    undefined,
    undefined,
    () => now
  );
  await vaults(store);
  now = 60_000;
  const stuck = vaults(store);
  await started.promise;
  now = 119_999;
  assert.ok(Result.isFailure(await vaults(store)));
  assert.equal(calls, 2);
  now += 1;
  assert.equal(store.readLimit()?.blocked, false);
  const retry = vaults(store);
  await probing.promise;
  first.resolve(undefined);
  await stuck;
  assert.ok(Result.isFailure(await vaults(store)));
  assert.equal(calls, 3);
  next.resolve(undefined);
  assert.ok(Result.isSuccess(await retry));
  assert.ok(Result.isSuccess(await vaults(store)));
  assert.equal(calls, 4);
});

test("a stalled sign-in can be superseded without dispatching its pending write", async () => {
  let now = 0;
  let signIns = 0;
  let writes = 0;
  const started = Promise.withResolvers<undefined>();
  const late = Promise.withResolvers<undefined>();
  const port: Port = {
    create: async () => await Promise.resolve("item"),
    items: async () => await Promise.resolve([]),
    read: async () => await Promise.resolve({ tags: [], value: undefined }),
    remove: async () => {
      writes += 1;
      await Promise.resolve();
    },
    vaults: async () => await Promise.resolve([]),
  };
  const store = storeOver(
    async () => {
      signIns += 1;
      if (signIns === 1) {
        throw new RateLimitExceededError("limited");
      }
      if (signIns === 2) {
        started.resolve(undefined);
        await late.promise;
      }
      return port;
    },
    undefined,
    undefined,
    undefined,
    () => now
  );
  await vaults(store);
  now = 60_000;
  const stuck = Effect.runPromise(Effect.result(store.remove("v", "a")));
  await started.promise;
  now += 60_000;
  const queued = await Effect.runPromise(Effect.result(store.remove("v", "b")));
  assert.ok(Result.isFailure(queued));
  assert.equal(queued.failure.kind, "other");
  assert.ok(Result.isSuccess(await vaults(store)));
  late.resolve(undefined);
  assert.ok(Result.isFailure(await stuck));
  assert.equal(signIns, 3);
  assert.equal(writes, 0);
  await Effect.runPromise(store.remove("v", "c"));
  assert.equal(writes, 1);
});

test("an expired recovery sign-in does not start a late write even without a successor", async () => {
  let now = 0;
  let writes = 0;
  const store = storeOver(
    async () => {
      if (now === 0) {
        throw new RateLimitExceededError("limited");
      }
      now += 60_000;
      return await Promise.resolve({
        create: async () => await Promise.resolve("item"),
        items: async () => await Promise.resolve([]),
        read: async () => await Promise.resolve({ tags: [], value: undefined }),
        remove: async () => {
          writes += 1;
          await Promise.resolve();
        },
        vaults: async () => await Promise.resolve([]),
      });
    },
    undefined,
    undefined,
    undefined,
    () => now
  );
  await vaults(store);
  now = 60_000;
  const failed = await Effect.runPromise(Effect.result(store.remove("v", "a")));
  assert.ok(Result.isFailure(failed));
  assert.equal(writes, 0);
  await Effect.runPromise(store.remove("v", "b"));
  assert.equal(writes, 1);
});

test("a read waiting behind four stalled reads times out without using a slot later", async () => {
  let calls = 0;
  const full = Promise.withResolvers<undefined>();
  const release = Promise.withResolvers<undefined>();
  const port: Port = {
    create: async () => await Promise.resolve("item"),
    items: async () => await Promise.resolve([]),
    read: async () => await Promise.resolve({ tags: [], value: undefined }),
    remove: async () => {
      await Promise.resolve();
    },
    vaults: async () => {
      calls += 1;
      if (calls === 4) {
        full.resolve(undefined);
      }
      await release.promise;
      return [];
    },
  };
  const store = storeOver(async () => await Promise.resolve(port));
  const occupied = Array.from({ length: 4 }, async () => await vaults(store));
  await full.promise;
  try {
    await Effect.runPromise(
      Effect.gen(function* waiting() {
        const fifth = yield* Effect.forkChild(Effect.result(store.vaults));
        yield* TestClock.adjust(3999);
        assert.equal(fifth.pollUnsafe(), undefined);
        yield* TestClock.adjust(1);
        assert.ok(fifth.pollUnsafe(), "the queue wait is bounded");
        const result = yield* Fiber.join(fifth);
        assert.ok(Result.isFailure(result));
        assert.equal(result.failure.kind, "other");
        assert.equal(store.readLimit(), undefined);
        assert.equal(calls, 4);
      }).pipe(Effect.provide(TestClock.layer()))
    );
  } finally {
    release.resolve(undefined);
    await Promise.all(occupied);
  }
  assert.ok(Result.isSuccess(await vaults(store)));
  assert.equal(calls, 5);
});

test.each([
  [300, 40],
  [700, 40],
  [1100, 32],
] as const)(
  "with %i ms batches, %i of forty reads start within the queue budget",
  async (duration, expected) => {
    const batches = Array.from({ length: 10 }, () =>
      Promise.withResolvers<undefined>()
    );
    let calls = 0;
    let active = 0;
    let peak = 0;
    const port: Port = {
      create: async () => await Promise.resolve("item"),
      items: async () => await Promise.resolve([]),
      read: async () => {
        const batch = batches[Math.floor(calls / 4)];
        calls += 1;
        active += 1;
        peak = Math.max(peak, active);
        await batch?.promise;
        active -= 1;
        return { tags: [], value: undefined };
      },
      remove: async () => {
        await Promise.resolve();
      },
      vaults: async () => await Promise.resolve([]),
    };
    const store = storeOver(async () => await Promise.resolve(port));
    const results = await Effect.runPromise(
      Effect.gen(function* burst() {
        const readers = yield* Effect.forkChild(
          Effect.all(
            Array.from({ length: 40 }, (_, id) =>
              Effect.result(store.read("v", String(id)))
            ),
            { concurrency: "unbounded" }
          )
        );
        for (const batch of batches) {
          yield* TestClock.adjust(duration);
          batch.resolve(undefined);
        }
        return yield* Fiber.join(readers);
      }).pipe(Effect.provide(TestClock.layer()))
    );
    assert.equal(peak, 4);
    assert.equal(results.filter(Result.isSuccess).length, expected);
    assert.equal(calls, expected);
    for (const result of results.filter(Result.isFailure)) {
      assert.equal(result.failure.kind, "other");
    }
    assert.equal(store.readLimit(), undefined);
  }
);
