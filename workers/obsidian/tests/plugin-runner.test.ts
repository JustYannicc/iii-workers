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
  const syncs: { through: string; finish: () => void }[] = [];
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
    sync: async (connection) => {
      const { promise, resolve } = Promise.withResolvers<null>();
      syncs.push({
        finish: () => {
          resolve(null);
        },
        through: connection.url,
      });
      for (const waiter of waiting.filter(
        ({ count }) => count <= syncs.length
      )) {
        waiter.resolve(null);
      }
      await promise;
    },
  });
  return { closed, opened, runner, started, syncs };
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
