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
// Any other key would fail here: the file names no account and no record.
const companion = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ ...binding, state: Schema.String, since: Schema.Int })
  ),
  { onExcessProperty: "error" }
);

test("the store's state is published beside the snapshot it belongs to, dated by its last change", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "store-"));
  onTestFinished(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const file = path.join(dir, "operator.json");
  const signals = writerSignals(file, { runSequence: 5, launchOrdinal: 2 });
  signals.generation(3);
  signals.secretStore("ok");
  const before = Date.now();
  signals.secretStore("limited");
  const changed = Date.now();
  signals.secretStore("limited");
  await signals.close();
  signals.secretStore("ok");
  const written = companion(await readFile(`${file}.secret-store`, "utf-8"));
  const { state, since, ...rest } = written;
  assert.equal(state, "limited");
  assert.ok(since >= before && since <= changed);
  assert.deepEqual(rest, primary(await readFile(file, "utf-8")));
  const { mode } = await stat(`${file}.secret-store`);
  assert.equal(mode % 0o1000, 0o600);
});

test("nothing is claimed about a store nobody has asked", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "store-"));
  onTestFinished(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const file = path.join(dir, "operator.json");
  const signals = writerSignals(file, { runSequence: 5, launchOrdinal: 2 });
  await signals.close();
  await assert.rejects(stat(`${file}.secret-store`));
});
