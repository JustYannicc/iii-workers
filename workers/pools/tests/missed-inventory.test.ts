import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import * as Schema from "effect/Schema";
import { onTestFinished, test } from "vitest";

import { writerSignals } from "../src/signals.ts";

const binding = {
  version: Schema.Int,
  runSequence: Schema.Int,
  launchOrdinal: Schema.Int,
  generation: Schema.Int,
  startedAt: Schema.Int,
  sequence: Schema.Int,
  checkedAt: Schema.Int,
};
const primary = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct(binding))
);
// Any other key would fail here: the file names no account and no provider.
const companion = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ ...binding, reason: Schema.String, at: Schema.Int })
  ),
  { onExcessProperty: "error" }
);

const publish = async (
  exercise: (signals: ReturnType<typeof writerSignals>) => void
) => {
  const dir = await mkdtemp(path.join(tmpdir(), "missed-"));
  onTestFinished(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const file = path.join(dir, "operator.json");
  const signals = writerSignals(file, { runSequence: 5, launchOrdinal: 2 });
  signals.generation(3);
  exercise(signals);
  await signals.close();
  return file;
};

test("the last missed inventory keeps its reason beside the snapshot, also after a good one", async () => {
  let before = 0;
  let after = 0;
  const file = await publish((signals) => {
    signals.missed("late");
    signals.record("scheduled_inventory_skipped");
    before = Date.now();
    signals.missed("route");
    signals.record("scheduled_inventory_skipped");
    after = Date.now();
    signals.record("scheduled_inventory_available");
  });
  const { reason, at, ...rest } = companion(
    await readFile(`${file}.missed`, "utf-8")
  );
  assert.equal(reason, "route");
  assert.ok(at >= before && at <= after);
  const snapshot = await readFile(file, "utf-8");
  assert.deepEqual(rest, primary(snapshot));
  // The snapshot itself stays as every earlier reader knows it.
  assert.ok(!snapshot.includes("route"));
  const { mode } = await stat(`${file}.missed`);
  assert.equal(mode % 0o1000, 0o600);
});

test("accounts left out are published only with the inventory that named them, whatever was missed since", async () => {
  const leftOut = {
    accounts: [{ position: 1, provider: "codex", reason: "credits_available" }],
    order: "0123456789abcdef",
    read: [{ position: 2, provider: "codex", left: true }],
    withoutWeek: [3],
  } as const;
  const named = (signals: ReturnType<typeof writerSignals>) => {
    signals.leftOut(leftOut);
    signals.record("scheduled_inventory_available");
  };
  const missedAfter = (signals: ReturnType<typeof writerSignals>) => {
    named(signals);
    signals.missed("lease");
    signals.record("scheduled_inventory_skipped");
  };
  const gap = await publish(missedAfter);
  assert.equal(
    companion(await readFile(`${gap}.missed`, "utf-8")).reason,
    "lease"
  );
  await assert.rejects(stat(`${gap}.left-out`));
  const file = await publish((signals) => {
    missedAfter(signals);
    named(signals);
  });
  const missed = companion(await readFile(`${file}.missed`, "utf-8"));
  assert.equal(missed.reason, "lease");
  const { observedAt: _observedAt, ...written } = Schema.decodeUnknownSync(
    Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json))
  )(await readFile(`${file}.left-out`, "utf-8"));
  assert.deepEqual(written, {
    ...primary(await readFile(file, "utf-8")),
    ...leftOut,
  });
});

test("a writer that missed none claims nothing", async () => {
  const file = await publish((signals) => {
    signals.record("scheduled_inventory_available");
  });
  await assert.rejects(stat(`${file}.missed`));
});
