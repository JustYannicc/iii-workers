import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import * as Schema from "effect/Schema";
import { writerConditions, writerFaults } from "gateway/managed";
import { test, vi } from "vitest";

import { writerSignals } from "../src/signals.ts";

const directory = async () =>
  await mkdtemp(path.join(os.tmpdir(), "pools-signals-"));
const timestamp = Schema.Int.check(Schema.isGreaterThan(0));
const snapshotSchema = Schema.fromJsonString(
  Schema.Struct({
    version: Schema.Literal(1),
    source: Schema.Literal("writer"),
    runSequence: Schema.NullOr(Schema.Int.check(Schema.isGreaterThan(0))),
    launchOrdinal: Schema.NullOr(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
    ),
    generation: Schema.NullOr(Schema.Int.check(Schema.isGreaterThan(0))),
    startedAt: timestamp,
    checkedAt: timestamp,
    sequence: Schema.Int.check(Schema.isGreaterThan(0)),
    firstFault: Schema.NullOr(
      Schema.Struct({ code: Schema.Literals(writerFaults), at: timestamp })
    ),
    stopRequested: Schema.Boolean,
    freshnessDeadlineAt: Schema.NullOr(timestamp),
    rows: Schema.Array(
      Schema.Struct({
        code: Schema.Literals(writerConditions),
        lastAt: timestamp,
        observedAt: timestamp,
        count: Schema.Int.check(Schema.isGreaterThan(0)),
        current: Schema.Boolean,
      })
    ),
  })
);
const readSnapshot = async (file: string) =>
  Schema.decodeUnknownSync(snapshotSchema)(await readFile(file, "utf-8"));

test("writes one closed atomic snapshot with a first fault and state transitions", async () => {
  const root = await directory();
  const file = path.join(root, "operator.json");
  const now = new Date("2026-12-21T17:00:00.000Z");
  vi.useFakeTimers();
  vi.setSystemTime(now);
  try {
    const signals = writerSignals(file, {
      runSequence: 3,
      launchOrdinal: 1,
    });
    signals.generation(7);
    signals.record("scheduled_inventory_available");
    vi.setSystemTime(new Date(now.getTime() + 1000));
    signals.record("scheduled_inventory_available");
    vi.setSystemTime(new Date(now.getTime() + 2000));
    signals.record("scheduled_inventory_unavailable");
    vi.setSystemTime(new Date(now.getTime() + 3000));
    signals.record("scheduled_inventory_skipped");
    signals.record("usage_coverage_gap");
    signals.record("usage_coverage_gap");
    assert.equal(signals.fault("admission_unknown"), true);
    vi.setSystemTime(new Date(now.getTime() + 4000));
    assert.equal(signals.fault("lease_lost"), false);
    signals.requestStop();
    signals.requestStop();
    await signals.close();

    const value = await readSnapshot(file);
    assert.deepEqual(value, {
      version: 1,
      source: "writer",
      runSequence: 3,
      launchOrdinal: 1,
      generation: 7,
      startedAt: now.getTime(),
      checkedAt: now.getTime() + 4000,
      sequence: 10,
      firstFault: {
        code: "admission_unknown",
        at: now.getTime() + 3000,
      },
      stopRequested: true,
      freshnessDeadlineAt: null,
      rows: [
        {
          code: "scheduled_inventory_available",
          lastAt: now.getTime(),
          observedAt: now.getTime() + 1000,
          count: 1,
          current: false,
        },
        {
          code: "scheduled_inventory_unavailable",
          lastAt: now.getTime() + 2000,
          observedAt: now.getTime() + 2000,
          count: 1,
          current: false,
        },
        {
          code: "scheduled_inventory_skipped",
          lastAt: now.getTime() + 3000,
          observedAt: now.getTime() + 3000,
          count: 1,
          current: true,
        },
        {
          code: "usage_coverage_gap",
          lastAt: now.getTime() + 3000,
          observedAt: now.getTime() + 3000,
          count: 2,
          current: false,
        },
      ],
    });
    const metadata = await stat(file);
    assert.equal(metadata.mode % 0o1000, 0o600);
    assert.equal(metadata.nlink, 1);
  } finally {
    vi.useRealTimers();
    await rm(root, { recursive: true, force: true });
  }
});

