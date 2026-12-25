import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import * as Schema from "effect/Schema";
import { onTestFinished, test, vi } from "vitest";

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

const open = async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "outside-"));
  onTestFinished(async () => {
    vi.useRealTimers();
    await rm(dir, { recursive: true, force: true });
  });
  const file = path.join(dir, "operator.json");
  const signals = writerSignals(file, { runSequence: 5, launchOrdinal: 2 });
  signals.generation(3);
  return { file, signals };
};

test("what is away is published beside its own snapshot, dated from the start of the outage", async () => {
  const { file, signals } = await open();
  const before = Date.now();
  signals.outside("address_check");
  const began = Date.now();
  signals.outside("office_route");
  signals.outside("office_route");
  await signals.close();
  signals.outside(undefined);
  const written = companion(await readFile(`${file}.outside`, "utf-8"));
  const { state, since, ...rest } = written;
  assert.equal(state, "office_route");
  assert.ok(since >= before && since <= began);
  assert.deepEqual(rest, primary(await readFile(file, "utf-8")));
  const { mode } = await stat(`${file}.outside`);
  assert.equal(mode % 0o1000, 0o600);
});

test("nothing is published once the route answers again, or before it was ever away", async () => {
  const { file, signals } = await open();
  signals.outside(undefined);
  signals.outside("office_route");
  signals.outside(undefined);
  await signals.close();
  await assert.rejects(stat(`${file}.outside`));
});

test("an answer nobody renewed for fifteen seconds is not repeated", async () => {
  const { file, signals } = await open();
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
  signals.outside("office_route");
  vi.setSystemTime(Date.now() + 15_001);
  await signals.close();
  await stat(file);
  await assert.rejects(stat(`${file}.outside`));
});
