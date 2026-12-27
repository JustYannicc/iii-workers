import assert from "node:assert/strict";

import { RateLimitExceededError } from "@1password/sdk";
import { Effect, Redacted, Result } from "effect";
import { test } from "vitest";

import { storeOver } from "../src/store.ts";
import type { Port, StoreFailed } from "../src/store.ts";

const run = async <A>(call: Effect.Effect<A, StoreFailed>) =>
  await Effect.runPromise(Effect.result(call));

const limited = (result: Result.Result<unknown, StoreFailed>) => {
  assert.ok(Result.isFailure(result));
  assert.equal(result.failure.kind, "rate_limited");
};

const ordinary: Port = {
  create: async () => await Promise.resolve("item"),
  items: async () => await Promise.resolve([]),
  read: async () => await Promise.resolve({ tags: [], value: undefined }),
  remove: async () => {
    await Promise.resolve(undefined);
  },
  vaults: async () => await Promise.resolve([]),
};

const item = {
  tags: [],
  title: "A",
  value: Redacted.make("synthetic"),
  vaultId: "v",
};

test("different consumers share one read cooldown and a single recovery probe", async () => {
  let now = 0;
  let calls = 0;
  const probe = Promise.withResolvers<undefined>();
  const started = Promise.withResolvers<undefined>();
  const port: Port = {
    ...ordinary,
    read: async (vault, id) => {
      calls += 1;
      if (now === 60_000) {
        started.resolve(undefined);
        await probe.promise;
      }
      if (now < 180_000) {
        throw new RateLimitExceededError("unpublished");
      }
      return await ordinary.read(vault, id);
    },
  };
  const store = storeOver(
    async () => await Promise.resolve(port),
    undefined,
    undefined,
    undefined,
    () => now
  );
  const burst = async () => {
    const replies = await Promise.all(
      Array.from(
        { length: 16 },
        async (_, i) => await run(store.read("v", String(i)))
      )
    );
    for (const reply of replies) {
      limited(reply);
    }
  };
  await burst();
  assert.ok(calls > 0 && calls <= 4, `initial read calls: ${calls}`);
  const initial = calls;
  const background = async (tick: number): Promise<void> => {
    if (tick < 60_000) {
      now = tick;
      await burst();
      await background(tick + 5000);
    }
  };
  await background(5000);
  assert.equal(calls, initial);
  now = 59_999;
  limited(await run(store.items("another")));
  limited(await run(store.vaults));
  assert.ok(Result.isSuccess(await run(store.create(item))));
  now = 60_000;
  const recovering = run(store.read("v", "probe"));
  await started.promise;
  await burst();
  probe.resolve(undefined);
  limited(await recovering);
  assert.equal(calls, initial + 1);
  now = 179_999;
  await burst();
  assert.equal(calls, initial + 1);
  now += 1;
  assert.ok(Result.isSuccess(await run(store.read("v", "next"))));
  assert.ok(Result.isSuccess(await run(store.read("v", "healthy"))));
  assert.equal(calls, initial + 3);
});

test("a write limit stops queued creates and deletes without replaying either", async () => {
  let now = 0;
  const calls: string[] = [];
  const port: Port = {
    ...ordinary,
    create: async () => {
      calls.push("create");
      await Promise.resolve();
      throw new Error(
        "(429) Too Many Requests: Please retry in 59 minutes or try other requests."
      );
    },
    remove: async () => {
      calls.push("remove");
      await Promise.resolve(undefined);
    },
  };
  const store = storeOver(
    async () => await Promise.resolve(port),
    undefined,
    undefined,
    undefined,
    () => now
  );
  const replies = await Promise.all([
    run(store.create(item)),
    run(store.remove("v", "a")),
    run(store.create(item)),
  ]);
  for (const reply of replies) {
    limited(reply);
  }
  now = 59 * 60_000 - 1;
  assert.ok(Result.isSuccess(await run(store.vaults)));
  limited(await run(store.remove("v", "a")));
  assert.deepEqual(calls, ["create"]);
  now += 1;
  assert.ok(Result.isSuccess(await run(store.remove("v", "b"))));
  assert.deepEqual(calls, ["create", "remove"]);
});

test("an account limit outlasts a late success and covers both budgets", async () => {
  let now = 0;
  let calls = 0;
  const late = Promise.withResolvers<undefined>();
  const started = Promise.withResolvers<undefined>();
  const port: Port = {
    ...ordinary,
    vaults: async () => {
      started.resolve(undefined);
      await late.promise;
      return [];
    },
    remove: async () => {
      calls += 1;
      await Promise.resolve();
      throw new RateLimitExceededError(
        "You've reached the maximum number of this type of requests this 1Password account is allowed to make. Please retry in 23 hours and 59 minutes or try other requests."
      );
    },
  };
  const store = storeOver(
    async () => await Promise.resolve(port),
    undefined,
    undefined,
    undefined,
    () => now
  );
  const early = run(store.vaults);
  await started.promise;
  limited(await run(store.remove("v", "a")));
  late.resolve(undefined);
  assert.ok(Result.isSuccess(await early));
  now = 1439 * 60_000 - 1;
  limited(await run(store.create(item)));
  limited(await run(store.vaults));
  limited(await run(store.remove("v", "a")));
  assert.equal(calls, 1);
  now += 1;
  assert.ok(Result.isSuccess(await run(store.vaults)));
  assert.ok(Result.isSuccess(await run(store.create(item))));
});

