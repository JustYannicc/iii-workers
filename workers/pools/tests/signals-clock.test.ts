// The host's clock is set while a writer reports. `pass` moves both clocks as
// time does, `step` only the one on the wall.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setImmediate as turn } from "node:timers/promises";

import { Schema } from "effect";
import { afterEach, onTestFinished, test, vi } from "vitest";

import { writerSignals } from "../src/signals.ts";

const minute = 60_000;
const beat = 5000;
const row = Schema.Struct({
  code: Schema.String,
  lastAt: Schema.Int,
  observedAt: Schema.Int,
  count: Schema.Int,
  current: Schema.Boolean,
});
const decode = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      startedAt: Schema.Int,
      checkedAt: Schema.Int,
      sequence: Schema.Int,
      firstFault: Schema.NullOr(
        Schema.Struct({ code: Schema.String, at: Schema.Int })
      ),
      stopRequested: Schema.Boolean,
      freshnessDeadlineAt: Schema.NullOr(Schema.Int),
      rows: Schema.Array(row),
    })
  )
);
const word = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json))
);

afterEach(() => {
  vi.useRealTimers();
});

const open = async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "writer-clock-"));
  const file = path.join(dir, "operator.json");
  vi.useFakeTimers({
    toFake: ["Date", "performance", "hrtime", "setInterval", "clearInterval"],
  });
  const signals = writerSignals(file, { runSequence: 5, launchOrdinal: 2 });
  onTestFinished(async () => {
    await signals.close();
    await rm(dir, { recursive: true, force: true });
  });
  signals.generation(3);
  signals.outside("office_route");
  const read = async () => {
    const report = decode(await readFile(file, "utf-8"));
    // What every reader demands of one report before it believes any of it.
    for (const { code, lastAt, observedAt } of report.rows) {
      assert.ok(report.startedAt <= lastAt, code);
      assert.ok(lastAt <= observedAt, code);
      assert.ok(observedAt <= report.checkedAt, code);
    }
    const inventory = report.rows.filter(({ code }) =>
      code.startsWith("scheduled_inventory_")
    );
    const active = inventory.filter(({ current }) => current);
    assert.equal(active.length, Math.min(1, inventory.length));
    for (const { observedAt, current } of inventory) {
      assert.ok(current || observedAt <= (active[0]?.lastAt ?? 0));
    }
    if (report.firstFault) {
      assert.ok(report.firstFault.at <= report.checkedAt);
    }
    return report;
  };
  const companion = async (name: string) =>
    word(await readFile(`${file}.${name}`, "utf-8"));
  const written = async (
    key: "at" | "state",
    value: number | string
  ): Promise<void> => {
    await turn();
    const outside = existsSync(`${file}.outside`)
      ? await companion("outside")
      : undefined;
    if (outside?.[key] !== value) {
      await written(key, value);
    }
  };
  return {
    signals,
    read,
    companion,
    step: (ms: number) => {
      vi.setSystemTime(Date.now() + ms);
    },
    // A report is due at once, while no time passes at all.
    look: async () => {
      signals.outside("address_check");
      await written("state", "address_check");
      return await read();
    },
    // The file about the outside is written with every report, also while the
    // report itself is silent, and bears the time of the monotonic clock. Once
    // it is new, the report is too. vi.waitFor would move the made-up clocks.
    pass: async (ms: number) => {
      vi.advanceTimersByTime(ms);
      const now = Number(process.hrtime.bigint() / 1_000_000n);
      await written("at", now);
      return await read();
    },
  };
};

test.each([1, 3000, 10 * minute])(
  "a clock set back by %i ms silences the report until it has caught up",
  async (back) => {
    const { signals, look, pass, step } = await open();
    signals.record("scheduled_inventory_available");
    signals.declare(Date.now() + 25_000);
    const before = await pass(beat);
    assert.equal(before.checkedAt, Date.now());
    step(-back);
    // The writer looks at the clock while it is behind.
    signals.record("usage_coverage_gap");
    assert.deepEqual(await look(), before);
    if (back > beat) {
      assert.deepEqual(await pass(back - beat), before);
    }
    const after = await pass(beat);
    assert.equal(after.checkedAt, Date.now());
    assert.ok(after.checkedAt >= before.checkedAt);
    assert.ok(after.sequence > before.sequence);
    assert.equal(after.startedAt, before.startedAt);
    // The next lease confirmation tells a deadline of the clock as it is now.
    signals.declare(Date.now() + 25_000);
    const confirmed = await pass(beat);
    assert.equal(confirmed.freshnessDeadlineAt, Date.now() - beat + 25_000);
  }
);

