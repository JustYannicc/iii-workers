import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import * as Schema from "effect/Schema";
import { onTestFinished, test, vi } from "vitest";

import { writerSignals } from "../src/signals.ts";

// Any other key would fail here: the file names no account, exit or address.
const decode = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      version: Schema.Literal(1),
      runSequence: Schema.Literal(5),
      launchOrdinal: Schema.Literal(2),
      generation: Schema.Literal(3),
      state: Schema.String,
      since: Schema.Int,
      at: Schema.Int,
    })
  ),
  { onExcessProperty: "error" }
);
const monotonic = () => Number(process.hrtime.bigint() / 1_000_000n);

const open = async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "outside-"));
  onTestFinished(async () => {
    vi.useRealTimers();
    await rm(dir, { recursive: true, force: true });
  });
  const file = path.join(dir, "operator.json");
  const signals = writerSignals(file, { runSequence: 5, launchOrdinal: 2 });
  signals.generation(3);
  const written = async () =>
    decode(await readFile(`${file}.outside`, "utf-8"));
  return { file, signals, written };
};

test("what is away is published for its own launch, dated from the start of the outage", async () => {
  const { file, signals, written } = await open();
  const before = [Date.now(), monotonic()] as const;
  signals.outside("address_check");
  const began = Date.now();
  signals.outside("office_route");
  signals.outside("office_route");
  await signals.close();
  signals.outside(undefined);
  const { state, since, at } = await written();
  assert.equal(state, "office_route");
  assert.ok(since >= before[0] && since <= began);
  assert.ok(at >= before[1] && at <= monotonic());
  const { mode } = await stat(`${file}.outside`);
  assert.equal(mode % 0o1000, 0o600);
});

test("the return is published too, and nothing before the route was ever away", async () => {
  const first = await open();
  first.signals.outside(undefined);
  await first.signals.close();
  await assert.rejects(stat(`${first.file}.outside`));
  const second = await open();
  second.signals.outside("office_route");
  second.signals.outside(undefined);
  await second.signals.close();
  const { state } = await second.written();
  assert.equal(state, "clear");
});

test("a writer with a fault or a stop request names nothing", async () => {
  await Promise.all(
    (["fault", "stop"] as const).map(async (end) => {
      const { signals, written } = await open();
      signals.outside(end === "fault" ? "office_route" : "usage_record");
      if (end === "fault") {
        signals.fault("lease_lost");
      } else {
        signals.requestStop();
      }
      await signals.close();
      const { state } = await written();
      assert.equal(state, "clear", end);
    })
  );
});

test("an answer nobody renewed for forty seconds is not repeated", async () => {
  const { signals, written } = await open();
  vi.useFakeTimers({ toFake: ["performance"] });
  signals.outside("office_route");
  vi.advanceTimersByTime(40_001);
  await signals.close();
  const { state } = await written();
  assert.equal(state, "clear");
});

test("a clock that is set back silences the snapshot and not this file", async () => {
  const { file, signals, written } = await open();
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() - 3000 });
  signals.outside("office_route");
  signals.record("scheduled_inventory_unavailable");
  await signals.close();
  await assert.rejects(stat(file));
  const { state } = await written();
  assert.equal(state, "office_route");
});

test("an open question never takes back the last answer, and dates the outage it leads to", async () => {
  const { signals, written } = await open();
  signals.outside("checking");
  const asked = Date.now();
  signals.outside("address_check");
  signals.outside("checking");
  await signals.close();
  const { state, since } = await written();
  assert.equal(state, "address_check");
  assert.ok(since <= asked);
});
