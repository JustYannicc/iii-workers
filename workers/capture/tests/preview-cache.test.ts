import assert from "node:assert/strict";

import { Effect } from "effect";
import { onTestFinished, test } from "vitest";

import { refOf } from "../src/store-objects.ts";
import type { CaptureRecord } from "../src/store-record.ts";
import { recent } from "../src/store.ts";
import { storageServer, storeWorld } from "./store-stand-ins.ts";

const id = "4d2de099-90e7-47db-9511-9ebf0516fcb8";

const legacyRecord = (text: string, itemId = id): CaptureRecord => {
  const bytes = Buffer.from(text, "utf-8");
  return {
    audio: "",
    createdAt: 1_700_000_000_000,
    id: itemId,
    source: "mac",
    text: refOf(itemId, "text", bytes),
    version: 1,
    wav: null,
  };
};

const putOriginal = (
  objects: Map<string, Buffer>,
  record: CaptureRecord,
  text: string
) => {
  assert.ok(record.text);
  objects.set(record.text.key, Buffer.from(text, "utf-8"));
};

test("a failed legacy sample write still serves its verified in-memory preview", async () => {
  const storage = await storageServer();
  onTestFinished(storage.close);
  const world = storeWorld(storage.base, storage.objects);
  const text =
    "A legacy note that is long enough to need a stored sample. ".repeat(180);
  const record = legacyRecord(text);
  world.records.set(record.id, record);
  putOriginal(storage.objects, record, text);
  storage.failing.puts = true;

  const rows = await Effect.runPromise(Effect.provide(recent(), world.layer));

  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.text, text.slice(0, 280));
  assert.equal(rows[0]?.truncated, true);
  assert.equal(world.records.get(id)?.sample, undefined);
  const originalReads = world.sent.filter(
    ({ functionId, payload }) =>
      functionId === "storage::presignUrl" &&
      JSON.stringify(payload).includes(record.text?.key ?? "missing")
  );
  assert.equal(originalReads.length, 1);
});

test("legacy sample caching uses the UTF-16 limit instead of the UTF-8 byte count", async () => {
  const storage = await storageServer();
  onTestFinished(storage.close);
  const world = storeWorld(storage.base, storage.objects);
  const shortInUnits = "🧠".repeat(4000);
  assert.ok(Buffer.byteLength(shortInUnits) > 8000);
  assert.equal(shortInUnits.length, 8000);
  const short = legacyRecord(shortInUnits);
  const long = legacyRecord(
    `${shortInUnits}x`,
    "5fb53a96-7370-4ddb-84c9-f1e7cd3dfc85"
  );
  world.records.set(short.id, short);
  world.records.set(long.id, long);
  putOriginal(storage.objects, short, shortInUnits);
  putOriginal(storage.objects, long, `${shortInUnits}x`);

  const rows = await Effect.runPromise(Effect.provide(recent(), world.layer));

  assert.equal(rows.length, 2);
  assert.equal(world.records.get(short.id)?.sample, undefined);
  assert.ok(world.records.get(long.id)?.sample);
});