test("two steps back in a row wait for the highest time told", async () => {
  const { pass, step } = await open();
  const before = await pass(beat);
  step(-3000);
  step(-10 * minute);
  assert.deepEqual(await pass(9 * minute), before);
  step(-10 * minute);
  assert.deepEqual(await pass(11 * minute), before);
  const after = await pass(beat);
  assert.equal(after.checkedAt, before.checkedAt + 2000);
});

test("a reading is as old after a step back as it really is", async () => {
  const { signals, pass, step, companion } = await open();
  await pass(20 * minute);
  signals.secretStore("unreachable");
  signals.missed("ledger");
  signals.record("scheduled_inventory_available");
  const read = Date.now();
  await pass(beat);
  step(-10 * minute);
  const after = await pass(10 * minute);
  const [inventory] = after.rows;
  assert.ok(inventory);
  assert.equal(after.checkedAt - inventory.observedAt, 10 * minute + beat);
  const { at } = await companion("missed");
  assert.equal(at, read - 10 * minute);
  const { since } = await companion("secret-store");
  assert.equal(since, read - 10 * minute);
});

test("a reading older than the start can tell is not told at all", async () => {
  const { signals, pass, step } = await open();
  signals.record("sampling_expected");
  signals.record("scheduled_inventory_skipped");
  await pass(beat);
  signals.record("scheduled_inventory_available");
  await pass(beat);
  step(-10 * minute);
  const after = await pass(10 * minute);
  assert.deepEqual(
    after.rows.map(({ code, current }) => [code, current]),
    [["sampling_expected", true]]
  );
  signals.record("scheduled_inventory_available");
  const next = await pass(beat);
  const inventory = next.rows.find(
    ({ code }) => code === "scheduled_inventory_available"
  );
  assert.equal(inventory?.observedAt, Date.now() - beat);
});

test("a reading from while the clock is before the start is not told", async () => {
  const { signals, pass, step } = await open();
  await pass(minute);
  step(-10 * minute);
  signals.record("scheduled_inventory_available");
  const after = await pass(10 * minute);
  assert.deepEqual(after.rows, []);
  signals.record("scheduled_inventory_available");
  const next = await pass(beat);
  assert.equal(next.rows[0]?.observedAt, Date.now() - beat);
});

test("what happens while the clock is behind keeps its order", async () => {
  const { signals, pass, step } = await open();
  await pass(20 * minute);
  signals.record("scheduled_inventory_available");
  const before = await pass(beat);
  step(-10 * minute);
  await pass(minute);
  signals.record("scheduled_inventory_unavailable");
  const recorded = Date.now();
  await pass(minute);
  assert.equal(signals.fault("admission_deadline"), true);
  signals.requestStop();
  assert.deepEqual(await pass(minute), before);
  const after = await pass(8 * minute);
  // The supervisor refuses a fault from before a report that knew of none.
  assert.deepEqual(after.firstFault, {
    code: "admission_deadline",
    at: before.checkedAt,
  });
  assert.equal(after.stopRequested, true);
  assert.equal(after.rows.find(({ current }) => current)?.observedAt, recorded);
});

test("a step too small to be noticed cannot reverse two events", async () => {
  const { signals, pass, step } = await open();
  signals.record("scheduled_inventory_available");
  step(-900);
  signals.record("scheduled_inventory_unavailable");
  await pass(beat);
});

test("no report is dated before an event it holds", async () => {
  const { signals, pass, step } = await open();
  const before = await pass(beat);
  vi.advanceTimersByTime(beat - 50);
  signals.record("scheduled_inventory_available");
  const recorded = Date.now();
  step(-900);
  // Later than the last report, but not yet as late as the event.
  assert.deepEqual(await pass(50), before);
  const after = await pass(beat);
  assert.equal(after.rows[0]?.observedAt, recorded);
});

