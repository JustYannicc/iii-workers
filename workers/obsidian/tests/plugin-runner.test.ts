import assert from "node:assert/strict";

import { test } from "vitest";

import { createRunner } from "../plugin/src/runner.ts";
import type { Identity } from "../plugin/src/runner.ts";

// When the plugin syncs and through which connection, with connections that only record what
// happens to them and syncs that finish when the test says.
const at = (url: string) => ({ device: "laptop", url });

const setUp = (failClose: readonly string[] = []) => {
  const opened: string[] = [];
  const closed: string[] = [];
  const syncs: { through: string; finish: (went?: boolean) => void }[] = [];
  const retries: number[] = [];
  const waiting: { count: number; resolve: (value: null) => void }[] = [];
  /** Resolves once `count` syncs have started. */
  const started = async (count: number) => {
    if (syncs.length >= count) {
      return null;
    }
    const { promise, resolve } = Promise.withResolvers<null>();
    waiting.push({ count, resolve });
    return await promise;
  };
  const asked: { count: number; resolve: (value: null) => void }[] = [];
  /** Resolves once a sync has been asked for later `count` times. */
  const retried = async (count: number) => {
    if (retries.length >= count) {
      return null;
    }
    const { promise, resolve } = Promise.withResolvers<null>();
    asked.push({ count, resolve });
    return await promise;
  };
  const runner = createRunner({
    connect: (identity: Identity) => {
      opened.push(identity.url);
      return {
        ...identity,
        close: async () => {
          await Promise.resolve();
          if (failClose.includes(identity.url)) {
            throw new Error("the connection would not close");
          }
          closed.push(identity.url);
        },
      };
    },
    retry: (ms) => {
      retries.push(ms);
      for (const waiter of asked.filter(
        ({ count }) => count <= retries.length
      )) {
        waiter.resolve(null);
      }
    },
    sync: async (connection) => {
      const { promise, resolve } = Promise.withResolvers<boolean>();
      syncs.push({
        finish: (went = true) => {
          resolve(went);
        },
        through: connection.url,
      });
      for (const waiter of waiting.filter(
        ({ count }) => count <= syncs.length
      )) {
        waiter.resolve(null);
      }
      return await promise;
    },
  });
  return { closed, opened, retried, retries, runner, started, syncs };
};

test("a move waits for the running sync, and a sync asked for meanwhile runs after, on the new engine", async () => {
  const { closed, runner, syncs } = setUp();
  await runner.moveTo(at("a"));
  runner.syncNow();
  const moving = runner.moveTo(at("b"));
  runner.syncNow();
  assert.deepEqual(
    syncs.map(({ through }) => through),
    ["a"]
  );
  syncs[0]?.finish();
  await moving;
  assert.deepEqual(closed, ["a"]);
  assert.deepEqual(
    syncs.map(({ through }) => through),
    ["a", "b"]
  );
});

test("moves asked for one after another apply in order, and no sync runs through one passed through", async () => {
  const { opened, runner, syncs } = setUp();
  await runner.moveTo(at("a"));
  runner.syncNow();
  const toB = runner.moveTo(at("b"));
  const toC = runner.moveTo(at("c"));
  runner.syncNow();
  syncs[0]?.finish();
  await toB;
  await toC;
  assert.deepEqual(opened, ["a", "b", "c"]);
  assert.deepEqual(
    syncs.map(({ through }) => through),
    ["a", "c"]
  );
});

test("a move that failed half way is made again when asked again, never taken as done", async () => {
  const { opened, runner } = setUp(["a"]);
  await runner.moveTo(at("a"));
  await assert.rejects(runner.moveTo(at("b")));
  assert.equal(runner.connection(), undefined);
  await runner.moveTo(at("b"));
  assert.equal(runner.connection()?.url, "b");
  assert.deepEqual(opened, ["a", "b"]);
});

test("a move to where it already is changes nothing", async () => {
  const { closed, opened, runner } = setUp();
  await runner.moveTo(at("a"));
  await runner.moveTo(at("a"));
  assert.deepEqual(opened, ["a"]);
  assert.deepEqual(closed, []);
});

test("syncs asked for while one runs come after it, as one", async () => {
  const { runner, started, syncs } = setUp();
  await runner.moveTo(at("a"));
  runner.syncNow();
  runner.syncNow();
  runner.syncNow();
  const [first] = syncs;
  first?.finish();
  await started(2);
  assert.equal(syncs.length, 2);
});

test("a stop while a move waits for the running sync opens nothing after it", async () => {
  const { opened, runner, started, syncs } = setUp();
  await runner.moveTo(at("a"));
  runner.syncNow();
  await started(1);
  const move = runner.moveTo(at("b"));
  const stop = runner.stop();
  syncs[0]?.finish();
  await Promise.all([move, stop]);
  assert.deepEqual(opened, ["a"]);
  assert.equal(runner.connection(), undefined);
});

test("after a failed sync with nothing else asked for, the next is asked for in five seconds, then ten", async () => {
  const { retried, retries, runner, started, syncs } = setUp();
  await runner.moveTo(at("a"));
  const fails = async (count: number) => {
    runner.syncNow();
    await started(count);
    syncs[count - 1]?.finish(false);
    await retried(count);
  };
  await fails(1);
  await fails(2);
  await fails(3);
  assert.deepEqual(retries, [5000, 10_000, 20_000]);
  // One that goes through starts the row again: the sync after it follows once it is over.
  runner.syncNow();
  await started(4);
  runner.syncNow();
  syncs[3]?.finish(true);
  await started(5);
  syncs[4]?.finish(false);
  await retried(4);
  assert.equal(retries.at(-1), 5000);
});

test("an engine that is back is tried at once again, however long it was away", async () => {
  const { retried, retries, runner, started, syncs } = setUp();
  await runner.moveTo(at("a"));
  const fails = async (count: number) => {
    runner.syncNow();
    await started(count);
    syncs[count - 1]?.finish(false);
    await retried(count);
  };
  await fails(1);
  await fails(2);
  await fails(3);
  runner.reachable();
  await fails(4);
  assert.deepEqual(retries, [5000, 10_000, 20_000, 5000]);
});

test("a sync that fails while the plugin stops asks for no other", async () => {
  const { retries, runner, started, syncs } = setUp();
  await runner.moveTo(at("a"));
  runner.syncNow();
  await started(1);
  const move = runner.moveTo(at("b"));
  await runner.stop();
  syncs[0]?.finish(false);
  // The move waits for the running sync, so once it is over the sync's end is behind it.
  await move;
  assert.deepEqual(retries, []);
});
