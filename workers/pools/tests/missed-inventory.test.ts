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

test("a writer that missed none claims nothing", async () => {
  const file = await publish((signals) => {
    signals.record("scheduled_inventory_available");
  });
  await assert.rejects(stat(`${file}.missed`));
});