test("a step forwards silences nothing and makes no reading younger", async () => {
  const { signals, pass, step } = await open();
  signals.record("scheduled_inventory_available");
  signals.declare(Date.now() + 25_000);
  const before = await pass(beat);
  step(10 * minute);
  const after = await pass(beat);
  assert.equal(after.checkedAt, before.checkedAt + 10 * minute + beat);
  assert.deepEqual(after.rows, before.rows);
  assert.equal(after.freshnessDeadlineAt, null);
  signals.declare(Date.now() + 25_000);
  const confirmed = await pass(beat);
  assert.equal(confirmed.freshnessDeadlineAt, Date.now() - beat + 25_000);
});

test("a step back and one forwards between two looks leave no trace", async () => {
  const { signals, pass, step } = await open();
  signals.record("scheduled_inventory_available");
  const deadline = Date.now() + 25_000;
  signals.declare(deadline);
  const before = await pass(beat);
  step(-10 * minute);
  step(10 * minute);
  const after = await pass(beat);
  assert.equal(after.checkedAt, before.checkedAt + beat);
  assert.equal(after.freshnessDeadlineAt, deadline);
  assert.deepEqual(after.rows, before.rows);
});

test("a step back and one forwards with a look between them end the silence", async () => {
  const { signals, pass, step } = await open();
  await pass(20 * minute);
  signals.record("scheduled_inventory_available");
  const read = Date.now();
  const before = await pass(beat);
  step(-10 * minute);
  assert.deepEqual(await pass(beat), before);
  step(10 * minute);
  const after = await pass(beat);
  assert.equal(after.checkedAt, before.checkedAt + 2 * beat);
  // Too old rather than too young, until the next reading.
  assert.equal(after.rows[0]?.observedAt, read - 10 * minute);
});

test("a team verdict from before a step is not told after it", async () => {
  const { signals, pass, step, companion } = await open();
  await pass(minute);
  signals.record("scheduled_inventory_available");
  signals.declare(Date.now() + 25_000);
  const early = signals.beginAvailability?.(() => true);
  assert.ok(early);
  await pass(beat);
  step(-3000);
  await pass(beat);
  signals.declare(Date.now() + 25_000);
  early({ reason: "candidate", until: Date.now() + minute });
  await pass(beat);
  await assert.rejects(companion("availability"));
  signals.beginAvailability?.(() => true)({
    reason: "candidate",
    until: Date.now() + minute,
  });
  await pass(beat);
  const { reason } = await companion("availability");
  assert.equal(reason, "candidate");
});

test("a team verdict told before a step is not told again after it", async () => {
  const { signals, pass, step, companion } = await open();
  await pass(minute);
  signals.record("scheduled_inventory_available");
  signals.declare(Date.now() + 25_000);
  signals.beginAvailability?.(() => true)({
    reason: "candidate",
    until: Date.now() + minute,
  });
  const before = await pass(beat);
  step(-3000);
  signals.declare(Date.now() + 25_000);
  const after = await pass(beat);
  assert.notEqual(after.freshnessDeadlineAt, null);
  const { checkedAt } = await companion("availability");
  assert.equal(checkedAt, before.checkedAt);
});

test("a clock set back by a moment right before the end costs no last report", async () => {
  const { signals, pass, step, read } = await open();
  const before = await pass(beat);
  step(-10);
  signals.fault("freshness_expired");
  const closing = signals.close();
  // The writer waits for the clock by now. Nothing else would move it.
  await turn();
  vi.advanceTimersByTime(11);
  await closing;
  const { firstFault } = await read();
  assert.deepEqual(firstFault, {
    code: "freshness_expired",
    at: before.checkedAt,
  });
});

test("a clock far behind does not hold up the end", async () => {
  const { signals, pass, step, read } = await open();
  const before = await pass(beat);
  step(-3000);
  signals.fault("freshness_expired");
  await signals.close();
  assert.deepEqual(await read(), before);
});