test("a refused sign-in is shared and a replacement token gets a new client", async () => {
  let attempts = 0;
  let token = "first";
  let present = true;
  const store = storeOver(
    async () => {
      attempts += 1;
      if (token === "first") {
        throw new RateLimitExceededError("not public");
      }
      return await Promise.resolve(ordinary);
    },
    () => (present ? "present" : "token_file_exposed"),
    () => false,
    () => token
  );
  const replies = await Promise.all(
    Array.from({ length: 20 }, async () => await run(store.vaults))
  );
  for (const reply of replies) {
    limited(reply);
  }
  limited(await run(store.create(item)));
  assert.equal(attempts, 1);
  present = false;
  const missing = await run(store.vaults);
  assert.ok(Result.isFailure(missing));
  assert.equal(missing.failure.kind, "token_file_exposed");
  token = "next";
  present = true;
  assert.ok(Result.isSuccess(await run(store.vaults)));
  assert.equal(attempts, 2);
});

test("old requests cannot cool down a replacement or move queued writes to it", async () => {
  let token = "old";
  const started = Promise.withResolvers<undefined>();
  const late = Promise.withResolvers<undefined>();
  const writes: string[] = [];
  const store = storeOver(
    async () => {
      const current = token;
      return await Promise.resolve({
        ...ordinary,
        create: async () => {
          writes.push(current);
          started.resolve(undefined);
          if (current === "old") {
            await late.promise;
            throw new RateLimitExceededError("not public");
          }
          return "new";
        },
      });
    },
    () => "present",
    () => false,
    () => token
  );
  const old = run(store.create(item));
  await started.promise;
  const queued = run(store.create(item));
  token = "new";
  assert.ok(Result.isSuccess(await run(store.vaults)));
  late.resolve(undefined);
  limited(await old);
  const moved = await queued;
  assert.ok(Result.isFailure(moved));
  assert.equal(moved.failure.kind, "token_changed");
  assert.ok(Result.isSuccess(await run(store.create(item))));
  assert.deepEqual(writes, ["old", "new"]);
});

test.each([
  ["resource not found", "not_found"],
  ["not authenticated", "auth"],
  ["permission denied", "permission"],
  ["timeout fetching rate limit metadata", "other"],
  ["made-up refusal, retry in 59 minutes", "not_understood"],
])(
  "a non-limit refusal leaves the next request alone (%s)",
  async (message, kind) => {
    let calls = 0;
    const store = storeOver(
      async () =>
        await Promise.resolve({
          ...ordinary,
          vaults: async () => {
            calls += 1;
            if (calls === 1) {
              throw new Error(message);
            }
            return await ordinary.vaults();
          },
        })
    );
    const first = await run(store.vaults);
    assert.ok(Result.isFailure(first));
    assert.equal(first.failure.kind, kind);
    assert.ok(Result.isSuccess(await run(store.vaults)));
    assert.equal(calls, 2);
  }
);

test("a repeated limit caps at one hour and a healthy response resets the delay", async () => {
  let now = 0;
  let remaining = 8;
  let timeout = false;
  let calls = 0;
  const store = storeOver(
    async () =>
      await Promise.resolve({
        ...ordinary,
        vaults: async () => {
          calls += 1;
          if (timeout) {
            throw new Error("request timed out");
          }
          if (remaining !== 0) {
            remaining -= 1;
            throw new RateLimitExceededError("rate limited");
          }
          return await ordinary.vaults();
        },
      }),
    undefined,
    undefined,
    undefined,
    () => now
  );
  const check = async (minutes: number) => {
    limited(await run(store.vaults));
    const before = calls;
    now += minutes * 60_000 - 1;
    limited(await run(store.vaults));
    assert.equal(calls, before, `backoff lasts ${minutes} minutes`);
    now += 1;
  };
  await check(1);
  await check(2);
  timeout = true;
  const inconclusive = await run(store.vaults);
  assert.ok(Result.isFailure(inconclusive));
  assert.equal(inconclusive.failure.kind, "other");
  timeout = false;
  await check(4);
  await check(8);
  await check(16);
  await check(32);
  await check(60);
  await check(60);
  assert.ok(Result.isSuccess(await run(store.vaults)));
  remaining = 1;
  await check(1);
  assert.ok(Result.isSuccess(await run(store.vaults)));
  assert.equal(calls, 12);
});
