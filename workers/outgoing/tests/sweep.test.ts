import assert from "node:assert/strict";

import { Effect } from "effect";
import { test } from "vitest";

import { sweepOnce } from "../src/sweep.ts";
import { layerOf, putAs, storageSays, world } from "./stand-ins.ts";
import type { World } from "./stand-ins.ts";

const HOUR = 3_600_000;
const UUID = "0b9f7f0e-3f0c-4a55-9d3e-1c1d2f3a4b5c";

const stored = (at: World, key: string, hoursOld: number) => {
  at.objects.set(key, {
    bytes: new Uint8Array([1]),
    contentType: "application/octet-stream",
    lastModified: new Date(Date.now() - hoursOld * HOUR).toISOString(),
    metadata: {},
  });
  return key;
};

const chatKey = (letter: string) => `chats/${letter.repeat(64)}/${UUID}`;

test("files past their time go, in every chat, and those half arrived too", async () => {
  const at = world();
  stored(at, chatKey("a"), 25);
  stored(at, chatKey("b"), 30);
  stored(at, `arriving/${UUID}`, 25);
  const young = stored(at, chatKey("c"), 23);
  await Effect.runPromise(sweepOnce.pipe(Effect.provide(layerOf(at))));
  assert.deepEqual([...at.objects.keys()], [young]);
});

test("files past their time go from every page of the list", async () => {
  const at = world();
  at.pageSize = 2;
  for (const letter of ["a", "b", "c", "d", "e"]) {
    stored(at, chatKey(letter), 25);
  }
  await Effect.runPromise(sweepOnce.pipe(Effect.provide(layerOf(at))));
  assert.equal(at.objects.size, 0);
});

test("a file just put stays", async () => {
  const at = world();
  await putAs(at);
  await Effect.runPromise(sweepOnce.pipe(Effect.provide(layerOf(at))));
  assert.equal(at.objects.size, 1);
});

test("what this worker did not write stays, however old", async () => {
  const at = world();
  const foreign = [
    "holiday.jpg",
    "chats/notes.txt",
    `chats/${"a".repeat(64)}/plan.pdf`,
    `backup/arriving/${UUID}`,
  ];
  for (const key of foreign) {
    stored(at, key, 1000);
  }
  await Effect.runPromise(sweepOnce.pipe(Effect.provide(layerOf(at))));
  assert.deepEqual([...at.objects.keys()], foreign);
});

test("one file that cannot be deleted does not keep the others", async () => {
  const at = world();
  const stuck = stored(at, chatKey("a"), 25);
  stored(at, chatKey("b"), 25);
  let first = true;
  const layer = layerOf(at, {
    intercept: ({ functionId }, proceed) => {
      if (functionId === "storage::deleteObject" && first) {
        first = false;
        return Effect.fail(storageSays(functionId, "PROVIDER_ERROR"));
      }
      return proceed;
    },
  });
  await Effect.runPromise(sweepOnce.pipe(Effect.provide(layer)));
  assert.deepEqual([...at.objects.keys()], [stuck]);
});
