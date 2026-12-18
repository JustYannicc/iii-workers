import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  chmodSync,
  linkSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Effect, Schema } from "effect";
import { test } from "vitest";

import { readinessHours } from "../src/readiness.ts";
import { Readiness, Status } from "../src/report.ts";
import {
  availabilityPath,
  observe,
  parseSupervisor,
} from "../src/supervisor.ts";

const minute = 60_000;
const hour = 60 * minute;
const end = Date.UTC(2026, 9, 25, 3);
const interval = (from: number, failed = false) =>
  Array.from({ length: 60 }, (_, i) => ({
    at: from + i * minute,
    failed,
    closed: true,
  }));

test("reports 24 completed UTC hours, independent of activity, time zone and the current partial hour", () => {
  const sample = readinessHours(end + minute, end, [
    ...interval(end - 24 * hour),
    ...interval(end - 3 * hour, true),
    ...interval(end - hour),
    { at: end - hour, failed: true, closed: true },
    ...interval(end, true),
    ...interval(end - 25 * hour),
  ]);
  assert.ok(Schema.is(Readiness)(sample));
  assert.equal(sample.hours.length, 24);
  assert.equal(sample.hours[0]?.from, end - 24 * hour);
  assert.equal(sample.hours[0]?.state, "ready");
  assert.equal(sample.hours.at(-3)?.state, "not_ready");
  assert.equal(sample.hours.at(-2)?.state, "unknown");
  assert.deepEqual(sample.hours.at(-1), {
    from: end - hour,
    to: end,
    expected: 60,
    observed: 60,
    closed: 60,
    failed: 1,
    state: "mixed",
  });
  assert.ok(
    sample.hours.every(
      (row, index) =>
        row.to - row.from === hour && row.from === end - (24 - index) * hour
    )
  );
  const status = { asOf: null, incidents: [], providers: [] };
  assert.ok(Schema.is(Status)(status));
  assert.ok(Schema.is(Status)({ ...status, readiness: sample }));
});

test("unsealed or missing minutes retain known failures and cannot make a complete hour", () => {
  const rows = interval(end - hour).slice(0, 59);
  const open = { at: end - minute, failed: true, closed: false };
  const pending = readinessHours(end, end - 90_000, [...rows, open, open]);
  assert.equal(pending.fresh, true);
  assert.deepEqual(pending.hours.at(-1), {
    from: end - hour,
    to: end,
    expected: 60,
    observed: 60,
    closed: 59,
    failed: 1,
    state: "unknown",
  });
  const gap = readinessHours(end, end - 90_001, [
    ...rows.slice(1),
    open,
    { ...open, closed: true, failed: false },
  ]);
  assert.equal(gap.fresh, false);
  assert.equal(gap.hours.at(-1)?.state, "unknown");
  assert.equal(gap.hours.at(-1)?.failed, 1);
  for (const last of [end + 1, null]) {
    const none = readinessHours(end, last, []);
    assert.equal(none.lastCheckedAt, null);
    assert.equal(none.fresh, false);
    assert.ok(
      none.hours.every((row) => row.state === "unknown" && row.observed === 0)
    );
  }
});

const owner = randomUUID();
const row = { at: end, failed: false };
const envelope = { owner, checkedAt: end + 10, minutes: [row] };
test("accepts only a bounded, ordered ring for this task and strips its owner", () => {
  const first = { at: end - 2 * minute, failed: true };
  const minutes = [first, row];
  assert.deepEqual(
    parseSupervisor(JSON.stringify({ ...envelope, minutes }), owner),
    { checkedAt: envelope.checkedAt, minutes }
  );
  const invalid = [
    { owner: randomUUID() },
    { extra: "omit" },
    { minutes: [] },
    { minutes: [row, row] },
    { minutes: [row, first] },
    { minutes: [first] },
    { minutes: [{ at: end - 3 * minute, failed: false }, row] },
    { minutes: [{ ...first, at: first.at + 1 }, row] },
    { minutes: [{ ...row, failed: 0 }] },
    { minutes: [{ ...row, extra: true }] },
    { checkedAt: end - 1 },
    { checkedAt: end + minute },
  ];
  for (const fields of invalid) {
    assert.equal(
      parseSupervisor(JSON.stringify({ ...envelope, ...fields }), owner),
      undefined
    );
  }
  assert.equal(
    parseSupervisor(
      JSON.stringify(envelope).replace(
        '"failed":false',
        '"failed":true,"failed":false'
      ),
      owner
    ),
    undefined
  );
});

test("a missing, shared or aliased file provides no evidence", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "watch-probes-"));
  try {
    assert.equal(availabilityPath(undefined, []), undefined);
    const file = path.join(directory, "availability.json");
    const link = path.join(directory, "alias");
    symlinkSync(directory, link);
    assert.throws(() =>
      availabilityPath(file, [path.join(link, "availability.json")])
    );
    assert.throws(() =>
      availabilityPath(path.join(directory, "audit.json"), [])
    );
    assert.throws(() => availabilityPath("relative", []));
    const read = async () => await Effect.runPromise(observe(file, owner));
    assert.equal(await read(), undefined);
    writeFileSync(file, JSON.stringify(envelope), { mode: 0o600 });
    assert.deepEqual(await read(), {
      checkedAt: envelope.checkedAt,
      minutes: [row],
    });
    chmodSync(file, 0o644);
    assert.equal(await read(), undefined);
    chmodSync(file, 0o600);
    const other = path.join(directory, "other");
    linkSync(file, other);
    assert.throws(() => availabilityPath(file, [other]));
    assert.equal(await read(), undefined);
    unlinkSync(file);
    symlinkSync(other, file);
    assert.throws(() => availabilityPath(file, []));
    assert.throws(() => availabilityPath(other, [file]));
    assert.equal(await read(), undefined);
    unlinkSync(file);
    writeFileSync(file, JSON.stringify(envelope) + " ".repeat(1024), {
      mode: 0o600,
    });
    assert.equal(await read(), undefined);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
