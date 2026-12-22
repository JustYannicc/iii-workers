import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import * as Schema from "effect/Schema";
import { test } from "vitest";

import { writerSignals } from "../src/signals.ts";

test("private availability leaves the previous writer schema intact and expires on replacement", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "availability-"));
  const file = path.join(dir, "operator.json");
  const signals = writerSignals(file, { runSequence: 5, launchOrdinal: 2 });
  try {
    signals.generation(3);
    signals.declare(Date.now() + 90_000);
    signals.record("scheduled_inventory_available");
    const report = signals.beginAvailability?.(() => true);
    assert.ok(report);
    const until = Date.now() + 60_000;
    report({ reason: "candidate", until });
    signals.record("scheduled_inventory_available");
    signals.beginAvailability?.(() => true)({ reason: "limits", until });
    report({ reason: "candidate", until });
    await signals.close();
    const primary = Schema.decodeUnknownSync(
      Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json))
    )(await readFile(file, "utf-8"));
    const [row] = Schema.decodeUnknownSync(
      Schema.Array(Schema.Struct({ observedAt: Schema.Int }))
    )(primary.rows);
    assert.ok(row);
    assert.deepEqual(
      Object.keys(primary).toSorted(),
      [
        "version",
        "source",
        "runSequence",
        "launchOrdinal",
        "generation",
        "startedAt",
        "checkedAt",
        "sequence",
        "firstFault",
        "stopRequested",
        "freshnessDeadlineAt",
        "rows",
      ].toSorted()
    );
    const companion = `${file}.availability`;
    const info = await stat(companion);
    assert.equal(info.mode % 0o1000, 0o600);
    assert.deepEqual(JSON.parse(await readFile(companion, "utf-8")), {
      version: 1,
      runSequence: 5,
      launchOrdinal: 2,
      generation: 3,
      startedAt: primary.startedAt,
      sequence: primary.sequence,
      checkedAt: primary.checkedAt,
      observedAt: row.observedAt,
      reason: "limits",
      until,
    });
  } finally {
    await signals.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test.each([false, true])(
  "a verdict expires with admission proof or an early pause (%s)",
  async (paused) => {
    const dir = await mkdtemp(path.join(tmpdir(), "availability-"));
    const file = path.join(dir, "operator.json");
    const signals = writerSignals(file, { runSequence: 5, launchOrdinal: 2 });
    try {
      signals.generation(3);
      signals.declare(Date.now() + 25_000);
      signals.record("scheduled_inventory_available");
      const proof = new BigInt64Array(new SharedArrayBuffer(8));
      const deadline = Date.now() + 10_000;
      Atomics.store(proof, 0, process.hrtime.bigint() + 10_000_000_000n);
      const publish = signals.beginAvailability?.(() => true, proof);
      assert.ok(publish);
      const sample = {
        reason: "candidate" as const,
        until: Date.now() + 60_000,
      };
      publish(sample);
      if (paused) {
        signals.invalidateAvailability?.();
        publish(sample);
      }
      await signals.close();
      const companion = `${file}.availability`;
      if (paused) {
        await assert.rejects(stat(companion), { code: "ENOENT" });
      } else {
        const item = Schema.decodeUnknownSync(
          Schema.fromJsonString(Schema.Struct({ until: Schema.Int }))
        )(await readFile(companion, "utf-8"));
        assert.ok(item.until <= deadline + 10 && item.until > deadline - 100);
      }
    } finally {
      await signals.close();
      await rm(dir, { recursive: true, force: true });
    }
  }
);