test("records each exported condition and latches each exported fault", async () => {
  const root = await directory();
  try {
    const conditionsFile = path.join(root, "conditions.json");
    const conditions = writerSignals(conditionsFile);
    for (const condition of writerConditions) {
      conditions.record(condition);
    }
    assert.equal(existsSync(conditionsFile), false);
    await conditions.close();
    const conditionSnapshot = await readSnapshot(conditionsFile);
    assert.deepEqual(
      conditionSnapshot.rows.map(({ code }) => code),
      [...writerConditions]
    );

    await Promise.all(
      writerFaults.map(async (code) => {
        const file = path.join(root, `${code}.json`);
        const signals = writerSignals(file);
        assert.equal(signals.fault(code), true);
        await signals.close();
        const result = await readSnapshot(file);
        assert.ok(result.firstFault);
        assert.equal(result.firstFault.code, code);
        assert.deepEqual(result.rows, []);
      })
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

const modes = [
  "sampling_off",
  "sampling_snapshot_only",
  "sampling_expected",
] as const;

test.each(modes)(
  "only %s is current after the writer selects it",
  async (mode) => {
    const root = await directory();
    const file = path.join(root, "operator.json");
    try {
      const signals = writerSignals(file);
      signals.generation(7);
      signals.record("scheduled_inventory_unavailable");
      for (const other of modes) {
        if (other !== mode) {
          signals.record(other);
        }
      }
      signals.record(mode);
      signals.record(mode);
      await signals.close();
      const snapshot = await readSnapshot(file);
      assert.equal(snapshot.generation, 7);
      assert.deepEqual(
        snapshot.rows.filter((row) => row.current).map((row) => row.code),
        ["scheduled_inventory_unavailable", mode]
      );
      assert.deepEqual(
        snapshot.rows
          .filter((row) => row.code.startsWith("sampling_"))
          .map(({ code, count }) => [code, count]),
        modes.map((code) => [code, 1])
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
);

test("keeps sampler diagnosis, child state, declaration, and mode separate", async () => {
  const root = await directory();
  const file = path.join(root, "operator.json");
  try {
    const signals = writerSignals(file);
    signals.record("sampling_expected");
    signals.record("sampling_mode_unconfirmed");
    signals.record("sampler_starting");
    signals.record("recorded");
    signals.record("sampler_tick_timeout");
    signals.record("sampler_waiting");
    signals.record("expired");
    signals.record("quota_policy_permission_denied");
    signals.record("lease_short");
    await signals.close();

    const snapshot = await readSnapshot(file);
    assert.deepEqual(
      snapshot.rows
        .filter((row) => row.current)
        .map((row) => row.code)
        .toSorted(),
      [
        "expired",
        "quota_policy_permission_denied",
        "recorded",
        "sampler_waiting",
        "sampling_mode_unconfirmed",
      ]
    );
    const states = new Map(snapshot.rows.map((row) => [row.code, row]));
    assert.equal(states.get("sampler_starting")?.current, false);
    assert.equal(states.get("sampler_tick_timeout")?.current, false);
    assert.equal(states.get("lease_short")?.current, false);
    assert.equal(states.get("sampling_expected")?.current, false);
    assert.equal(states.get("sampling_mode_unconfirmed")?.current, true);
    assert.equal(states.get("recorded")?.current, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("policy denial persists across unrelated readings and clears on authorization", async () => {
  const root = await directory();
  const beforeFile = path.join(root, "before.json");
  const afterFile = path.join(root, "after.json");
  try {
    const signals = writerSignals(beforeFile);
    signals.record("quota_policy_permission_denied");
    signals.record("quota_policy_permission_denied");
    signals.record("lease_short");
    signals.record("inventory_unavailable");
    await signals.close();

    const { rows: beforeRows } = await readSnapshot(beforeFile);
    const before = new Map(beforeRows.map((row) => [row.code, row]));
    assert.equal(before.get("quota_policy_permission_denied")?.count, 1);
    assert.equal(before.get("quota_policy_permission_denied")?.current, true);
    assert.equal(before.get("inventory_unavailable")?.current, true);

    const authorized = writerSignals(afterFile);
    authorized.record("quota_policy_permission_denied");
    authorized.record("quota_policy_authorized");
    authorized.record("inventory_unavailable");
    await authorized.close();

    const { rows } = await readSnapshot(afterFile);
    const state = new Map(rows.map((row) => [row.code, row]));
    assert.equal(state.get("quota_policy_permission_denied")?.count, 1);
    assert.equal(state.get("quota_policy_permission_denied")?.current, false);
    assert.equal(state.get("quota_policy_authorized")?.current, true);
    assert.equal(state.get("inventory_unavailable")?.current, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("returns from a burst of observations before starting file publication", async () => {
  const root = await directory();
  const file = path.join(root, "operator.json");
  try {
    const signals = writerSignals(file);
    for (let index = 0; index < 10_000; index += 1) {
      signals.record("tool_week_conflict");
    }
    assert.equal(existsSync(file), false);
    await signals.close();
    const result = await readSnapshot(file);
    assert.equal(result.rows.length, 1);
    const [row] = result.rows;
    assert.ok(row);
    assert.equal(row.code, "tool_week_conflict");
    assert.equal(row.count, 10_000);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("keeps a stop request received while close is flushing a fault", async () => {
  const root = await directory();
  const file = path.join(root, "operator.json");
  try {
    const signals = writerSignals(file);
    assert.equal(signals.fault("admission_deadline"), true);
    const closing = signals.close();
    signals.requestStop();
    await closing;
    const value = await readSnapshot(file);
    assert.equal(value.firstFault?.code, "admission_deadline");
    assert.equal(value.stopRequested, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("keeps a first fault when publication cannot open its destination", async () => {
  const root = await directory();
  const missingDirectory = path.join(root, "missing");
  const signals = writerSignals(path.join(missingDirectory, "operator.json"));
  try {
    assert.equal(signals.fault("writer_defect"), true);
    signals.requestStop();
    const started = performance.now();
    await signals.close();
    assert.ok(performance.now() - started < 200);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("ignores runtime values outside the closed lists in a file-backed recorder", async () => {
  const root = await directory();
  const file = path.join(root, "operator.json");
  const signals = writerSignals(file);
  try {
    // @ts-expect-error The runtime must also reject an unknown fault.
    assert.equal(signals.fault("private diagnostic"), false);
    // @ts-expect-error The runtime must also reject an unknown condition.
    signals.record("provider supplied label");
    await signals.close();
    const actual = await readSnapshot(file);
    assert.deepEqual(actual, {
      version: 1,
      source: "writer",
      runSequence: null,
      launchOrdinal: null,
      generation: null,
      startedAt: actual.startedAt,
      checkedAt: actual.checkedAt,
      sequence: 1,
      firstFault: null,
      stopRequested: false,
      freshnessDeadlineAt: null,
      rows: [],
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("latches fault and stop synchronously when publication is disabled", async () => {
  const signals = writerSignals(undefined);
  assert.equal(signals.fault("writer_defect"), true);
  signals.requestStop();
  await signals.close();
});

test("a wall clock step suppresses an earlier deadline without inventing a fault", async () => {
  const root = await directory();
  const file = path.join(root, "operator.json");
  const now = Date.now();
  vi.useFakeTimers({ toFake: ["Date"] });
  const signals = writerSignals(file);
  try {
    signals.declare(now + 25_000);
    vi.setSystemTime(now + 5000);
    await signals.close();
    const snapshot = await readSnapshot(file);
    assert.equal(snapshot.freshnessDeadlineAt, null);
    assert.equal(snapshot.firstFault, null);
  } finally {
    vi.useRealTimers();
    await rm(root, { recursive: true, force: true });
  }
});
