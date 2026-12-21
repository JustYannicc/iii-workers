import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { Schema } from "effect";
import { test, vi } from "vitest";

import { writerSignals } from "../src/signals.ts";

const decode = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      checkedAt: Schema.Int,
      sequence: Schema.Int,
      rows: Schema.Array(
        Schema.Struct({
          code: Schema.String,
          observedAt: Schema.Int,
          count: Schema.Int,
        })
      ),
    })
  )
);

test("a live writer refreshes its heartbeat without refreshing the last probe", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "writer-heartbeat-"));
  const file = path.join(dir, "operator.json");
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  const start = Date.now();
  const signals = writerSignals(file);
  const snapshotAt = async (checkedAt: number) =>
    await vi.waitFor(async () => {
      const snapshot = decode(await readFile(file, "utf-8"));
      assert.ok(snapshot.checkedAt >= checkedAt);
      return snapshot;
    });
  try {
    signals.record("scheduled_inventory_available");
    const initial = await snapshotAt(start);
    assert.deepEqual(initial.rows, [
      { code: "scheduled_inventory_available", observedAt: start, count: 1 },
    ]);
    vi.advanceTimersByTime(5000);
    const later = await snapshotAt(start + 5000);
    assert.ok(later.sequence > initial.sequence);
    assert.deepEqual(later.rows, initial.rows);
    vi.setSystemTime(later.checkedAt - 1);
    signals.record("scheduled_inventory_unavailable");
    await signals.close();
    assert.deepEqual(decode(await readFile(file, "utf-8")), later);
  } finally {
    await signals.close();
    vi.useRealTimers();
    await rm(dir, { recursive: true, force: true });
  }
});
